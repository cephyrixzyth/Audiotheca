"""Batch convert audio files to another format with ffmpeg.

Converted copies are written beside each source in a ``Converted/<format>``
folder (or under a folder the caller names), never over an existing file:
a taken name gets a " (2)", " (3)" ... suffix. Sources are never changed.

ffmpeg is optional. When it is missing, ``status()`` says how to get it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

FOLDER = "Converted"
MAX_FILES = 2000
MAX_JOBS = 20
TIMEOUT_SECONDS = 15 * 60

FORMATS: dict[str, dict[str, Any]] = {
    "wav": {"label": "WAV", "ext": ".wav", "depths": [16, 24, 32]},
    "aiff": {"label": "AIFF", "ext": ".aiff", "depths": [16, 24]},
    "flac": {"label": "FLAC (lossless, smaller)", "ext": ".flac", "depths": [16, 24]},
    "mp3": {"label": "MP3 (lossy)", "ext": ".mp3", "bitrates": [128, 192, 256, 320]},
    "ogg": {"label": "Ogg Vorbis (lossy)", "ext": ".ogg", "bitrates": [128, 192, 256, 320]},
}
SAMPLE_RATES = [0, 22050, 44100, 48000, 88200, 96000]
CHANNELS = {"keep": 0, "mono": 1, "stereo": 2}
_PCM = {
    ("wav", 16): "pcm_s16le", ("wav", 24): "pcm_s24le", ("wav", 32): "pcm_f32le",
    ("aiff", 16): "pcm_s16be", ("aiff", 24): "pcm_s24be",
}

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}


class ConvertError(Exception):
    pass


def _ffmpeg() -> str | None:
    return os.environ.get("AUDIOTHECA_FFMPEG") or shutil.which("ffmpeg")


def status() -> dict[str, Any]:
    available = _ffmpeg() is not None
    return {
        "available": available,
        "formats": [{"id": key, **value} for key, value in FORMATS.items()],
        "sample_rates": SAMPLE_RATES,
        "channels": list(CHANNELS),
        "install": None if available else {
            "summary": "Converting needs ffmpeg, a free audio tool that runs on this computer.",
            "notes": [
                "Windows: winget install ffmpeg (or download it from ffmpeg.org and add it to PATH).",
                "macOS: brew install ffmpeg. Linux: install the ffmpeg package.",
                "Restart Audiotheca afterwards. AUDIOTHECA_FFMPEG can point at the program directly.",
            ],
        },
    }


def clean_options(raw: dict[str, Any]) -> dict[str, Any]:
    fmt = str(raw.get("format") or "wav").lower()
    if fmt not in FORMATS:
        raise ConvertError("Choose WAV, AIFF, FLAC, MP3 or Ogg.")
    spec = FORMATS[fmt]
    rate = int(raw.get("sample_rate") or 0)
    if rate not in SAMPLE_RATES:
        raise ConvertError("Choose a listed sample rate.")
    channels = str(raw.get("channels") or "keep")
    if channels not in CHANNELS:
        raise ConvertError("Channels must be keep, mono or stereo.")
    out: dict[str, Any] = {"format": fmt, "sample_rate": rate, "channels": channels,
                           "normalize": bool(raw.get("normalize"))}
    if "depths" in spec:
        depth = int(raw.get("bit_depth") or spec["depths"][1 if len(spec["depths"]) > 1 else 0])
        if depth not in spec["depths"]:
            raise ConvertError(f"{spec['label']} can be {', '.join(map(str, spec['depths']))}-bit.")
        out["bit_depth"] = depth
    else:
        bitrate = int(raw.get("bitrate") or 320)
        if bitrate not in spec["bitrates"]:
            raise ConvertError("Choose a listed bit rate.")
        out["bitrate"] = bitrate
    return out


def _free(path: Path, taken: set[Path]) -> Path:
    candidate, n = path, 2
    while candidate.exists() or candidate in taken:
        candidate = path.with_name(f"{path.stem} ({n}){path.suffix}")
        n += 1
    taken.add(candidate)
    return candidate


def plan(sources: list[Path], options: dict[str, Any], out_root: Path | None = None) -> list[dict[str, str]]:
    """Where each converted copy will go. Same-name sources never collide."""
    ext = FORMATS[options["format"]]["ext"]
    taken: set[Path] = set()
    rows = []
    for src in sources[:MAX_FILES]:
        folder = out_root if out_root else src.parent / FOLDER / options["format"].upper()
        rows.append({"source": str(src), "target": str(_free(folder / (src.stem + ext), taken))})
    return rows


def command(ffmpeg: str, src: Path, dst: Path, options: dict[str, Any]) -> list[str]:
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-n", "-i", str(src), "-map", "0:a:0", "-map_metadata", "0"]
    if options["normalize"]:
        cmd += ["-af", "loudnorm=I=-14:TP=-1:LRA=11"]
    if options["sample_rate"]:
        cmd += ["-ar", str(options["sample_rate"])]
    elif options["normalize"]:
        # loudnorm resamples to 192 kHz internally; keep a usual rate.
        cmd += ["-ar", "48000"]
    if CHANNELS[options["channels"]]:
        cmd += ["-ac", str(CHANNELS[options["channels"]])]
    fmt = options["format"]
    if fmt in ("wav", "aiff"):
        cmd += ["-c:a", _PCM[(fmt, options["bit_depth"])]]
    elif fmt == "flac":
        cmd += ["-c:a", "flac", "-sample_fmt", "s16" if options["bit_depth"] == 16 else "s32"]
        if options["bit_depth"] == 24:
            cmd += ["-bits_per_raw_sample", "24"]
    elif fmt == "mp3":
        cmd += ["-c:a", "libmp3lame", "-b:a", f"{options['bitrate']}k"]
    elif fmt == "ogg":
        cmd += ["-c:a", "libvorbis", "-b:a", f"{options['bitrate']}k"]
    cmd.append(str(dst))
    return cmd


def convert_one(src: Path, dst: Path, options: dict[str, Any]) -> None:
    ffmpeg = _ffmpeg()
    if not ffmpeg:
        raise ConvertError("ffmpeg is not installed.")
    dst.parent.mkdir(parents=True, exist_ok=True)
    # FFmpeg can exit successfully after declining to overwrite an existing
    # output. Only it may create this private path, even on a timeout.
    with tempfile.TemporaryDirectory(dir=dst.parent, prefix=".convert-") as work:
        encoded = Path(work) / ("audio" + dst.suffix)
        proc = subprocess.run(command(ffmpeg, src, encoded, options), capture_output=True, text=True,
                              errors="replace", timeout=TIMEOUT_SECONDS, check=False)
        if proc.returncode or not encoded.is_file() or not encoded.stat().st_size:
            tail = (proc.stderr or "").strip().splitlines()[-2:]
            raise ConvertError(" ".join(tail) or "ffmpeg could not convert this file.")
        try:
            if os.name == "nt":
                encoded.rename(dst)  # Windows rename never replaces a file
            else:
                os.link(encoded, dst)  # atomic create, fail closed without hard links
        except FileExistsError as exc:
            raise ConvertError("Another file took this name. Preview the conversion again.") from exc


# --------------------------------------------------------------------------- background jobs


def _prune() -> None:
    finished = sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])
    while len(_jobs) > MAX_JOBS and finished:
        _jobs.pop(finished.pop(0)["id"], None)


def start(rows: list[dict[str, str]], options: dict[str, Any]) -> dict[str, Any]:
    if not _ffmpeg():
        raise ConvertError("ffmpeg is not installed.")
    if not rows:
        raise ConvertError("Choose some audio files to convert.")
    with _lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            raise ConvertError("A conversion is already running. Wait for it to finish.")
        job: dict[str, Any] = {"id": uuid.uuid4().hex[:12], "status": "running", "options": options,
                               "total": len(rows), "done": 0, "results": [], "started": time.time(),
                               "finished": None, "cancel": False}
        _jobs[job["id"]] = job
        _prune()

    def work() -> None:
        for row in rows:
            with _lock:
                if job["cancel"]:
                    break
            src, dst = Path(row["source"]), Path(row["target"])
            # The plan was made earlier; keep the never-overwrite promise now too.
            if dst.exists():
                dst = _free(dst, set())
            try:
                convert_one(src, dst, options)
                result = {"source": str(src), "target": str(dst), "ok": True}
            except (ConvertError, OSError, subprocess.SubprocessError) as exc:
                result = {"source": str(src), "target": str(dst), "ok": False, "error": str(exc)}
            with _lock:
                job["results"].append(result)
                job["done"] += 1
        with _lock:
            job["status"] = "stopped" if job["cancel"] else "done"
            job["finished"] = time.time()

    if os.environ.get("AUDIOTHECA_CONVERT_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"convert-{job['id']}", daemon=True).start()
    return get_job(job["id"]) or {}


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        out = {k: v for k, v in job.items() if k != "cancel"}
        out["results"] = list(job["results"])
        return out


def cancel(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if job and job["status"] == "running":
            job["cancel"] = True
    return get_job(job_id)
