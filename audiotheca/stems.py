"""Stem separation: split a song into vocals, drums, bass and the rest.

Separation runs locally and is optional. It uses, in order:

1. an extension that defines ``separate_stems(path, out_dir, stems) -> list[str]``
   (see ``audiotheca.extensions``), or
2. Demucs, when the ``demucs`` package is installed in Audiotheca's Python
   environment (``pip install demucs``); it runs on the CPU unless PyTorch
   finds a GPU.

Nothing is downloaded or installed by Audiotheca itself. Results are written
as versioned sets under ``<first library root>/Stems/``.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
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
    "six": {"label": "Drums, bass, vocals, guitar, piano and the rest",
            "stems": ["drums", "bass", "vocals", "guitar", "piano", "other"]},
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
    key = hashlib.sha256(os.fsencode(os.path.normcase(source.resolve()))).hexdigest()[:24]
    return roots[0] / STEM_FOLDER / f"{name[:60]}-{key}"


def _revision(source: Path) -> str:
    with source.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _ordered(folder: Path, paths: list[Path], mode: str) -> list[Path]:
    wanted = MODES[mode]["stems"]
    by_name = {p.stem: p for p in paths}
    if len(paths) != len(wanted) or set(by_name) != set(wanted) or any(
        p.parent != folder or p.suffix.lower() not in {".wav", ".flac"}
        or p.is_symlink() or not p.is_file() or not p.stat().st_size for p in paths
    ):
        raise StemError("The separator did not write the requested set of stems.")
    return [by_name[name] for name in wanted]


def existing(source: Path, roots: list[Path]) -> list[Path]:
    """Stems already separated for *source*, in a steady order (drums, bass, vocals, ...)."""
    try:
        folder = output_dir(source, roots)
        if folder.is_symlink():
            return []
        record = json.loads((folder / "current.json").read_text(encoding="utf8"))
        mode = record["mode"]
        active = folder / f"{mode}-{uuid.UUID(record['id']).hex}"
        if mode not in MODES or active.is_symlink() or record["revision"] != _revision(source):
            return []
        return _ordered(active, [active / name for name in record["files"]], mode)
    except (StemError, OSError, ValueError, KeyError, TypeError, AttributeError):
        return []


def _run_demucs(source: Path, out_dir: Path, mode: str) -> list[Path]:
    with tempfile.TemporaryDirectory(prefix="audiotheca-stems-") as work:
        try:
            from audiotheca import ai_models

            model_args = ai_models.demucs_args(mode)
        except Exception:  # noqa: BLE001 — settings are optional
            model_args = ["-n", "htdemucs_6s" if mode == "six" else DEMUCS_MODEL]
        cmd = [sys.executable, "-m", "demucs", *model_args, "-o", work, "--filename", "{stem}.{ext}"]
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
    """Publish the complete set with one pointer swap. Open decks keep their old paths."""
    if mode not in MODES:
        raise StemError("Choose two, four or six stems.")
    revision = _revision(source)
    out_dir.mkdir(parents=True, exist_ok=True)
    generation = uuid.uuid4().hex
    target = out_dir / f"{mode}-{generation}"
    with tempfile.TemporaryDirectory(dir=out_dir, prefix=".render-") as work:
        stage = Path(work) / "audio"
        files = _ordered(stage, _render(source, stage, mode), mode)
        if _revision(source) != revision:
            raise StemError("The source changed during separation. Select it again.")
        pointer = Path(work) / "current.json"
        pointer.write_text(json.dumps({"mode": mode, "id": generation, "revision": revision,
                                       "files": [p.name for p in files]}), encoding="utf8")
        stage.rename(target)
        try:
            pointer.replace(out_dir / "current.json")
        except OSError:
            shutil.rmtree(target, ignore_errors=True)
            raise
    return [target / p.name for p in files]


def _render(source: Path, out_dir: Path, mode: str) -> list[Path]:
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
        raise StemError("Choose two, four or six stems.")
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
