"""Speech transcripts: what is said in library audio and Studio clips.

Transcription runs locally and is optional. It uses, in order:

1. an extension that defines ``transcribe(path, language) -> list[dict]``
   (see ``audiotheca.extensions``); each item has ``start``, ``end`` and
   ``text`` (one word, or a phrase that is split into words evenly), and may
   have ``speaker``;
2. faster-whisper, when the ``faster_whisper`` package is installed
   (``pip install faster-whisper``), with word timestamps;
3. OpenAI's open-source Whisper, when the ``whisper`` package is installed;
4. whisper.cpp, when a ``whisper-cli`` (or ``whisper-cpp``) program is on the
   PATH and ``AUDIOTHECA_WHISPER_MODEL`` names a ggml model file. It needs
   ffmpeg to convert the audio to 16 kHz WAV first.

Nothing is downloaded or installed by Audiotheca itself. Transcripts are
stored as JSON under ``<reports>/transcripts/``, keyed by the file's path and
checked against its size and modification time, so a changed file is
transcribed again. The library is searchable by the words in them.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Iterable

from api.paths import report_dir

MODEL = os.environ.get("AUDIOTHECA_WHISPER_SIZE", "base")
TIMEOUT_SECONDS = 4 * 60 * 60
MAX_JOBS = 20
MAX_WORDS = 200_000
MAX_FILES_PER_JOB = 5000

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}
_models: dict[str, Any] = {}


class TranscriptError(Exception):
    pass


def store_dir() -> Path:
    raw = os.environ.get("AUDIOTHECA_TRANSCRIPTS_DIR", "").strip()
    return Path(raw) if raw else report_dir() / "transcripts"


# --------------------------------------------------------------------------- engines


def _extension_hook() -> tuple[str, Callable[..., Any]] | None:
    try:
        from audiotheca import extensions
    except ImportError:
        return None
    if not extensions.enabled():
        return None
    for module in extensions.load()[0]:
        hook = getattr(module, "transcribe", None)
        if callable(hook):
            return Path(getattr(module, "__file__", "extension")).stem, hook
    return None


def _has(module: str) -> bool:
    return importlib.util.find_spec(module) is not None


def _whisper_cpp() -> tuple[str, str] | None:
    model = os.environ.get("AUDIOTHECA_WHISPER_MODEL", "").strip()
    exe = shutil.which("whisper-cli") or shutil.which("whisper-cpp")
    if exe and model and Path(model).is_file() and _ffmpeg():
        return exe, model
    return None


def _ffmpeg() -> str | None:
    return os.environ.get("AUDIOTHECA_FFMPEG") or shutil.which("ffmpeg")


def engine() -> str | None:
    hook = _extension_hook()
    if hook:
        return f"extension:{hook[0]}"
    if _has("faster_whisper"):
        return "faster-whisper"
    if _has("whisper"):
        return "whisper"
    if _whisper_cpp():
        return "whisper.cpp"
    return None


def status() -> dict[str, Any]:
    """Which transcriber is available, how many transcripts are stored, and how to get one."""
    name = engine()
    stored = 0
    try:
        stored = sum(1 for _ in store_dir().glob("*.json"))
    except OSError:
        pass
    return {
        "available": name is not None,
        "engine": name,
        "stored": stored,
        "install": None if name else {
            "summary": "Transcripts need Whisper, a free speech recogniser that runs on this computer.",
            "command": "python -m pip install faster-whisper",
            "notes": [
                "Run the command in the Python environment Audiotheca uses, then restart Audiotheca.",
                f"The first transcript downloads the '{MODEL}' model (about 150 MB). Set AUDIOTHECA_WHISPER_SIZE to small, medium or large-v3 for better accuracy.",
                "Or install whisper.cpp, put whisper-cli on the PATH and set AUDIOTHECA_WHISPER_MODEL to a ggml model file.",
                "Expect roughly real time on a CPU with the base model; a supported GPU is much faster.",
            ],
        },
    }


def _split_phrase(start: float, end: float, text: str, speaker: str | None = None) -> list[dict[str, Any]]:
    parts = [p for p in str(text).split() if p]
    if not parts:
        return []
    step = max(0.0, end - start) / len(parts)
    out = []
    for i, p in enumerate(parts):
        w = {"start": round(start + i * step, 3), "end": round(start + (i + 1) * step, 3), "text": p[:200]}
        if speaker:
            w["speaker"] = str(speaker)[:60]
        out.append(w)
    return out


def _clean_words(items: Iterable[Any]) -> list[dict[str, Any]]:
    words: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            start, end = float(item.get("start", 0)), float(item.get("end", 0))
        except (TypeError, ValueError):
            continue
        if not (start >= 0 and end >= start) or end - start > 600:
            continue
        words.extend(_split_phrase(start, end, item.get("text", ""), item.get("speaker")))
        if len(words) >= MAX_WORDS:
            break
    words.sort(key=lambda w: w["start"])
    return words[:MAX_WORDS]


def _faster_whisper(path: Path, language: str | None) -> list[dict[str, Any]]:
    from faster_whisper import WhisperModel  # type: ignore[import-not-found]

    model = _models.get("faster") or WhisperModel(MODEL, device="auto", compute_type="int8")
    _models["faster"] = model
    segments, _info = model.transcribe(str(path), language=language or None, word_timestamps=True, vad_filter=True)
    out = []
    for seg in segments:
        for w in getattr(seg, "words", None) or []:
            out.append({"start": w.start, "end": w.end, "text": w.word})
        if not getattr(seg, "words", None):
            out.append({"start": seg.start, "end": seg.end, "text": seg.text})
    return out


def _openai_whisper(path: Path, language: str | None) -> list[dict[str, Any]]:
    import whisper  # type: ignore[import-not-found]

    model = _models.get("whisper") or whisper.load_model(MODEL)
    _models["whisper"] = model
    result = model.transcribe(str(path), language=language or None, word_timestamps=True)
    out = []
    for seg in result.get("segments", []):
        words = seg.get("words") or []
        if words:
            out.extend({"start": w["start"], "end": w["end"], "text": w["word"]} for w in words)
        else:
            out.append({"start": seg["start"], "end": seg["end"], "text": seg["text"]})
    return out


def _run_whisper_cpp(path: Path, language: str | None) -> list[dict[str, Any]]:
    found = _whisper_cpp()
    ffmpeg = _ffmpeg()
    if not found or not ffmpeg:
        raise TranscriptError("whisper.cpp is not set up.")
    exe, model = found
    with tempfile.TemporaryDirectory(prefix="audiotheca-stt-") as work:
        wav = Path(work) / "in.wav"
        conv = subprocess.run([ffmpeg, "-nostdin", "-loglevel", "error", "-i", str(path), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)],
                              capture_output=True, text=True, timeout=TIMEOUT_SECONDS, check=False)
        if conv.returncode != 0:
            raise TranscriptError("ffmpeg could not read this file: " + (conv.stderr or "").strip()[-200:])
        out = Path(work) / "out"
        cmd = [exe, "-m", model, "-f", str(wav), "-oj", "-ml", "1", "-sow", "-of", str(out)]
        if language:
            cmd += ["-l", language]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT_SECONDS, check=False)
        if proc.returncode != 0:
            raise TranscriptError("whisper.cpp failed: " + (proc.stderr or proc.stdout or "").strip()[-200:])
        data = json.loads((Path(str(out) + ".json")).read_text(encoding="utf8", errors="replace"))
        items = []
        for seg in data.get("transcription", []):
            off = seg.get("offsets") or {}
            items.append({"start": off.get("from", 0) / 1000, "end": off.get("to", 0) / 1000, "text": seg.get("text", "")})
        return items


def transcribe_file(path: Path, language: str | None = None) -> dict[str, Any]:
    """Transcribes one file now. Returns {words, engine, language}."""
    lang = (language or "").strip().lower()[:12] or None
    if lang and not re.fullmatch(r"[a-z]{2,3}(-[a-z0-9]{2,8})?", lang):
        raise TranscriptError("Use a language code such as en, de or pt-br.")
    hook = _extension_hook()
    if hook:
        raw, name = hook[1](str(path), lang), f"extension:{hook[0]}"
    elif _has("faster_whisper"):
        raw, name = _faster_whisper(path, lang), "faster-whisper"
    elif _has("whisper"):
        raw, name = _openai_whisper(path, lang), "whisper"
    elif _whisper_cpp():
        raw, name = _run_whisper_cpp(path, lang), "whisper.cpp"
    else:
        raise TranscriptError("No speech recogniser is installed.")
    return {"words": _clean_words(raw), "engine": name, "language": lang}


# --------------------------------------------------------------------------- storage


def _key(path: Path) -> str:
    return hashlib.sha256(os.fsencode(os.path.normcase(str(path.resolve())))).hexdigest()[:32]


def _stamp(path: Path) -> tuple[int, int]:
    st = path.stat()
    return st.st_size, st.st_mtime_ns


def save(path: Path, result: dict[str, Any]) -> dict[str, Any]:
    size, mtime = _stamp(path)
    record = {"path": str(path), "size": size, "mtime_ns": mtime, "at": time.time(),
              "engine": result.get("engine"), "language": result.get("language"), "words": result["words"]}
    folder = store_dir()
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{_key(path)}.json"
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False), encoding="utf8")
    os.replace(tmp, target)
    return record


def load(path: Path, *, current_only: bool = True) -> dict[str, Any] | None:
    target = store_dir() / f"{_key(path)}.json"
    try:
        record = json.loads(target.read_text(encoding="utf8"))
    except (OSError, ValueError):
        return None
    if current_only:
        try:
            if (record.get("size"), record.get("mtime_ns")) != _stamp(path):
                return None
        except OSError:
            return None
    return record


def forget(path: Path) -> bool:
    try:
        (store_dir() / f"{_key(path)}.json").unlink()
        return True
    except OSError:
        return False


def _records() -> Iterable[dict[str, Any]]:
    try:
        files = sorted(store_dir().glob("*.json"))
    except OSError:
        return
    for f in files:
        try:
            yield json.loads(f.read_text(encoding="utf8"))
        except (OSError, ValueError):
            continue


_WORD = re.compile(r"[^\w' ]+", re.UNICODE)


def _norm(text: str) -> str:
    return _WORD.sub("", str(text).lower()).strip()


def search(query: str, *, roots: list[Path] | None = None, limit: int = 200, context: int = 8) -> dict[str, Any]:
    """Finds a word or phrase in every stored transcript. The last query word matches as a prefix."""
    q = [w for w in _norm(query).split() if w]
    if not q:
        return {"query": query, "hits": [], "files": 0}
    hits: list[dict[str, Any]] = []
    files = 0
    root_strs = [os.path.normcase(str(r.resolve())) for r in roots or []]
    for rec in _records():
        path = str(rec.get("path", ""))
        if root_strs and not any(os.path.normcase(path).startswith(r.rstrip("\\/") + os.sep) or os.path.normcase(path) == r for r in root_strs):
            continue
        words = rec.get("words") or []
        keys = [_norm(w.get("text", "")) for w in words]
        found = False
        for i in range(len(keys) - len(q) + 1):
            if all(keys[i + j] == q[j] for j in range(len(q) - 1)) and keys[i + len(q) - 1].startswith(q[-1]):
                found = True
                a, b = max(0, i - context), min(len(words), i + len(q) + context)
                hits.append({
                    "path": path,
                    "time": words[i]["start"],
                    "end": words[i + len(q) - 1]["end"],
                    "before": " ".join(w["text"] for w in words[a:i]),
                    "match": " ".join(w["text"] for w in words[i:i + len(q)]),
                    "after": " ".join(w["text"] for w in words[i + len(q):b]),
                })
                if len(hits) >= limit:
                    return {"query": query, "hits": hits, "files": files + 1, "truncated": True}
        files += found
    return {"query": query, "hits": hits, "files": files}


# --------------------------------------------------------------------------- background jobs


def _prune() -> None:
    finished = sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])
    while len(_jobs) > MAX_JOBS and finished:
        _jobs.pop(finished.pop(0)["id"], None)


def start(paths: list[Path], *, language: str | None = None, redo: bool = False, keep: bool = True,
          cleanup: list[Path] | None = None) -> dict[str, Any]:
    """Transcribes files one after another in the background. Files with a current transcript are skipped unless `redo`."""
    if not engine():
        raise TranscriptError("No speech recogniser is installed.")
    if not paths:
        raise TranscriptError("No audio files to transcribe.")
    with _lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            raise TranscriptError("A transcription is already running. Wait for it to finish.")
        job = {"id": uuid.uuid4().hex[:12], "status": "running", "started": time.time(), "finished": None,
               "total": len(paths), "done": 0, "skipped": 0, "failed": [], "current": None, "result": None,
               "error": None, "cancel": False}
        _jobs[job["id"]] = job
        _prune()

    def work() -> None:
        try:
            for path in paths:
                with _lock:
                    if job["cancel"]:
                        break
                    job["current"] = str(path) if keep else None
                if keep and not redo and load(path):
                    with _lock:
                        job["skipped"] += 1
                        job["done"] += 1
                    continue
                try:
                    result = transcribe_file(path, language)
                    if keep:
                        save(path, result)
                    else:
                        with _lock:
                            job["result"] = result
                except Exception as exc:  # noqa: BLE001 - a recogniser or extension failed on one file
                    with _lock:
                        job["failed"].append({"path": str(path) if keep else "", "error": str(exc)[:300]})
                with _lock:
                    job["done"] += 1
            outcome = {"status": "cancelled" if job["cancel"] else ("failed" if len(job["failed"]) == len(paths) else "done")}
            if outcome["status"] == "failed":
                outcome["error"] = job["failed"][0]["error"]
        finally:
            for p in cleanup or []:
                try:
                    p.unlink()
                except OSError:
                    pass
        with _lock:
            job.update(outcome, finished=time.time(), current=None)

    if os.environ.get("AUDIOTHECA_TRANSCRIPTS_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"stt-{job['id']}", daemon=True).start()
    return _public(job)


def _public(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if k != "cancel"}


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        return _public(dict(job)) if job else None


def cancel(job_id: str) -> bool:
    with _lock:
        job = _jobs.get(job_id)
        if not job or job["status"] != "running":
            return False
        job["cancel"] = True
        return True


def audio_files(folder: Path, exts: frozenset[str], limit: int = MAX_FILES_PER_JOB) -> list[Path]:
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        for name in sorted(filenames):
            if Path(name).suffix.lower() in exts:
                p = Path(dirpath) / name
                if not p.is_symlink():
                    out.append(p)
                    if len(out) >= limit:
                        return out
    return out


def to_srt(words: list[dict[str, Any]]) -> str:
    """Subtitles for the API's download link: one cue per sentence or per 6 seconds."""
    cues: list[tuple[float, float, str]] = []
    cur: list[dict[str, Any]] = []
    for w in words:
        if cur and (w["start"] - cur[-1]["end"] > 0.7 or w["end"] - cur[0]["start"] > 6 or str(cur[-1]["text"]).endswith((".", "?", "!"))):
            cues.append((cur[0]["start"], cur[-1]["end"], " ".join(x["text"] for x in cur)))
            cur = []
        cur.append(w)
    if cur:
        cues.append((cur[0]["start"], cur[-1]["end"], " ".join(x["text"] for x in cur)))

    def stamp(t: float) -> str:
        ms = int(round(max(0.0, t) * 1000))
        return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"

    return "\r\n".join(f"{i}\r\n{stamp(a)} --> {stamp(b)}\r\n{t}\r\n" for i, (a, b, t) in enumerate(cues, 1))
