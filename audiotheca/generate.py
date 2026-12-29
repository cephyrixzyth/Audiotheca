"""Sound generation and voice conversion for the Studio, through extensions.

Audiotheca ships no generative model. An extension (see ``audiotheca.extensions``)
can define either or both of:

    def generate_audio(prompt: str, kind: str, seconds: float, out_path: str) -> str
        # kind is "music" or "sfx"; write a WAV to out_path and return its path
    def convert_voice(path: str, voice: str, out_path: str) -> str
        # re-sing or re-speak the WAV at path in the named voice; write a WAV to out_path

Results are written as new files under ``<first library root>/Generated/`` so
they show up in the Library like any other sound, and the Studio places them
on a new track. Jobs run on a background thread, one at a time.
"""

from __future__ import annotations

import os
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

GENERATED_FOLDER = "Generated"
KINDS = {"music": "Music", "sfx": "Sound effect", "voice": "Voice conversion"}
MAX_SECONDS = 300.0
MAX_PROMPT = 500
MAX_JOBS = 20

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}


class GenerateError(Exception):
    pass


def _hook(name: str) -> tuple[str, Callable[..., Any]] | None:
    try:
        from audiotheca import extensions
    except ImportError:
        return None
    if not extensions.enabled():
        return None
    for module in extensions.load()[0]:
        hook = getattr(module, name, None)
        if callable(hook):
            return Path(getattr(module, "__file__", "extension")).stem, hook
    return None


def status() -> dict[str, Any]:
    gen = _hook("generate_audio")
    voice = _hook("convert_voice")
    return {
        "generate": f"extension:{gen[0]}" if gen else None,
        "voice": f"extension:{voice[0]}" if voice else None,
        "kinds": [{"id": k, "label": v} for k, v in KINDS.items()],
        "max_seconds": MAX_SECONDS,
        "help": None if gen and voice else {
            "summary": "Sound generation and voice conversion run through an extension you add, "
                       "so you choose the model and where it runs.",
            "notes": [
                "Add a .py file to the extensions folder that defines generate_audio(prompt, kind, seconds, out_path) "
                "and/or convert_voice(path, voice, out_path), then start Audiotheca with AUDIOTHECA_EXTENSIONS=1.",
                "See docs/EXTENSIONS.md for the arguments and a worked example.",
            ],
        },
    }


def _slug(text: str) -> str:
    words = re.sub(r"[^A-Za-z0-9 _-]+", " ", text).split()
    return "-".join(words)[:48] or "sound"


def output_path(roots: list[Path], kind: str, label: str) -> Path:
    if not roots:
        raise GenerateError("Set a library root first; generated sounds are saved under it.")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    return roots[0] / GENERATED_FOLDER / f"{kind}-{_slug(label)}-{stamp}-{uuid.uuid4().hex[:6]}.wav"


def _prune() -> None:
    finished = sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])
    while len(_jobs) > MAX_JOBS and finished:
        _jobs.pop(finished.pop(0)["id"], None)


def _check_written(target: Path, returned: object) -> Path:
    path = Path(str(returned)) if returned else target
    if path != target or path.is_symlink() or not path.is_file() or not path.stat().st_size:
        raise GenerateError("The extension did not write the sound it was asked for.")
    return path


def start(kind: str, out_path: Path, *, prompt: str = "", seconds: float = 8.0,
          source: Path | None = None, voice: str = "") -> dict[str, Any]:
    """Run one generation or conversion job in the background."""
    if kind not in KINDS:
        raise GenerateError("Choose music, a sound effect or a voice conversion.")
    if kind == "voice":
        hook = _hook("convert_voice")
        if source is None or not voice.strip():
            raise GenerateError("Voice conversion needs a recording and a voice name.")
    else:
        hook = _hook("generate_audio")
        prompt = prompt.strip()
        if not prompt:
            raise GenerateError("Describe the sound to generate.")
        if len(prompt) > MAX_PROMPT:
            raise GenerateError(f"Keep the description under {MAX_PROMPT} characters.")
        if not 0.5 <= seconds <= MAX_SECONDS:
            raise GenerateError(f"Choose a length from 0.5 to {int(MAX_SECONDS)} seconds.")
    if hook is None:
        raise GenerateError("No extension provides this. See docs/EXTENSIONS.md.")
    with _lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            raise GenerateError("A generation is already running. Wait for it to finish.")
        job = {"id": uuid.uuid4().hex[:12], "kind": kind, "prompt": prompt, "voice": voice, "seconds": seconds,
               "status": "running", "started": time.time(), "finished": None, "path": None, "error": None,
               "engine": f"extension:{hook[0]}"}
        _jobs[job["id"]] = job
        _prune()

    def work() -> None:
        try:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if kind == "voice":
                returned = hook[1](str(source), voice.strip(), str(out_path))
            else:
                returned = hook[1](prompt, kind, float(seconds), str(out_path))
            result = {"status": "done", "path": str(_check_written(out_path, returned))}
        except (GenerateError, OSError) as exc:
            result = {"status": "failed", "error": str(exc)}
        except Exception as exc:  # noqa: BLE001 - an extension failed
            result = {"status": "failed", "error": f"The extension failed: {exc}"[:300]}
        finally:
            if source is not None and source.name.startswith(".voice-in-"):
                source.unlink(missing_ok=True)
        with _lock:
            job.update(result, finished=time.time())

    if os.environ.get("AUDIOTHECA_GENERATE_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"generate-{job['id']}", daemon=True).start()
    return dict(job)


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        return dict(job) if job else None
