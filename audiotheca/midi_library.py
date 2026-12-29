"""MIDI file library: read Standard MIDI Files, describe them, and find them by tempo, key, length and type.

For each ``.mid``/``.midi`` file: tempo (from the file, else the name), time
signature, length in bars and seconds, note count, pitch range, channels and
track names, whether it is drums (channel 10 or drum-map pitches), chords
(several notes at once) or a melody or bass line, and a key estimated from the
notes. ``notes()`` returns the note list for a piano-roll preview. Results are
cached in the reports folder and refreshed when a file changes.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import struct
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np

MIDI_EXTS = {".mid", ".midi", ".smf", ".kar"}
GM_FAMILIES = ("Piano", "Chromatic perc.", "Organ", "Guitar", "Bass", "Strings", "Ensemble", "Brass", "Reed", "Pipe",
               "Synth lead", "Synth pad", "Synth FX", "Ethnic", "Percussive", "Sound FX")
_BPM_NAME = re.compile(r"(?i)(\d{2,3})\s*bpm")
_lock = threading.Lock()


class MidiError(Exception):
    pass


def _vlq(data: bytes, pos: int) -> tuple[int, int]:
    value = 0
    for _ in range(4):
        if pos >= len(data):
            raise MidiError("Truncated MIDI data")
        byte = data[pos]
        pos += 1
        value = (value << 7) | (byte & 0x7F)
        if not byte & 0x80:
            return value, pos
    raise MidiError("Bad variable-length number")


def parse(raw: bytes) -> dict[str, Any]:
    if raw[:4] == b"RIFF" and raw[8:12] == b"RMID":
        start = raw.find(b"MThd")
        raw = raw[start:] if start >= 0 else b""
    if raw[:4] != b"MThd" or len(raw) < 14:
        raise MidiError("Not a Standard MIDI File")
    header_len = struct.unpack(">I", raw[4:8])[0]
    fmt, ntracks, division = struct.unpack(">HHH", raw[8:14])
    if division & 0x8000:
        raise MidiError("SMPTE-timed MIDI files are not supported")
    ppq = division or 480
    pos = 8 + header_len
    tracks: list[dict[str, Any]] = []
    tempos: list[tuple[int, int]] = []
    signatures: list[tuple[int, int, int]] = []
    keys: list[tuple[int, int, int]] = []
    notes: list[tuple[int, int, int, int, int]] = []  # tick, length, pitch, velocity, channel
    programs: dict[int, int] = {}
    while pos + 8 <= len(raw) and len(tracks) < max(ntracks, 1) + 4:
        chunk, length = struct.unpack(">4sI", raw[pos:pos + 8])
        body = raw[pos + 8:pos + 8 + length]
        pos += 8 + length
        if chunk != b"MTrk":
            continue
        tick, i, status = 0, 0, 0
        name = ""
        open_notes: dict[tuple[int, int], tuple[int, int]] = {}
        count = 0
        while i < len(body):
            delta, i = _vlq(body, i)
            tick += delta
            if i >= len(body):
                break
            byte = body[i]
            if byte & 0x80:
                status = byte
                i += 1
            elif not status:
                raise MidiError("Running status without a status byte")
            if status == 0xFF:
                kind = body[i]
                size, i = _vlq(body, i + 1)
                data = body[i:i + size]
                i += size
                if kind == 0x51 and size == 3:
                    tempos.append((tick, int.from_bytes(data, "big")))
                elif kind == 0x58 and size >= 2:
                    signatures.append((tick, data[0], 2 ** data[1]))
                elif kind == 0x59 and size == 2:
                    keys.append((tick, struct.unpack("b", data[:1])[0], data[1]))
                elif kind in (0x03, 0x04) and not name:
                    name = data.decode("latin-1", "replace").strip()
                elif kind == 0x2F:
                    break
                status = 0
            elif status in (0xF0, 0xF7):
                size, i = _vlq(body, i)
                i += size
                status = 0
            else:
                kind, channel = status & 0xF0, status & 0x0F
                width = 1 if kind in (0xC0, 0xD0) else 2
                data = body[i:i + width]
                i += width
                if kind == 0x90 and len(data) == 2 and data[1] > 0:
                    open_notes[(channel, data[0])] = (tick, data[1])
                elif kind in (0x80, 0x90) and len(data) == 2:
                    began = open_notes.pop((channel, data[0]), None)
                    if began:
                        notes.append((began[0], max(1, tick - began[0]), data[0], began[1], channel))
                        count += 1
                elif kind == 0xC0 and data:
                    programs.setdefault(channel, data[0])
        for (channel, pitch), (began, velocity) in open_notes.items():
            notes.append((began, max(1, tick - began), pitch, velocity, channel))
            count += 1
        tracks.append({"name": name, "notes": count, "end_tick": tick})
    if not tracks:
        raise MidiError("The file has no tracks")
    notes.sort()
    return {"format": fmt, "ppq": ppq, "tracks": tracks, "tempos": sorted(tempos), "signatures": sorted(signatures),
            "keys": sorted(keys), "notes": notes, "programs": programs}


def _seconds(tick: int, ppq: int, tempos: list[tuple[int, int]]) -> float:
    seconds, last_tick, tempo = 0.0, 0, 500000
    for at, value in tempos:
        if at >= tick:
            break
        seconds += (at - last_tick) * tempo / ppq / 1e6
        last_tick, tempo = at, value
    return seconds + (tick - last_tick) * tempo / ppq / 1e6


def describe(path: Path) -> dict[str, Any]:
    from audiotheca.music_analysis import key as key_from_profile

    parsed = parse(path.read_bytes()[:16 * 1024 * 1024])
    notes = parsed["notes"]
    ppq = parsed["ppq"]
    end_tick = max([t["end_tick"] for t in parsed["tracks"]] + [n[0] + n[1] for n in notes] + [0])
    bpm = round(60e6 / parsed["tempos"][0][1], 2) if parsed["tempos"] else None
    bpm_source = "file" if bpm else None
    named = _BPM_NAME.search(path.stem)
    if named and (not bpm or bpm == 120.0):
        bpm, bpm_source = float(named.group(1)), "name"
    sig = parsed["signatures"][0] if parsed["signatures"] else (0, 4, 4)
    beats_per_bar = sig[1] * 4 / sig[2]
    bars = end_tick / ppq / beats_per_bar if ppq else 0
    channels = sorted({n[4] for n in notes})
    pitched = [n for n in notes if n[4] != 9]
    drum_like = bool(notes) and (len(pitched) < 0.2 * len(notes) or
                                 (not parsed["programs"] and all(35 <= n[2] <= 81 for n in notes) and
                                  len({n[2] for n in notes}) <= 12 and _mostly_short(notes, ppq)))
    kind = "drums" if drum_like else _texture(pitched, ppq)
    profile = np.zeros(12)
    for tick, length, pitch, velocity, channel in pitched:
        profile[pitch % 12] += length * velocity
    key_info: dict[str, Any] = {"key": None}
    if parsed["keys"]:
        sharps, minor = parsed["keys"][0][1], parsed["keys"][0][2]
        names_major = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"]
        names_minor = ["Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m"]
        if -7 <= sharps <= 7:
            key_info = {"key": (names_minor if minor else names_major)[sharps + 7], "source": "file"}
    if not key_info["key"] and profile.sum() > 0 and len({n[2] % 12 for n in pitched}) >= 3:
        guess = key_from_profile(profile[None, :] / (np.linalg.norm(profile) + 1e-9))
        if guess.get("key"):
            key_info = {"key": guess["key"], "camelot": guess.get("camelot"), "confidence": guess.get("confidence"),
                        "source": "notes"}
    instruments = sorted({GM_FAMILIES[p // 8] for ch, p in parsed["programs"].items() if ch != 9})
    return {
        "path": str(path), "name": path.stem, "format": parsed["format"], "ppq": ppq, "tracks": len(parsed["tracks"]),
        "track_names": [t["name"] for t in parsed["tracks"] if t["name"]][:16], "bpm": bpm, "bpm_source": bpm_source,
        "tempo_changes": max(0, len(parsed["tempos"]) - 1), "time_signature": f"{sig[1]}/{sig[2]}",
        "bars": round(bars, 2), "seconds": round(_seconds(end_tick, ppq, parsed["tempos"]), 2),
        "notes": len(notes), "pitch_low": min((n[2] for n in pitched), default=None),
        "pitch_high": max((n[2] for n in pitched), default=None), "channels": [c + 1 for c in channels],
        "kind": kind, "key": key_info.get("key"), "key_source": key_info.get("source"),
        "camelot": key_info.get("camelot"), "instruments": instruments,
    }


def _mostly_short(notes: list[tuple[int, int, int, int, int]], ppq: int) -> bool:
    return sum(1 for n in notes if n[1] <= ppq // 4) >= 0.7 * len(notes)


def _texture(pitched: list[tuple[int, int, int, int, int]], ppq: int) -> str:
    if not pitched:
        return "empty"
    starts: dict[int, int] = {}
    for tick, *_ in pitched:
        bucket = tick // max(1, ppq // 16)
        starts[bucket] = starts.get(bucket, 0) + 1
    stacked = sum(1 for c in starts.values() if c >= 3) / max(len(starts), 1)
    mean_pitch = sum(n[2] for n in pitched) / len(pitched)
    if stacked >= 0.4:
        return "chords"
    if mean_pitch < 52:
        return "bass"
    return "melody"


def notes(path: Path, *, limit: int = 20000) -> dict[str, Any]:
    parsed = parse(path.read_bytes()[:16 * 1024 * 1024])
    ppq, tempos = parsed["ppq"], parsed["tempos"]
    rows = [{"t": round(_seconds(t, ppq, tempos), 4), "d": round(_seconds(t + d, ppq, tempos) - _seconds(t, ppq, tempos), 4),
             "p": p, "v": v, "c": c + 1} for t, d, p, v, c in parsed["notes"][:limit]]
    return {"notes": rows, "programs": {str(k + 1): v for k, v in parsed["programs"].items()},
            "truncated": len(parsed["notes"]) > limit}


# --------------------------------------------------------------------------- cached index


def db_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "midi_library.sqlite3"


def _db() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30)
    con.execute("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, folder TEXT, size INTEGER, mtime_ns INTEGER, "
                "data TEXT)")
    return con


def index(root: Path, *, max_files: int = 50000) -> dict[str, Any]:
    seen, added, failed = 0, 0, []
    with _lock, _db() as con:
        known = {r[0]: (r[1], r[2]) for r in con.execute("SELECT path, size, mtime_ns FROM files WHERE path LIKE ?",
                                                         (str(root).rstrip("/\\") + os.sep + "%",))}
        present = set()
        for dirpath, _dirs, filenames in os.walk(root):
            for name in filenames:
                if Path(name).suffix.lower() not in MIDI_EXTS or name.startswith("._"):
                    continue
                item = Path(dirpath) / name
                seen += 1
                if seen > max_files:
                    break
                present.add(str(item))
                st = item.stat()
                if known.get(str(item)) == (st.st_size, st.st_mtime_ns):
                    continue
                try:
                    data = describe(item)
                except (MidiError, OSError, struct.error, IndexError) as exc:
                    data = {"path": str(item), "name": item.stem, "error": str(exc)}
                    failed.append(str(item))
                con.execute("INSERT OR REPLACE INTO files VALUES (?,?,?,?,?)",
                            (str(item), str(item.parent), st.st_size, st.st_mtime_ns, json.dumps(data)))
                added += 1
        gone = [p for p in known if p not in present]
        con.executemany("DELETE FROM files WHERE path=?", [(p,) for p in gone])
    return {"files": min(seen, max_files), "updated": added, "removed": len(gone), "failed": len(failed),
            "indexed_at": time.time()}


def search(root: Path, *, text: str = "", kind: str = "", key: str = "", bpm_min: float | None = None,
           bpm_max: float | None = None, bars: float | None = None, limit: int = 500, offset: int = 0) -> dict[str, Any]:
    with _lock, _db() as con:
        rows = [json.loads(r[0]) for r in con.execute("SELECT data FROM files WHERE path LIKE ? ORDER BY path",
                                                      (str(root).rstrip("/\\") + os.sep + "%",))]
    words = [w.lower() for w in text.split()]

    def keep(row: dict[str, Any]) -> bool:
        if row.get("error"):
            return not (kind or key or bpm_min or bpm_max or bars)
        blob = f"{row['path']} {' '.join(row.get('track_names') or [])}".lower()
        if any(w not in blob for w in words):
            return False
        if kind and row.get("kind") != kind:
            return False
        if key and (row.get("key") or "").lower() != key.lower() and (row.get("camelot") or "").lower() != key.lower():
            return False
        if bpm_min is not None and (row.get("bpm") or 0) < bpm_min:
            return False
        if bpm_max is not None and (row.get("bpm") or 1e9) > bpm_max:
            return False
        return not (bars and abs((row.get("bars") or 0) - bars) > 0.5)

    hits = [r for r in rows if keep(r)]
    facets: dict[str, dict[str, int]] = {"kind": {}, "key": {}, "bars": {}}
    for row in hits:
        for facet in ("kind", "key"):
            value = row.get(facet)
            if value:
                facets[facet][value] = facets[facet].get(value, 0) + 1
        if row.get("bars"):
            label = str(int(round(row["bars"])))
            facets["bars"][label] = facets["bars"].get(label, 0) + 1
    return {"total": len(hits), "rows": hits[offset:offset + limit], "facets": facets, "indexed": len(rows)}
