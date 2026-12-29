"""Notes and region markers on library files.

Each signed-in person keeps their own notes and markers, stored beside their
ratings and tags (never next to the audio, so read-only libraries work). A
marker is a point (``end`` empty) or a region, with a label, colour and note.

Markers already inside WAV files (``cue `` points with ``LIST/adtl`` labels
and region lengths) are read and can be imported. Markers export as CSV,
Audacity label text, REAPER region CSV or a CUE sheet, and import from
Audacity label text.
"""

from __future__ import annotations

import csv
import io
import re
import sqlite3
import struct
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from api import library_marks

COLORS = library_marks.COLORS
MAX_NOTE = 20000
MAX_MARKERS = 2000

_SCHEMA = """
CREATE TABLE IF NOT EXISTS notes (
    owner TEXT NOT NULL,
    path TEXT NOT NULL,
    text TEXT NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (owner, path)
);
CREATE TABLE IF NOT EXISTS markers (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    path TEXT NOT NULL,
    start REAL NOT NULL,
    end REAL,
    label TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS markers_by_path ON markers(owner, path, start);
"""
_ready: set[str] = set()


class NotesError(ValueError):
    pass


@contextmanager
def _Db() -> Iterator[sqlite3.Connection]:  # noqa: N802 - reads like a class at call sites
    with library_marks._connect() as conn:  # noqa: SLF001 - same database file as marks
        key = str(library_marks.db_path())
        if key not in _ready:
            conn.executescript(_SCHEMA)
            _ready.add(key)
        yield conn


def get_note(owner: str, path: str) -> dict[str, Any]:
    with _Db() as conn:
        row = conn.execute("SELECT text, updated_at FROM notes WHERE owner=? AND path=?", (owner, path)).fetchone()
    return {"path": path, "text": row["text"] if row else "", "updated_at": row["updated_at"] if row else None}


def set_note(owner: str, path: str, text: str) -> dict[str, Any]:
    text = (text or "").strip()
    if len(text) > MAX_NOTE:
        raise NotesError(f"Notes are limited to {MAX_NOTE:,} characters")
    with _Db() as conn:
        if text:
            conn.execute("INSERT OR REPLACE INTO notes VALUES (?,?,?,?)", (owner, path, text, time.time()))
        else:
            conn.execute("DELETE FROM notes WHERE owner=? AND path=?", (owner, path))
    return get_note(owner, path)


def search_notes(owner: str, query: str, limit: int = 200) -> list[dict[str, Any]]:
    like = f"%{query.strip()}%"
    with _Db() as conn:
        notes = conn.execute("SELECT path, text, updated_at FROM notes WHERE owner=? AND text LIKE ? "
                             "ORDER BY updated_at DESC LIMIT ?", (owner, like, limit)).fetchall()
        markers = conn.execute("SELECT path, start, label, note FROM markers WHERE owner=? AND (label LIKE ? OR "
                               "note LIKE ?) ORDER BY updated_at DESC LIMIT ?", (owner, like, like, limit)).fetchall()
    return [{"path": r["path"], "kind": "note", "text": r["text"][:300]} for r in notes] + \
        [{"path": r["path"], "kind": "marker", "start": r["start"], "text": r["label"] or r["note"][:300]}
         for r in markers]


def noted_paths(owner: str, paths: list[str]) -> dict[str, dict[str, int]]:
    """For a page of files: which have a note and how many markers."""
    if not paths:
        return {}
    marks = ",".join("?" * len(paths))
    with _Db() as conn:
        notes = {r["path"] for r in conn.execute(f"SELECT path FROM notes WHERE owner=? AND path IN ({marks})",  # noqa: S608
                                                 (owner, *paths))}
        counts = {r["path"]: r["n"] for r in conn.execute(
            f"SELECT path, COUNT(*) n FROM markers WHERE owner=? AND path IN ({marks}) GROUP BY path",  # noqa: S608
            (owner, *paths))}
    return {p: {"note": int(p in notes), "markers": counts.get(p, 0)} for p in paths if p in notes or p in counts}


def _clean_marker(raw: dict[str, Any]) -> dict[str, Any]:
    try:
        start = float(raw.get("start"))
        end = raw.get("end")
        end = float(end) if end not in (None, "") else None
    except (TypeError, ValueError) as exc:
        raise NotesError("start and end must be numbers of seconds") from exc
    if start < 0 or (end is not None and end <= start):
        raise NotesError("A region must end after it starts")
    color = str(raw.get("color") or "")
    if color and color not in COLORS:
        raise NotesError(f"color must be one of {', '.join(COLORS)}")
    return {"start": round(start, 4), "end": round(end, 4) if end is not None else None,
            "label": str(raw.get("label") or "")[:200], "color": color, "note": str(raw.get("note") or "")[:4000]}


def markers(owner: str, path: str) -> list[dict[str, Any]]:
    with _Db() as conn:
        rows = conn.execute("SELECT id, start, end, label, color, note FROM markers WHERE owner=? AND path=? "
                            "ORDER BY start", (owner, path)).fetchall()
    return [dict(r) for r in rows]


def save_marker(owner: str, path: str, raw: dict[str, Any]) -> dict[str, Any]:
    marker = _clean_marker(raw)
    marker_id = str(raw.get("id") or "")
    with _Db() as conn:
        if marker_id:
            done = conn.execute("UPDATE markers SET start=?, end=?, label=?, color=?, note=?, updated_at=? WHERE id=? "
                                "AND owner=? AND path=?", (marker["start"], marker["end"], marker["label"],
                                                           marker["color"], marker["note"], time.time(), marker_id,
                                                           owner, path)).rowcount
            if not done:
                raise NotesError("No such marker")
        else:
            count = conn.execute("SELECT COUNT(*) FROM markers WHERE owner=? AND path=?", (owner, path)).fetchone()[0]
            if count >= MAX_MARKERS:
                raise NotesError(f"A file can hold at most {MAX_MARKERS} markers")
            marker_id = uuid.uuid4().hex[:12]
            conn.execute("INSERT INTO markers VALUES (?,?,?,?,?,?,?,?,?)", (marker_id, owner, path, marker["start"],
                                                                            marker["end"], marker["label"],
                                                                            marker["color"], marker["note"], time.time()))
    return {"id": marker_id, **marker}


def delete_marker(owner: str, path: str, marker_id: str) -> bool:
    with _Db() as conn:
        return bool(conn.execute("DELETE FROM markers WHERE id=? AND owner=? AND path=?",
                                 (marker_id, owner, path)).rowcount)


def import_markers(owner: str, path: str, items: list[dict[str, Any]], *, replace: bool = False) -> int:
    if replace:
        with _Db() as conn:
            conn.execute("DELETE FROM markers WHERE owner=? AND path=?", (owner, path))
    existing = {(round(m["start"], 2), m["label"]) for m in markers(owner, path)}
    added = 0
    for item in items[:MAX_MARKERS]:
        key = (round(float(item.get("start") or 0), 2), str(item.get("label") or "")[:200])
        if key in existing:
            continue
        save_marker(owner, path, item)
        existing.add(key)
        added += 1
    return added


# --------------------------------------------------------------------------- file formats


def read_wav_markers(path: Path) -> list[dict[str, Any]]:
    """Cue points, labels and region lengths stored inside a WAV (or RF64/BW64) file."""
    if path.suffix.lower() not in {".wav", ".wave", ".bwf", ".rf64"}:
        return []
    with path.open("rb") as handle:
        head = handle.read(12)
        if len(head) < 12 or head[:4] not in (b"RIFF", b"RF64", b"BW64") or head[8:12] != b"WAVE":
            return []
        rate = 0
        cues: dict[int, int] = {}
        labels: dict[int, str] = {}
        notes: dict[int, str] = {}
        lengths: dict[int, int] = {}
        size = path.stat().st_size
        while handle.tell() + 8 <= size:
            chunk_id, chunk_len = struct.unpack("<4sI", handle.read(8))
            start = handle.tell()
            if chunk_id == b"fmt ":
                rate = struct.unpack("<HHI", handle.read(8))[2]
            elif chunk_id == b"cue " and chunk_len <= 1_000_000:
                data = handle.read(chunk_len)
                count = struct.unpack("<I", data[:4])[0]
                for i in range(min(count, (len(data) - 4) // 24)):
                    cue_id, _pos, _chunk, _cstart, _bstart, offset = struct.unpack("<II4sIII", data[4 + i * 24:28 + i * 24])
                    cues[cue_id] = offset
            elif chunk_id == b"LIST" and chunk_len <= 4_000_000:
                data = handle.read(chunk_len)
                if data[:4] == b"adtl":
                    pos = 4
                    while pos + 8 <= len(data):
                        sub, sub_len = struct.unpack("<4sI", data[pos:pos + 8])
                        body = data[pos + 8:pos + 8 + sub_len]
                        if sub in (b"labl", b"note") and len(body) >= 4:
                            cue_id = struct.unpack("<I", body[:4])[0]
                            text = body[4:].split(b"\x00")[0].decode("utf-8", "replace")
                            (labels if sub == b"labl" else notes)[cue_id] = text
                        elif sub == b"ltxt" and len(body) >= 8:
                            cue_id, length = struct.unpack("<II", body[:8])
                            lengths[cue_id] = length
                            text = body[20:].split(b"\x00")[0].decode("utf-8", "replace") if len(body) > 20 else ""
                            if text and cue_id not in labels:
                                labels[cue_id] = text
                        pos += 8 + sub_len + (sub_len & 1)
            if chunk_len == 0xFFFFFFFF:
                break
            handle.seek(start + chunk_len + (chunk_len & 1))
    if not rate:
        return []
    out = []
    for cue_id, offset in sorted(cues.items(), key=lambda kv: kv[1]):
        length = lengths.get(cue_id)
        out.append({"start": round(offset / rate, 4), "end": round((offset + length) / rate, 4) if length else None,
                    "label": labels.get(cue_id, f"Marker {cue_id}"), "note": notes.get(cue_id, ""), "source": "file"})
    return out


def parse_audacity_labels(text: str) -> list[dict[str, Any]]:
    out = []
    for line in text.splitlines():
        if line.startswith("\\"):
            continue  # frequency rows of spectral labels
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        try:
            start, end = float(parts[0]), float(parts[1])
        except ValueError:
            continue
        out.append({"start": start, "end": end if end > start else None, "label": parts[2].strip() if len(parts) > 2 else ""})
    return out


def _stamp(seconds: float) -> str:
    frames = int(round(seconds * 75))
    return f"{frames // 4500:02d}:{frames // 75 % 60:02d}:{frames % 75:02d}"


def export_markers(items: list[dict[str, Any]], fmt: str, *, name: str = "audio.wav") -> tuple[str, str, str]:
    """Return (text, media type, file extension)."""
    if fmt == "audacity":
        lines = [f"{m['start']:.6f}\t{(m['end'] or m['start']):.6f}\t{m['label']}" for m in items]
        return "\n".join(lines) + "\n", "text/plain", "txt"
    if fmt == "reaper":
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(["#", "Name", "Start", "End", "Length"])
        for i, m in enumerate(items, start=1):
            kind = "R" if m.get("end") else "M"
            writer.writerow([f"{kind}{i}", m["label"], f"{m['start']:.3f}", f"{m['end']:.3f}" if m.get("end") else "",
                             f"{m['end'] - m['start']:.3f}" if m.get("end") else ""])
        return out.getvalue(), "text/csv", "csv"
    if fmt == "cue":
        clean = re.sub(r'["\r\n]', "", name)
        lines = [f'FILE "{clean}" WAVE']
        for i, m in enumerate(items, start=1):
            label = re.sub(r'["\r\n]', "", m["label"]) or f"Marker {i}"
            lines += [f"  TRACK {i:02d} AUDIO", f'    TITLE "{label}"', f"    INDEX 01 {_stamp(m['start'])}"]
        return "\n".join(lines) + "\n", "application/x-cue", "cue"
    if fmt == "csv":
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(["Start (s)", "End (s)", "Label", "Colour", "Note"])
        for m in items:
            writer.writerow([m["start"], m.get("end") or "", m["label"], m.get("color", ""), m.get("note", "")])
        return out.getvalue(), "text/csv", "csv"
    raise NotesError("format must be csv, audacity, reaper or cue")
