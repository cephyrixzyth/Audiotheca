"""DJ software interop: cue points and beat grids stored in audio file tags by
Serato, and mapping file paths from another computer's DJ library onto this
library's files.

Serato keeps its markers inside the audio file: ID3 GEOB frames in MP3 and
AIFF ("Serato Markers2", "Serato BeatGrid"), base64 Vorbis comments in FLAC
and Ogg (SERATO_MARKERS_V2, SERATO_BEATGRID) and freeform atoms in MP4.
"""

from __future__ import annotations

import base64
import binascii
import os
import re
import struct
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Iterable
from urllib.parse import unquote, urlparse

try:  # mutagen is a recommended dependency; markers are skipped without it.
    from mutagen import File as MutagenFile  # type: ignore[import-untyped]
except ImportError:  # pragma: no cover - exercised only without mutagen
    MutagenFile = None  # type: ignore[assignment]

AUDIO_SUFFIXES = frozenset({".wav", ".wave", ".mp3", ".flac", ".ogg", ".opus", ".aif", ".aiff", ".m4a", ".mp4", ".aac", ".alac"})


def _b64(data: bytes) -> bytes:
    text = re.sub(rb"[^A-Za-z0-9+/=]", b"", data.split(b"\x00", 1)[0])
    text = text.rstrip(b"=")
    if len(text) % 4 == 1:  # Serato drops the last character of some payloads.
        text += b"A"
    text += b"=" * (-len(text) % 4)
    return base64.b64decode(text)


def _unwrap(value: bytes, description: bytes) -> bytes:
    """The GEOB body inside a FLAC, Ogg or MP4 tag (base64 of mime, file name, description and body)."""
    try:
        raw = _b64(value)
    except (binascii.Error, ValueError):
        return b""
    marker = description + b"\x00"
    at = raw.find(marker)
    return raw[at + len(marker):] if at >= 0 else raw


def parse_markers2(body: bytes) -> dict[str, Any]:
    """Decode a "Serato Markers2" body: hot cues, saved loops, colour and BPM lock."""
    out: dict[str, Any] = {"cues": [], "loops": [], "bpm_lock": False}
    if len(body) < 2:
        return out
    try:
        data = _b64(body[2:]) if body[:2] == b"\x01\x01" else body
    except (binascii.Error, ValueError):
        return out
    if data[:2] == b"\x01\x01":
        data = data[2:]
    pos = 0
    while pos < len(data):
        end = data.find(b"\x00", pos)
        if end <= pos:
            break
        name = data[pos:end].decode("latin-1")
        if end + 5 > len(data):
            break
        (length,) = struct.unpack(">I", data[end + 1:end + 5])
        entry = data[end + 5:end + 5 + length]
        pos = end + 5 + length
        if name == "CUE" and len(entry) >= 12:
            label = entry[12:].split(b"\x00", 1)[0].decode("utf-8", "replace")
            out["cues"].append({
                "index": entry[1],
                "position": struct.unpack(">I", entry[2:6])[0] / 1000.0,
                "color": "#%02x%02x%02x" % (entry[7], entry[8], entry[9]),
                "name": label,
            })
        elif name == "LOOP" and len(entry) >= 20:
            out["loops"].append({
                "index": entry[1],
                "start": struct.unpack(">I", entry[2:6])[0] / 1000.0,
                "end": struct.unpack(">I", entry[6:10])[0] / 1000.0,
                "locked": bool(entry[19]),
                "name": entry[20:].split(b"\x00", 1)[0].decode("utf-8", "replace"),
            })
        elif name == "BPMLOCK" and entry:
            out["bpm_lock"] = bool(entry[0])
    out["cues"].sort(key=lambda cue: cue["index"])
    return out


def parse_beatgrid(body: bytes) -> dict[str, Any] | None:
    """Decode a "Serato BeatGrid" body into its first beat and tempo."""
    if len(body) < 6 or body[:2] != b"\x01\x00":
        return None
    (count,) = struct.unpack(">I", body[2:6])
    if count < 1 or len(body) < 6 + count * 8:
        return None
    markers = []
    for index in range(count):
        chunk = body[6 + index * 8:14 + index * 8]
        position = struct.unpack(">f", chunk[:4])[0]
        if index == count - 1:
            markers.append({"position": position, "bpm": struct.unpack(">f", chunk[4:])[0]})
        else:
            markers.append({"position": position, "beats": struct.unpack(">I", chunk[4:])[0]})
    terminal = markers[-1]
    bpm = terminal["bpm"]
    if count > 1:
        # A grid with several markers: the tempo of the first section.
        first, second = markers[0], markers[1]
        span = second["position"] - first["position"]
        if first.get("beats") and span > 0:
            bpm = 60.0 * first["beats"] / span
    if not (20.0 <= bpm <= 400.0) or not (markers[0]["position"] == markers[0]["position"]):
        return None
    return {"first_beat": max(0.0, markers[0]["position"]), "bpm": round(bpm, 3), "markers": len(markers)}


def _tag_bodies(tags: Any) -> tuple[bytes | None, bytes | None]:
    markers = grid = None
    if tags is None:
        return None, None
    getall = getattr(tags, "getall", None)
    if callable(getall):  # ID3 (MP3, AIFF, WAV with ID3)
        for frame in getall("GEOB"):
            if frame.desc == "Serato Markers2":
                markers = bytes(frame.data)
            elif frame.desc == "Serato BeatGrid":
                grid = bytes(frame.data)
        return markers, grid
    try:
        items = list(tags.items())
    except (AttributeError, TypeError):
        return None, None
    for key, value in items:
        name = str(key).lower()
        first = value[0] if isinstance(value, list) and value else value
        raw = bytes(first) if isinstance(first, (bytes, bytearray)) else str(first).encode("latin-1", "ignore")
        if name in {"serato_markers_v2", "----:com.serato.dj:markersv2"}:
            markers = _unwrap(raw, b"Serato Markers2")
        elif name in {"serato_beatgrid", "----:com.serato.dj:beatgrid"}:
            grid = _unwrap(raw, b"Serato BeatGrid")
    return markers, grid


def read_serato_markers(path: str | Path) -> dict[str, Any]:
    """Serato cues, loops and beat grid stored in a file's tags."""
    target = Path(path)
    result: dict[str, Any] = {"path": str(target), "ok": True, "source": None, "cues": [], "loops": [], "grid": None, "bpm_lock": False}
    if MutagenFile is None:
        return {**result, "ok": False, "error": "mutagen not installed"}
    error = ""
    try:
        audio = MutagenFile(str(target))
    except Exception as exc:  # noqa: BLE001 - unreadable or unsupported file
        audio, error = None, str(exc)
    tags = getattr(audio, "tags", None) if audio is not None else None
    if tags is None:
        # Mutagen cannot open some files with no audio frames it knows; their ID3 tag still reads.
        try:
            from mutagen.id3 import ID3  # type: ignore[import-untyped]

            tags = ID3(str(target))
        except Exception:  # noqa: BLE001 - no ID3 tag either
            tags = None
    if tags is None and error:
        return {**result, "ok": False, "error": error}
    markers, grid = _tag_bodies(tags)
    if markers:
        result.update(parse_markers2(markers))
        result["source"] = "serato"
    if grid:
        parsed = parse_beatgrid(grid)
        if parsed:
            result["grid"] = parsed
            result["source"] = "serato"
    return result


# ---------------------------------------------------------------- path mapping


def foreign_parts(raw: str) -> list[str]:
    """Path components of a location from another DJ app (file URL, Windows, macOS or Traktor's "/:" form)."""
    text = raw.strip()
    if text.lower().startswith("file:"):
        parsed = urlparse(text)
        text = unquote(parsed.path)
        if re.match(r"^/[A-Za-z]:/", text):
            text = text[1:]
    text = text.replace("/:", "/")
    if re.match(r"^[A-Za-z]:[\\/]", text) or "\\" in text:
        parts = list(PureWindowsPath(text).parts)
    else:
        parts = list(PurePosixPath(text).parts)
    return [part for part in parts
            if part not in {"/", "\\", ".", ".."} and not re.match(r"^[A-Za-z]:\\?$", part) and "\x00" not in part]


def _walk_names(roots: Iterable[Path], limit: int) -> dict[str, list[Path]]:
    index: dict[str, list[Path]] = {}
    seen = 0
    for root in roots:
        stack = [root]
        while stack and seen < limit:
            folder = stack.pop()
            try:
                with os.scandir(folder) as entries:
                    for entry in entries:
                        if entry.is_symlink():
                            continue
                        if entry.is_dir():
                            stack.append(Path(entry.path))
                        elif Path(entry.name).suffix.lower() in AUDIO_SUFFIXES:
                            index.setdefault(entry.name.casefold(), []).append(Path(entry.path))
                            seen += 1
            except OSError:
                continue
    return index


def resolve_foreign_paths(paths: list[str], roots: list[Path], *, index_limit: int = 250_000) -> dict[str, Any]:
    """
    Finds each foreign path in the library: first by joining its trailing
    folders onto every library root (longest match first), then by file name,
    preferring the candidate whose folders match most of the foreign path.
    """
    resolved: dict[str, str | None] = {}
    how: dict[str, str] = {}
    pending: list[tuple[str, list[str]]] = []
    for raw in paths:
        parts = foreign_parts(raw)
        found = None
        for keep in range(len(parts), 1, -1):
            tail = parts[-keep:]
            for root in roots:
                candidate = root.joinpath(*tail)
                if candidate.is_file():
                    found = candidate
                    break
            if found:
                break
        if found:
            resolved[raw] = str(found)
            how[raw] = "folders"
        elif parts:
            pending.append((raw, parts))
        else:
            resolved[raw] = None
    if pending:
        index = _walk_names(roots, index_limit)
        for raw, parts in pending:
            options = index.get(parts[-1].casefold(), [])
            if not options:
                resolved[raw] = None
                continue
            folders = [part.casefold() for part in parts[:-1]]

            def overlap(candidate: Path) -> int:
                names = [part.casefold() for part in candidate.parts[:-1]]
                score = 0
                for a, b in zip(reversed(folders), reversed(names)):
                    if a != b:
                        break
                    score += 1
                return score

            best = max(options, key=overlap)
            resolved[raw] = str(best)
            how[raw] = "name" if len(options) == 1 else "name-closest"
    return {"resolved": resolved, "how": how, "found": sum(1 for value in resolved.values() if value), "total": len(paths)}
