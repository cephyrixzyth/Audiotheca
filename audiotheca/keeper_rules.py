"""Pick a keeper for every duplicate group from an ordered list of rules.

Rules are tried in order. The first rule that leaves exactly one best copy decides;
a rule that ties narrows the candidates for the next rule. When every rule ties,
the group is left for a person to decide.

Rule kinds (each a dict with ``kind`` and its options):

- ``prefer_folder`` ``{"folders": [...]}``: copies under one of these folders win.
- ``avoid_words`` ``{"words": [...]}``: copies whose path contains a word ("backup",
  "copy", "(1)") lose. Defaults to common copy markers.
- ``newest`` / ``oldest``: by modification time.
- ``highest_quality``: higher bit depth, then sample rate, then channels, read from
  the WAV, AIFF or FLAC header; other formats fall through to the next rule.
- ``largest``: bigger file wins.
- ``shortest_path``: fewer folder levels, then fewer characters.
- ``engine``: the copy the scan recommended keeping.
"""

from __future__ import annotations

import os
import re
import struct
from dataclasses import dataclass
from pathlib import PureWindowsPath, PurePosixPath
from typing import Any, Callable, Iterable

KINDS = ("prefer_folder", "avoid_words", "newest", "oldest", "highest_quality", "largest", "shortest_path", "engine")
DEFAULT_AVOID = ("backup", "copy", "(1)", "(2)", "old", "_delete", "duplicate", "recycle")
MAX_RULES = 12

LABELS = {
    "prefer_folder": "in a preferred folder",
    "avoid_words": "no copy marker in its path",
    "newest": "newest",
    "oldest": "oldest",
    "highest_quality": "highest quality",
    "largest": "largest",
    "shortest_path": "shortest path",
    "engine": "the scan's recommendation",
}


class RuleError(ValueError):
    pass


@dataclass
class Candidate:
    path: str
    size_mb: float | None
    recommended: bool
    _stat: Any = None
    _quality: Any = None


def clean_rules(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or not raw:
        raise RuleError("Add at least one rule.")
    if len(raw) > MAX_RULES:
        raise RuleError(f"Use at most {MAX_RULES} rules.")
    out = []
    for item in raw:
        if not isinstance(item, dict) or item.get("kind") not in KINDS:
            raise RuleError(f"Unknown rule: {item!r}")
        rule: dict[str, Any] = {"kind": item["kind"]}
        if item["kind"] == "prefer_folder":
            folders = [str(f).strip() for f in item.get("folders") or [] if str(f).strip()]
            if not folders:
                raise RuleError("A preferred-folder rule needs at least one folder.")
            rule["folders"] = folders[:20]
        if item["kind"] == "avoid_words":
            words = [str(w).strip().lower() for w in item.get("words") or DEFAULT_AVOID if str(w).strip()]
            rule["words"] = words[:40]
        out.append(rule)
    return out


def _norm(path: str) -> str:
    return path.replace("\\", "/").rstrip("/").lower()


def _under(path: str, folder: str) -> bool:
    p, f = _norm(path), _norm(folder)
    return p == f or p.startswith(f + "/")


def _depth(path: str) -> int:
    cls = PureWindowsPath if ("\\" in path or re.match(r"^[A-Za-z]:", path)) else PurePosixPath
    return len(cls(path).parts)


def audio_quality(path: str) -> tuple[int, int, int] | None:
    """(bit depth, sample rate, channels) from a WAV, AIFF or FLAC header, or None."""
    try:
        with open(path, "rb") as handle:
            head = handle.read(64 * 1024)
    except OSError:
        return None
    if head[:4] in (b"RIFF", b"RF64") and head[8:12] == b"WAVE":
        pos = 12
        while pos + 8 <= len(head):
            cid, size = head[pos:pos + 4], struct.unpack("<I", head[pos + 4:pos + 8])[0]
            if cid == b"fmt " and pos + 24 <= len(head):
                channels, rate = struct.unpack("<HI", head[pos + 10:pos + 16])
                bits = struct.unpack("<H", head[pos + 22:pos + 24])[0]
                return bits, rate, channels
            pos += 8 + size + (size & 1)
        return None
    if head[:4] == b"FORM" and head[8:12] in (b"AIFF", b"AIFC"):
        pos = 12
        while pos + 8 <= len(head):
            cid, size = head[pos:pos + 4], struct.unpack(">I", head[pos + 4:pos + 8])[0]
            if cid == b"COMM" and pos + 26 <= len(head):
                channels, _, bits = struct.unpack(">hIh", head[pos + 8:pos + 16])
                exp = struct.unpack(">H", head[pos + 16:pos + 18])[0] & 0x7FFF
                mant = int.from_bytes(head[pos + 18:pos + 26], "big")
                rate = int(mant * 2.0 ** (exp - 16383 - 63)) if mant else 0
                return bits, rate, channels
            pos += 8 + size + (size & 1)
        return None
    if head[:4] == b"fLaC" and len(head) >= 26:
        info = int.from_bytes(head[18:26], "big")
        rate = info >> 44
        channels = ((info >> 41) & 0x7) + 1
        bits = ((info >> 36) & 0x1F) + 1
        return bits, rate, channels
    return None


def _mtime(c: Candidate, stat: Callable[[str], Any]) -> float | None:
    if c._stat is None:
        try:
            c._stat = stat(c.path)
        except OSError:
            c._stat = False
    return c._stat.st_mtime if c._stat else None


def _score(rule: dict[str, Any], c: Candidate, stat: Callable[[str], Any],
           quality: Callable[[str], Any]) -> Any:
    """Higher is better; None means unknown (never wins on this rule)."""
    kind = rule["kind"]
    if kind == "prefer_folder":
        return 1 if any(_under(c.path, f) for f in rule["folders"]) else 0
    if kind == "avoid_words":
        low = c.path.lower()
        return 0 if any(w in low for w in rule["words"]) else 1
    if kind in ("newest", "oldest"):
        mtime = _mtime(c, stat)
        return None if mtime is None else (mtime if kind == "newest" else -mtime)
    if kind == "highest_quality":
        if c._quality is None:
            c._quality = quality(c.path) or False
        return c._quality or None
    if kind == "largest":
        return c.size_mb
    if kind == "shortest_path":
        return (-_depth(c.path), -len(c.path))
    if kind == "engine":
        return 1 if c.recommended else 0
    return None


def pick(candidates: list[Candidate], rules: list[dict[str, Any]], *,
         stat: Callable[[str], Any] = os.stat,
         quality: Callable[[str], Any] = audio_quality) -> tuple[Candidate | None, str]:
    alive = [c for c in candidates if c.path]
    if len(alive) < 2:
        return (alive[0], "only one copy") if alive else (None, "no copies")
    for rule in rules:
        scored = [(c, _score(rule, c, stat, quality)) for c in alive]
        known = [(c, s) for c, s in scored if s is not None]
        if not known:
            continue
        best = max(s for _, s in known)
        top = [c for c, s in known if s == best]
        if len(top) == 1:
            return top[0], LABELS[rule["kind"]]
        if len(top) < len(alive):
            alive = top
    return None, "every rule tied"


def is_recommended_keeper(recommendation: str) -> bool:
    text = (recommendation or "").lower()
    return "keep" in text and "not" not in text


def propose(groups: Iterable[Any], rules: list[dict[str, Any]], *, existing: dict[str, str] | None = None,
            skip: set[str] | None = None, overwrite: bool = False,
            stat: Callable[[str], Any] = os.stat,
            quality: Callable[[str], Any] = audio_quality) -> list[dict[str, Any]]:
    """One row per group: the keeper the rules choose and why (or why none)."""
    existing = existing or {}
    skip = skip or set()
    rows = []
    for group in groups:
        key = group.dedup_key
        if key in skip:
            continue
        current = existing.get(key, "")
        if current and not overwrite:
            rows.append({"dedup_key": key, "keeper": current, "reason": "already decided", "changed": False,
                         "previous": current})
            continue
        candidates = [Candidate(m.full_path, m.size_mb, is_recommended_keeper(m.recommendation))
                      for m in group.members]
        keeper, reason = pick(candidates, rules, stat=stat, quality=quality)
        rows.append({
            "dedup_key": key,
            "keeper": keeper.path if keeper else "",
            "reason": reason,
            "changed": bool(keeper) and keeper.path != current,
            "previous": current,
            "copies": len(candidates),
        })
    return rows
