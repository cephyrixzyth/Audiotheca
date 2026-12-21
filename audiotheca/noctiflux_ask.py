"""Answers for Noctiflux blueprints that ask Audiotheca about a file before processing it.

The Audiotheca element plugin for Noctiflux (``integrations/noctiflux-plugin``) calls
``POST /api/integrations/noctiflux/ask`` with the path as Noctiflux sees it. The path is mapped back
with the bridge's path mappings and must be inside a library folder. Every check is read-only.

Checks:

``identify``  the vendor guessed from the name (or an installer's version info) and, for audio,
              the sound types Audiotheca hears.
``duplicate`` other files in the same library folder with exactly the same content.
``marks``     the file's rating, favorite, color and tags, and whether they say to keep it as is.
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any

CHECKS = ("identify", "duplicate", "marks")
AUDIO_EXTS = (".wav", ".aif", ".aiff", ".flac", ".mp3", ".ogg", ".m4a")
SIZE_INDEX_TTL_S = 600.0
SIZE_INDEX_MAX_FILES = 500_000
MAX_SAME_SIZE = 50
_SKIP_DIRS = {"_delete-canidates", ".unpack", ".git", "@eaDir", "#recycle", "$RECYCLE.BIN"}

_size_lock = threading.Lock()
_size_index: dict[str, tuple[float, dict[int, list[str]], bool]] = {}


def _norm(path: str) -> str:
    return os.path.normcase(os.path.normpath(path))


def identify(path: Path) -> dict[str, Any]:
    from audiotheca.import_pipeline import identify_name

    result: dict[str, Any] = {**identify_name(path.name, path), "sound_types": []}
    if path.suffix.lower() in AUDIO_EXTS:
        try:
            from audiotheca import sound_types

            result["sound_types"] = sound_types.classify(str(path))["types"]
        except Exception as exc:  # noqa: BLE001 - optional analysis; unreadable audio is not an error here
            result["sound_types_error"] = str(exc)
    result["known"] = bool(result.get("vendor")) or bool(result["sound_types"])
    return result


def _sizes(root: Path) -> tuple[dict[int, list[str]], bool]:
    """Files under ``root`` grouped by size, cached for a few minutes."""
    key = _norm(str(root))
    now = time.monotonic()
    with _size_lock:
        cached = _size_index.get(key)
        if cached and now - cached[0] < SIZE_INDEX_TTL_S:
            return cached[1], cached[2]
    by_size: dict[int, list[str]] = {}
    seen = 0
    complete = True
    for current, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS and not d.startswith(".")]
        for name in files:
            seen += 1
            if seen > SIZE_INDEX_MAX_FILES:
                complete = False
                break
            full = os.path.join(current, name)
            try:
                size = os.path.getsize(full)
            except OSError:
                continue
            if size:
                by_size.setdefault(size, []).append(full)
        if not complete:
            break
    with _size_lock:
        _size_index[key] = (now, by_size, complete)
    return by_size, complete


def forget_sizes() -> None:
    with _size_lock:
        _size_index.clear()


def duplicate(path: Path, root: Path) -> dict[str, Any]:
    from audiotheca.content_hash import content_hash

    try:
        size = path.stat().st_size
    except OSError as exc:
        return {"duplicate": False, "matches": [], "error": str(exc)}
    by_size, complete = _sizes(root)
    others = [p for p in by_size.get(size, []) if _norm(p) != _norm(str(path)) and os.path.exists(p)]
    result: dict[str, Any] = {"duplicate": False, "matches": [], "searched": str(root), "complete": complete}
    if not others:
        return result
    mine = content_hash(path)
    if mine is None:
        result["error"] = "The file could not be read"
        return result
    for other in others[:MAX_SAME_SIZE]:
        if content_hash(other) == mine:
            result["matches"].append(other)
    result["duplicate"] = bool(result["matches"])
    if len(others) > MAX_SAME_SIZE:
        result["complete"] = False
    return result


def marks(path: Path, owner: str, *, keep_rating: int = 4, keep_tags: list[str] | None = None) -> dict[str, Any]:
    from api import library_marks

    mark = library_marks.get_marks(owner, [str(path)]).get(str(path)) or {}
    tags = [str(t).lower() for t in mark.get("tags") or []]
    wanted = [t.lower() for t in (keep_tags if keep_tags is not None else ["keep"])]
    reasons = []
    if mark.get("favorite"):
        reasons.append("favorite")
    rating = int(mark.get("rating") or 0)
    if keep_rating and rating >= keep_rating:
        reasons.append(f"rated {rating}")
    reasons += [f"tagged {t}" for t in wanted if t in tags]
    return {"rating": rating, "favorite": bool(mark.get("favorite")), "color": mark.get("color") or "",
            "tags": mark.get("tags") or [], "keep": bool(reasons), "reasons": reasons}


def library_root_for(path: Path) -> Path | None:
    from api import security

    best: Path | None = None
    for root in security.library_roots():
        try:
            path.resolve().relative_to(root.resolve())
        except ValueError:
            continue
        if best is None or len(str(root)) > len(str(best)):
            best = root
    return best


def ask(path: Path, checks: list[str], *, owner: str, keep_rating: int = 4,
        keep_tags: list[str] | None = None) -> dict[str, Any]:
    unknown = [c for c in checks if c not in CHECKS]
    if unknown:
        raise ValueError("Unknown check: " + ", ".join(unknown))
    if not path.is_file():
        raise ValueError("Audiotheca cannot see that file. Check the path mappings under Noctiflux → Connection.")
    answer: dict[str, Any] = {"path": str(path)}
    if "identify" in checks:
        answer["identify"] = identify(path)
    if "duplicate" in checks:
        root = library_root_for(path) or path.parent
        answer["duplicate"] = duplicate(path, root)
    if "marks" in checks:
        answer["marks"] = marks(path, owner, keep_rating=keep_rating, keep_tags=keep_tags)
    return answer
