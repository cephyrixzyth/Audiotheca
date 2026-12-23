"""Acoustic near-duplicate grouping via Chromaprint similarity (cross-format lane).

Files are fingerprinted with ``fpcalc -raw`` (about eight 32-bit items per second) and
compared pairwise. Each pair is scored by the share of matching bits at the best time
offset within ``MAX_OFFSET_ITEMS``, so a copy with leading silence trimmed or added still
lines up. Pairs whose durations differ by more than ``MIN_DURATION_RATIO`` or that overlap
for less than ``MIN_OVERLAP`` of the longer file are not compared: an excerpt or a loop
cut from a longer track is not a duplicate of it.

Calibration (``scripts/calibrate_near_dupes.py``, synthetic corpus of 12 tracks x 9
variants): MP3 128k/64k, Ogg, 48 kHz FLAC, -9 dB gain, 0.7 s trim and 1.3 s pad all score
0.84-1.0 against the original; a 200 Hz-6 kHz band-limit scores 0.76-0.80. Unrelated
tracks score at most 0.68. ``DEFAULT_THRESHOLD`` sits in that gap.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from audiotheca.audio_fingerprint import AUDIO_EXTS, raw_fingerprint
from audiotheca.reference_dedupe_engine import acoustic_fingerprint

DEFAULT_THRESHOLD = 0.72
MAX_PATHS = 500
#: About 8 s either way (Chromaprint emits ~8.07 items per second).
MAX_OFFSET_ITEMS = 64
MIN_OVERLAP = 0.8
MIN_DURATION_RATIO = 0.8
#: Offsets are searched on this many items, then the best few are scored on the whole overlap.
COARSE_ITEMS = 256
MIN_ITEMS = 16


def _popcount(values: np.ndarray) -> int:
    if hasattr(np, "bitwise_count"):
        return int(np.bitwise_count(values).sum())
    return int(np.unpackbits(values.view(np.uint8)).sum())


def _match_at(a: np.ndarray, b: np.ndarray, offset: int, limit: int | None = None) -> tuple[float, int]:
    """Share of equal bits with ``a`` shifted ``offset`` items against ``b``, and the overlap."""
    x, y = (a[offset:], b) if offset >= 0 else (a, b[-offset:])
    n = min(len(x), len(y))
    if limit is not None:
        n = min(n, limit)
    if n <= 0:
        return 0.0, 0
    return 1.0 - _popcount(x[:n] ^ y[:n]) / (n * 32), n


def raw_similarity(
    left: list[int] | np.ndarray,
    right: list[int] | np.ndarray,
    *,
    max_offset: int = MAX_OFFSET_ITEMS,
    min_overlap: float = MIN_OVERLAP,
) -> float:
    """Best bit similarity in [0, 1] of two raw Chromaprint item lists over time offsets."""
    a = np.asarray(left, dtype=np.uint32)
    b = np.asarray(right, dtype=np.uint32)
    shorter = min(len(a), len(b))
    if shorter < MIN_ITEMS:
        return 1.0 if shorter and len(a) == len(b) and np.array_equal(a, b) else 0.0
    # Overlap is measured against the longer list, so an excerpt never matches its source.
    need = max(MIN_ITEMS, int(max(len(a), len(b)) * min_overlap))
    candidates: list[tuple[float, int]] = []
    for offset in range(-max_offset, max_offset + 1):
        x_len = len(a) - max(offset, 0)
        y_len = len(b) - max(-offset, 0)
        if min(x_len, y_len) < need:
            continue
        score, _n = _match_at(a, b, offset, COARSE_ITEMS)
        candidates.append((score, offset))
    if not candidates:
        return 0.0
    candidates.sort(reverse=True)
    return max(_match_at(a, b, offset)[0] for _score, offset in candidates[:3])


def _decode_fingerprint(fp: str) -> list[int] | None:
    """Decode a compressed Chromaprint string when pyacoustid is installed."""
    try:
        import acoustid  # type: ignore[import-untyped]

        decode = getattr(getattr(acoustid, "chromaprint", None), "decode_fingerprint", None)
        if decode is None:
            return None
        decoded, _version = decode(fp)
        return list(decoded) if decoded else None
    except Exception:  # noqa: BLE001
        return None


def fingerprint_similarity(a: str, b: str) -> float:
    """Similarity in [0, 1] of two compressed fingerprints. Exact match = 1.0."""
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    left = _decode_fingerprint(a)
    right = _decode_fingerprint(b)
    if not left or not right:
        return 0.0
    return raw_similarity(left, right)


def _fingerprint_row(path: Path) -> dict[str, Any]:
    raw = raw_fingerprint(path)
    if raw.get("ok") and raw.get("items"):
        items = np.asarray(raw["items"], dtype=np.uint32)
        return {
            "path": str(path),
            "ok": True,
            "items": items,
            "fingerprint": items.tobytes().hex(),
            "duration": raw.get("duration"),
            "backend": raw.get("backend", "chromaprint"),
            "ext": path.suffix.lower(),
            "mode": "chromaprint",
        }

    heuristic = acoustic_fingerprint(path)
    return {
        "path": str(path),
        "ok": bool(heuristic.get("fingerprint")),
        "fingerprint": heuristic.get("fingerprint"),
        "duration": heuristic.get("duration_s"),
        "backend": "hash_duration_heuristic",
        "ext": path.suffix.lower(),
        "mode": "heuristic",
        "error": raw.get("error"),
    }


def _durations_close(left: dict[str, Any], right: dict[str, Any]) -> bool:
    try:
        a = float(left.get("duration") or 0)
        b = float(right.get("duration") or 0)
    except (TypeError, ValueError):
        return True
    if a <= 0 or b <= 0:
        return True
    return min(a, b) / max(a, b) >= MIN_DURATION_RATIO


class _Clusters:
    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def find(self, key: str) -> str:
        self.parent.setdefault(key, key)
        while self.parent[key] != key:
            self.parent[key] = self.parent[self.parent[key]]
            key = self.parent[key]
        return key

    def union(self, a: str, b: str) -> None:
        self.parent[self.find(a)] = self.find(b)


def find_near_duplicates(
    paths: list[str | Path],
    *,
    threshold: float = DEFAULT_THRESHOLD,
    max_paths: int = MAX_PATHS,
) -> dict[str, Any]:
    """
    Group paths that are acoustically near-duplicates (cross-format friendly).

    Uses raw Chromaprint items when fpcalc (or pyacoustid) is available; otherwise falls back
    to exact groups from a hash/duration heuristic. Copies that match each other transitively
    form one group, whose ``similarity`` is its weakest matching pair.
    """
    cleaned: list[Path] = []
    for raw in paths[: max(1, max_paths)]:
        target = Path(raw)
        if target.is_file() and target.suffix.lower() in AUDIO_EXTS | {".wave", ".ncw"}:
            cleaned.append(target)

    rows = [_fingerprint_row(path) for path in cleaned]
    usable = [row for row in rows if row.get("ok") and row.get("fingerprint")]
    by_path = {str(row["path"]): row for row in usable}

    clusters = _Clusters()
    weakest: dict[frozenset[str], float] = {}
    edges: list[tuple[str, str, float]] = []

    by_fp: dict[str, list[dict[str, Any]]] = {}
    for row in usable:
        by_fp.setdefault(str(row["fingerprint"]), []).append(row)
    for members in by_fp.values():
        for other in members[1:]:
            edges.append((str(members[0]["path"]), str(other["path"]), 1.0))

    chroma_rows = [row for row in usable if row.get("mode") == "chromaprint"]
    for i, left in enumerate(chroma_rows):
        for right in chroma_rows[i + 1 :]:
            if left["fingerprint"] == right["fingerprint"] or not _durations_close(left, right):
                continue
            score = raw_similarity(left["items"], right["items"])
            if score >= threshold:
                edges.append((str(left["path"]), str(right["path"]), score))

    for a, b, _score in edges:
        clusters.union(a, b)
    members_of: dict[str, list[str]] = {}
    for path in by_path:
        members_of.setdefault(clusters.find(path), []).append(path)
    for a, b, score in edges:
        root = clusters.find(a)
        key = frozenset(members_of[root])
        weakest[key] = min(weakest.get(key, 1.0), score)

    groups: list[dict[str, Any]] = []
    for members in members_of.values():
        if len(members) < 2:
            continue
        rows_in = [by_path[path] for path in members]
        similarity = weakest.get(frozenset(members), 1.0)
        exact = len({str(row["fingerprint"]) for row in rows_in}) == 1
        exts = sorted({str(row["ext"]) for row in rows_in})
        groups.append(
            {
                "kind": "exact" if exact else "near",
                "similarity": round(similarity, 4),
                "fingerprint": str(rows_in[0]["fingerprint"]) if exact and rows_in[0]["mode"] == "heuristic" else None,
                "paths": members,
                "count": len(members),
                "cross_format": len(exts) > 1,
                "exts": exts,
                "mode": rows_in[0].get("mode"),
                "backend": rows_in[0].get("backend"),
            }
        )

    groups.sort(key=lambda g: (-float(g.get("similarity") or 0), -int(g.get("count") or 0)))
    return {
        "scanned": len(cleaned),
        "fingerprinted": len(usable),
        "threshold": threshold,
        "group_count": len(groups),
        "groups": groups,
        "errors": [
            {"path": row["path"], "error": row.get("error")}
            for row in rows
            if not row.get("ok") and row.get("error")
        ][:50],
        "mode": "acoustic_near_dupe",
    }
