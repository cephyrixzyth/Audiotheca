"""Stem separation: split a song into vocals, drums, bass and the rest.

Separation runs locally and is optional. It uses, in order:

1. an extension that defines ``separate_stems(path, out_dir, stems) -> list[str]``
   (see ``audiotheca.extensions``), or
2. Demucs, when the ``demucs`` package is installed in Audiotheca's Python
   environment (``pip install demucs``); it runs on the CPU unless PyTorch
   finds a GPU.

Nothing is downloaded or installed by Audiotheca itself. Results are written
as WAV files to ``<first library root>/Stems/<song name>/``.
"""

from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

STEM_FOLDER = "Stems"
MODES = {
    "two": {"label": "Vocals and the rest", "stems": ["vocals", "no_vocals"]},
    "four": {"label": "Drums, bass, vocals and the rest", "stems": ["drums", "bass", "vocals", "other"]},
}
DEMUCS_MODEL = "htdemucs"
TIMEOUT_SECONDS = 60 * 60
MAX_JOBS = 20

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}


class StemError(Exception):
    pass


def _extension_hook() -> tuple[str, Callable[..., Any]] | None:
    try:
        from audiotheca import extensions
    except ImportError:
        return None
    if not extensions.enabled():
        return None
    for module in extensions.load()[0]:
        hook = getattr(module, "separate_stems", None)
        if callable(hook):
            return Path(getattr(module, "__file__", "extension")).stem, hook
    return None


def _demucs_available() -> bool:
    return importlib.util.find_spec("demucs") is not None


def status() -> dict[str, Any]:
    """Which separator is available, and how to get one when none is."""
    hook = _extension_hook()
    if hook:
        engine: str | None = f"extension:{hook[0]}"
    elif _demucs_available():
        engine = "demucs"
    else:
        engine = None
    return {
        "available": engine is not None,
        "engine": engine,
        "modes": [{"id": key, **value} for key, value in MODES.items()],
        "install": None if engine else {
            "summary": "Stem separation needs Demucs, a free separator that runs on this computer.",
            "command": f"{Path(sys.executable).name} -m pip install demucs",
            "notes": [
                "Run the command in the Python environment Audiotheca uses, then restart Audiotheca.",
                "The first separation downloads the Demucs model (about 80 MB).",
                "Expect a few minutes per song on a CPU; a supported GPU is much faster.",
            ],
        },
    }


def output_dir(source: Path, roots: list[Path]) -> Path:
    if not roots:
        raise StemError("Set a library root first; stems are saved under it.")
    name = "".join(ch if ch.isalnum() or ch in " -_()." else "_" for ch in source.stem).strip() or "song"
    return roots[0] / STEM_FOLDER / name[:120]


STEM_ORDER = ["drums", "bass", "vocals", "other", "no_vocals"]


def existing(source: Path, roots: list[Path]) -> list[Path]:
    """Stems already separated for *source*, in a steady order (drums, bass, vocals, ...)."""
    try:
        folder = output_dir(source, roots)
    except StemError:
        return []
    if not folder.is_dir():
        return []
    found = [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in {".wav", ".flac"}]
    rank = {name: i for i, name in enumerate(STEM_ORDER)}
    return sorted(found, key=lambda p: (rank.get(p.stem.lower(), len(rank)), p.name.lower()))[:8]


def _run_demucs(source: Path, out_dir: Path, mode: str) -> list[Path]:
    with tempfile.TemporaryDirectory(prefix="audiotheca-stems-") as work:
        cmd = [sys.executable, "-m", "demucs", "-n", DEMUCS_MODEL, "-o", work, "--filename", "{stem}.{ext}"]
        if mode == "two":
            cmd += ["--two-stems", "vocals"]
        cmd.append(str(source))
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT_SECONDS, check=False)
        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
            raise StemError("Demucs could not separate this file: " + " ".join(tail))
        produced = sorted(Path(work).rglob("*.wav"))
        if not produced:
            raise StemError("Demucs finished without writing any stems.")
        out_dir.mkdir(parents=True, exist_ok=True)
        moved = []
        for item in produced:
            target = out_dir / item.name
            shutil.move(str(item), target)
            moved.append(target)
        return moved


def separate(source: Path, out_dir: Path, mode: str = "four") -> list[Path]:
    """Separates *source* into stems in *out_dir* and returns the stem files."""
    if mode not in MODES:
        raise StemError("Choose two or four stems.")
    hook = _extension_hook()
    if hook:
        out_dir.mkdir(parents=True, exist_ok=True)
        written = [Path(p) for p in hook[1](str(source), str(out_dir), list(MODES[mode]["stems"]))]
        return [p for p in written if p.is_file()]
    if _demucs_available():
        return _run_demucs(source, out_dir, mode)
    raise StemError("No stem separator is installed.")


# --------------------------------------------------------------------------- background jobs


def _prune() -> None:
    finished = sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])
    while len(_jobs) > MAX_JOBS and finished:
        _jobs.pop(finished.pop(0)["id"], None)


def start(source: Path, out_dir: Path, mode: str) -> dict[str, Any]:
    if mode not in MODES:
        raise StemError("Choose two or four stems.")
    if not status()["available"]:
        raise StemError("No stem separator is installed.")
    with _lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            raise StemError("A separation is already running. Wait for it to finish.")
        job = {"id": uuid.uuid4().hex[:12], "source": str(source), "out_dir": str(out_dir), "mode": mode,
               "status": "running", "started": time.time(), "finished": None, "stems": [], "error": None}
        _jobs[job["id"]] = job
        _prune()

    def work() -> None:
        try:
            stems = separate(source, out_dir, mode)
            result = {"status": "done", "stems": [str(p) for p in stems]}
        except (StemError, OSError, subprocess.SubprocessError) as exc:
            result = {"status": "failed", "error": str(exc)}
        except Exception as exc:  # noqa: BLE001 - an extension separator failed
            result = {"status": "failed", "error": f"The separator failed: {exc}"}
        with _lock:
            job.update(result, finished=time.time())

    if os.environ.get("AUDIOTHECA_STEMS_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"stems-{job['id']}", daemon=True).start()
    return dict(job)


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        return dict(job) if job else None
