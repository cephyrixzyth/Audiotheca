"""CUE sheets: read them (separate .cue files or embedded in a FLAC), list the tracks, and split an album image.

Splitting is sample-exact (CUE times are in 1/75 s CD frames) and writes FLAC
or WAV tracks tagged from the sheet. Gaps (INDEX 00 to INDEX 01) can be added
to the end of the previous track, which is what a CD player does, or left out.
The image and sheet are never changed; a split can be undone, which removes
the files it wrote.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from audiotheca import tag_io
from audiotheca.audio_decode import open_audio

BATCH_FOLDER = "cue_split_batches"
_CMD = re.compile(r'^\s*(\w+)\s+(.*)$')


class CueError(Exception):
    pass


@dataclass
class CueTrack:
    number: int
    file: str
    title: str = ""
    performer: str = ""
    songwriter: str = ""
    isrc: str = ""
    index0: float | None = None
    index1: float = 0.0
    rem: dict[str, str] = field(default_factory=dict)
    data: bool = False


def _unquote(text: str) -> str:
    text = text.strip()
    if len(text) >= 2 and text[0] == text[-1] == '"':
        return text[1:-1]
    return text


def _time(raw: str) -> float:
    match = re.fullmatch(r"(\d+):(\d{1,2}):(\d{1,2})", raw.strip())
    if not match:
        raise CueError(f"Bad CUE time {raw!r}")
    minutes, seconds, frames = (int(g) for g in match.groups())
    return minutes * 60 + seconds + frames / 75


def _decode(raw: bytes) -> str:
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8")
    for encoding in ("utf-8", "cp1252", "shift_jis", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1", errors="replace")


def parse(text: str) -> dict[str, Any]:
    album: dict[str, Any] = {"title": "", "performer": "", "songwriter": "", "catalog": "", "rem": {}, "files": []}
    tracks: list[CueTrack] = []
    current_file = ""
    for line in text.splitlines():
        match = _CMD.match(line)
        if not match:
            continue
        cmd, rest = match.group(1).upper(), match.group(2)
        target = tracks[-1] if tracks else None
        if cmd == "FILE":
            name = re.match(r'\s*("([^"]*)"|(\S+))', rest)
            current_file = (name.group(2) if name and name.group(2) is not None else name.group(3)) if name else ""
            album["files"].append(current_file)
        elif cmd == "TRACK":
            parts = rest.split()
            tracks.append(CueTrack(number=int(parts[0]), file=current_file,
                                   data=len(parts) > 1 and parts[1].upper() != "AUDIO"))
        elif cmd == "INDEX" and target is not None:
            number, stamp = rest.split()[:2]
            if int(number) == 0:
                target.index0 = _time(stamp)
            elif int(number) == 1:
                target.index1 = _time(stamp)
        elif cmd in {"TITLE", "PERFORMER", "SONGWRITER"}:
            value = _unquote(rest)
            if target is not None:
                setattr(target, cmd.lower(), value)
            else:
                album[cmd.lower()] = value
        elif cmd == "ISRC" and target is not None:
            target.isrc = _unquote(rest)
        elif cmd == "CATALOG":
            album["catalog"] = _unquote(rest)
        elif cmd == "REM":
            key, _, value = rest.partition(" ")
            (target.rem if target is not None else album["rem"])[key.upper()] = _unquote(value)
    if not tracks:
        raise CueError("The sheet has no tracks")
    return {"album": album, "tracks": tracks}


def read_sheet(path: Path) -> tuple[dict[str, Any], Path]:
    """Parse a .cue file, or the sheet embedded in a FLAC/WavPack image. Returns the sheet and the image file."""
    if path.suffix.lower() == ".cue":
        sheet = parse(_decode(path.read_bytes()))
        files = sheet["album"]["files"]
        if len(set(files)) > 1:
            raise CueError("This sheet points at several files; it describes tracks that are already split")
        image = _find_image(path, files[0] if files else "")
        return sheet, image
    text = _embedded(path)
    if not text:
        raise CueError("This file has no CUE sheet inside it")
    return parse(text), path


def _embedded(path: Path) -> str | None:
    try:
        tags = tag_io._open(path)  # noqa: SLF001 - shared mutagen opener
    except Exception:  # noqa: BLE001
        return None
    for key in ("CUESHEET", "cuesheet"):
        value = (tags.tags or {}).get(key) if getattr(tags, "tags", None) is not None else None
        if value:
            return str(value[0] if isinstance(value, list) else value)
    cuesheet = getattr(tags, "cuesheet", None)
    if cuesheet is not None and getattr(cuesheet, "tracks", None):
        rate = tags.info.sample_rate
        lines = ['FILE "image" WAVE']
        for track in cuesheet.tracks:
            if track.track_number in (170, 255):
                continue
            lines.append(f"  TRACK {track.track_number:02d} AUDIO")
            if track.isrc:
                lines.append(f"    ISRC {track.isrc}")
            for index in track.indexes:
                total = (track.start_offset + index.index_offset) / rate
                frames = int(round(total * 75))
                lines.append(f"    INDEX {index.index_number:02d} {frames // 4500:02d}:{frames // 75 % 60:02d}:{frames % 75:02d}")
        return "\n".join(lines)
    return None


def _find_image(cue: Path, named: str) -> Path:
    folder = cue.parent
    if named:
        candidate = folder / Path(named.replace("\\", "/")).name
        if candidate.is_file():
            return candidate
        # Sheets often name a .wav that was later compressed to FLAC/APE/WavPack.
        for ext in (".flac", ".wav", ".ape", ".wv", ".tta", ".m4a", ".aiff"):
            alt = candidate.with_suffix(ext)
            if alt.is_file():
                return alt
    for ext in (".flac", ".wav", ".ape", ".wv"):
        alt = cue.with_suffix(ext)
        if alt.is_file():
            return alt
    raise CueError(f"Could not find the audio file the sheet names ({named or 'none'})")


def _tracks(sheet: dict[str, Any], duration: float, gaps: str) -> list[dict[str, Any]]:
    """Track spans. ``append`` puts each gap at the end of the track before it, ``prepend`` at the start of its
    own track, ``drop`` leaves gaps out. Audio before track 1 (a hidden track) becomes track 0."""
    audio = [t for t in sheet["tracks"] if not t.data]
    album = sheet["album"]

    def begin(track: CueTrack) -> float:
        return track.index0 if gaps == "prepend" and track.index0 is not None else track.index1

    def finish(nxt: CueTrack | None) -> float:
        if nxt is None:
            return duration
        if gaps == "append":
            return nxt.index1
        return nxt.index0 if nxt.index0 is not None else nxt.index1

    out = []
    if audio and gaps != "prepend" and audio[0].index1 >= 2.0:
        out.append({"number": 0, "title": "Hidden track", "performer": album["performer"], "songwriter": "",
                    "isrc": "", "start": 0.0, "end": round(audio[0].index1, 4), "length": round(audio[0].index1, 3),
                    "gap": 0.0, "hidden": True})
    for i, track in enumerate(audio):
        start, end = begin(track), finish(audio[i + 1] if i + 1 < len(audio) else None)
        out.append({
            "number": track.number, "title": track.title or f"Track {track.number:02d}",
            "performer": track.performer or album["performer"], "songwriter": track.songwriter,
            "isrc": track.isrc, "start": round(start, 4), "end": round(end, 4), "length": round(end - start, 3),
            "gap": round(track.index1 - track.index0, 3) if track.index0 is not None else 0.0,
        })
    for t in out:
        # CUE times are whole CD frames (1/75 s); keep them exact for sample-accurate cuts.
        t["start_cd_frame"] = int(round(t["start"] * 75))
        t["end_cd_frame"] = int(round(t["end"] * 75)) if t["end"] < duration else None
    return [t for t in out if t["length"] > 0]


def inspect(path: Path, *, gaps: str = "append") -> dict[str, Any]:
    sheet, image = read_sheet(path)
    decoded = open_audio(image)
    duration = decoded.seconds or 0.0
    album = sheet["album"]
    return {
        "sheet": str(path), "image": str(image), "duration_s": round(duration, 3), "sample_rate": decoded.sample_rate,
        "channels": decoded.channels, "album": {"title": album["title"], "performer": album["performer"],
                                                "date": album["rem"].get("DATE", ""), "genre": album["rem"].get("GENRE", ""),
                                                "catalog": album["catalog"], "disc": album["rem"].get("DISCNUMBER", "")},
        "tracks": _tracks(sheet, duration, gaps),
    }


def find_sheets(folder: Path, *, recursive: bool = True) -> list[dict[str, Any]]:
    """Album images in a folder: .cue files, and FLACs with a sheet inside."""
    found = []
    pattern = folder.rglob("*") if recursive else folder.iterdir()
    for item in sorted(pattern):
        if not item.is_file() or item.name.startswith("._"):
            continue
        if item.suffix.lower() == ".cue" or (item.suffix.lower() in {".flac", ".wv"} and _embedded(item)):
            try:
                sheet, image = read_sheet(item)
                found.append({"sheet": str(item), "image": str(image), "tracks": len(sheet["tracks"]),
                              "title": sheet["album"]["title"], "embedded": item.suffix.lower() != ".cue"})
            except CueError as exc:
                found.append({"sheet": str(item), "error": str(exc)})
        if len(found) >= 500:
            break
    return found


def _safe(text: str) -> str:
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", text).strip().rstrip(". ")
    return text[:150] or "Track"


def split(path: Path, *, out_dir: Path | None = None, fmt: str = "flac", gaps: str = "append",
          name_template: str = "{number} {title}") -> dict[str, Any]:
    import soundfile as sf  # type: ignore[import-untyped]

    if fmt not in {"flac", "wav"}:
        raise CueError("Split to flac or wav")
    if gaps not in {"append", "prepend", "drop"}:
        raise CueError("gaps must be append, prepend or drop")
    info = inspect(path, gaps=gaps)
    image = Path(info["image"])
    target_dir = out_dir or image.parent
    target_dir.mkdir(parents=True, exist_ok=True)
    tracks = info["tracks"]
    names = []
    for t in tracks:
        name = name_template.replace("{number}", f"{t['number']:02d}").replace("{title}", t["title"]) \
            .replace("{performer}", t["performer"])
        names.append(target_dir / f"{_safe(name)}.{fmt}")
    clash = [str(n) for n in names if n.exists()]
    if clash:
        raise CueError(f"{len(clash)} track file(s) exist already, for example {Path(clash[0]).name}")
    decoded = open_audio(image)
    rate = decoded.sample_rate
    bits = decoded.bits_per_sample or 16
    subtype = {8: "PCM_U8" if fmt == "wav" else "PCM_S8", 16: "PCM_16", 24: "PCM_24", 32: "PCM_32" if fmt == "wav"
               else "PCM_24"}.get(bits, "PCM_16")
    end_of_file = 1 << 62
    bounds = [(t["start_cd_frame"] * rate // 75,
               t["end_cd_frame"] * rate // 75 if t["end_cd_frame"] is not None else end_of_file) for t in tracks]
    written: list[str] = []
    writers: list[Any] = []
    try:
        position = 0
        current = 0
        writer = None
        for block in decoded.blocks:
            data = block.astype(np.float64) / 2 ** 31 if decoded.integer else block.astype(np.float64)
            if data.ndim == 1:
                data = data[:, None]
            offset = 0
            while offset < len(data) and current < len(bounds):
                start, end = bounds[current]
                absolute = position + offset
                if absolute < start:
                    offset = min(len(data), start - position)
                    continue
                if writer is None:
                    writer = sf.SoundFile(names[current], "w", samplerate=rate, channels=data.shape[1], format=fmt.upper(),
                                          subtype=subtype)
                    writers.append(writer)
                    written.append(str(names[current]))
                take = min(len(data) - offset, end - absolute) if current + 1 < len(bounds) else len(data) - offset
                writer.write(data[offset:offset + take])
                offset += take
                if current + 1 < len(bounds) and position + offset >= end:
                    writer.close()
                    writer = None
                    current += 1
            position += len(data)
        if writer is not None:
            writer.close()
    except Exception:
        for w in writers:
            if not w.closed:
                w.close()
        for item in written:
            Path(item).unlink(missing_ok=True)
        raise
    album = info["album"]
    for track, name in zip(tracks, names):
        if not name.exists():
            continue
        values = {"title": [track["title"]], "artist": [track["performer"]], "album": [album["title"]],
                  "albumartist": [album["performer"]], "tracknumber": [f"{track['number']}/{len(tracks)}"],
                  "date": [album["date"]], "genre": [album["genre"]], "isrc": [track["isrc"]],
                  "composer": [track["songwriter"]], "barcode": [album["catalog"]]}
        if track.get("hidden"):
            values["comment"] = ["Audio before track 1 on the disc"]
        if album["disc"]:
            values["discnumber"] = [album["disc"]]
        tag_io.write(name, {k: v for k, v in values.items() if v and v[0]})
    batch = tag_io.record_batch(BATCH_FOLDER, "cue_split", [{"path": w} for w in written],
                                {"label": f"{album['performer']} - {album['title']}".strip(" -"), "image": str(image)})
    return {"batch": batch, "written": written, "tracks": len(written), "out_dir": str(target_dir)}


def undo(batch: str) -> dict[str, Any]:
    path, data = tag_io.load_batch(BATCH_FOLDER, batch)
    removed = 0
    for row in data.get("files") or []:
        target = Path(row["path"])
        if target.is_file():
            target.unlink()
            removed += 1
    tag_io.mark_undone(path, data)
    return {"removed": removed}
