"""Read and write common tags in one vocabulary across FLAC, Ogg, Opus, MP3, M4A, WAV and AIFF.

Keys follow the familiar "easy" names: ``title``, ``artist``, ``album``,
``albumartist``, ``tracknumber`` (``3/12``), ``discnumber``, ``date``,
``genre``, ``composer``, ``label``, ``catalognumber``, ``barcode``,
``isrc``, ``bpm``, ``initialkey``, ``comment`` and the MusicBrainz ids.
Values are lists of strings; an empty list or ``None`` removes the key.

``snapshot`` and ``restore`` let callers undo a batch: they read and put back
exactly the keys a batch touched, including cover art.
"""

from __future__ import annotations

import base64
import json
import time
import uuid
from pathlib import Path
from typing import Any

KEYS = ("title", "artist", "album", "albumartist", "tracknumber", "discnumber", "date", "originaldate", "genre",
        "composer", "label", "catalognumber", "barcode", "isrc", "bpm", "initialkey", "comment", "media",
        "musicbrainz_trackid", "musicbrainz_albumid", "musicbrainz_artistid", "musicbrainz_albumartistid",
        "musicbrainz_releasegroupid", "discogs_release_id")
WRITABLE_EXTS = frozenset({".flac", ".ogg", ".oga", ".opus", ".mp3", ".m4a", ".mp4", ".wav", ".wave", ".aif", ".aiff"})

_VORBIS = {"label": "LABEL", "catalognumber": "CATALOGNUMBER", "initialkey": "INITIALKEY", "comment": "COMMENT",
           "discogs_release_id": "DISCOGS_RELEASE_ID", "musicbrainz_trackid": "MUSICBRAINZ_TRACKID",
           "musicbrainz_albumid": "MUSICBRAINZ_ALBUMID", "musicbrainz_artistid": "MUSICBRAINZ_ARTISTID",
           "musicbrainz_albumartistid": "MUSICBRAINZ_ALBUMARTISTID",
           "musicbrainz_releasegroupid": "MUSICBRAINZ_RELEASEGROUPID"}
_ID3 = {"title": "TIT2", "artist": "TPE1", "album": "TALB", "albumartist": "TPE2", "tracknumber": "TRCK",
        "discnumber": "TPOS", "date": "TDRC", "originaldate": "TDOR", "genre": "TCON", "composer": "TCOM",
        "label": "TPUB", "isrc": "TSRC", "bpm": "TBPM", "initialkey": "TKEY", "media": "TMED"}
_ID3_TXXX = {"catalognumber": "CATALOGNUMBER", "barcode": "BARCODE", "discogs_release_id": "DISCOGS_RELEASE_ID",
             "musicbrainz_albumid": "MusicBrainz Album Id", "musicbrainz_artistid": "MusicBrainz Artist Id",
             "musicbrainz_albumartistid": "MusicBrainz Album Artist Id",
             "musicbrainz_releasegroupid": "MusicBrainz Release Group Id"}
_MP4 = {"title": "\xa9nam", "artist": "\xa9ART", "album": "\xa9alb", "albumartist": "aART", "date": "\xa9day",
        "genre": "\xa9gen", "composer": "\xa9wrt", "comment": "\xa9cmt"}
_MP4_FREEFORM = "----:com.apple.iTunes:"
_MP4_FF_NAMES = {"label": "LABEL", "catalognumber": "CATALOGNUMBER", "barcode": "BARCODE", "isrc": "ISRC",
                 "initialkey": "initialkey", "media": "MEDIA", "originaldate": "ORIGINALDATE",
                 "musicbrainz_trackid": "MusicBrainz Track Id", "musicbrainz_albumid": "MusicBrainz Album Id",
                 "musicbrainz_artistid": "MusicBrainz Artist Id",
                 "musicbrainz_albumartistid": "MusicBrainz Album Artist Id",
                 "musicbrainz_releasegroupid": "MusicBrainz Release Group Id", "discogs_release_id": "DISCOGS_RELEASE_ID"}


class TagError(Exception):
    pass


def _kind(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in {".flac", ".ogg", ".oga", ".opus"}:
        return "vorbis"
    if ext in {".mp3", ".wav", ".wave", ".aif", ".aiff"}:
        return "id3"
    if ext in {".m4a", ".mp4"}:
        return "mp4"
    raise TagError(f"Tags cannot be written to {ext or 'this'} files here")


def _open(path: Path) -> Any:
    try:
        import mutagen  # type: ignore[import-untyped]
    except ImportError as exc:
        raise TagError("Tag editing needs the mutagen package") from exc
    _kind(path)
    audio = mutagen.File(str(path))
    if audio is None:
        raise TagError("The tag reader does not recognise this file")
    if audio.tags is None:
        audio.add_tags()
    return audio


def _vorbis_name(key: str) -> str:
    return _VORBIS.get(key, key.upper())


def read(path: str | Path) -> dict[str, list[str]]:
    target = Path(path)
    audio = _open(target)
    tags = audio.tags
    kind = _kind(target)
    out: dict[str, list[str]] = {}
    for key in KEYS:
        values: list[str] = []
        if kind == "vorbis":
            values = [str(v) for v in (tags.get(_vorbis_name(key)) or tags.get(_vorbis_name(key).lower()) or [])]
        elif kind == "id3":
            if key in _ID3:
                frame = tags.get(_ID3[key])
                values = [str(v) for v in frame.text] if frame else []
            elif key == "musicbrainz_trackid":
                frame = tags.get("UFID:http://musicbrainz.org")
                values = [frame.data.decode("ascii", "replace")] if frame else []
            elif key == "comment":
                frames = tags.getall("COMM")
                values = [str(frames[0].text[0])] if frames and frames[0].text else []
            elif key in _ID3_TXXX:
                frame = tags.get("TXXX:" + _ID3_TXXX[key])
                values = [str(v) for v in frame.text] if frame else []
        else:
            if key in _MP4:
                values = [str(v) for v in tags.get(_MP4[key], [])]
            elif key == "tracknumber" and tags.get("trkn"):
                number, total = tags["trkn"][0]
                values = [f"{number}/{total}" if total else str(number)]
            elif key == "discnumber" and tags.get("disk"):
                number, total = tags["disk"][0]
                values = [f"{number}/{total}" if total else str(number)]
            elif key == "bpm" and tags.get("tmpo"):
                values = [str(tags["tmpo"][0])]
            elif key in _MP4_FF_NAMES:
                values = [bytes(v).decode("utf-8", "replace") for v in tags.get(_MP4_FREEFORM + _MP4_FF_NAMES[key], [])]
        values = [v for v in values if v != ""]
        if values:
            out[key] = values
    return out


def _pair(value: str) -> tuple[int, int]:
    number, _, total = str(value).partition("/")
    try:
        return int(number or 0), int(total or 0)
    except ValueError:
        return 0, 0


def write(path: str | Path, values: dict[str, list[str] | None]) -> None:
    target = Path(path)
    audio = _open(target)
    tags = audio.tags
    kind = _kind(target)
    for key, raw in values.items():
        if key not in KEYS:
            raise TagError(f"Unknown tag {key}")
        vals = [str(v) for v in (raw or []) if str(v) != ""]
        if kind == "vorbis":
            name = _vorbis_name(key)
            for variant in (name, name.lower()):
                if variant in tags:
                    del tags[variant]
            if vals:
                tags[name] = vals
        elif kind == "id3":
            from mutagen import id3  # type: ignore[import-untyped]

            if key in _ID3:
                tags.delall(_ID3[key])
                if vals:
                    tags.add(getattr(id3, _ID3[key])(encoding=3, text=vals))
            elif key == "musicbrainz_trackid":
                tags.delall("UFID:http://musicbrainz.org")
                if vals:
                    tags.add(id3.UFID(owner="http://musicbrainz.org", data=vals[0].encode("ascii", "replace")))
            elif key == "comment":
                tags.delall("COMM")
                if vals:
                    tags.add(id3.COMM(encoding=3, lang="eng", desc="", text=vals))
            else:
                desc = _ID3_TXXX[key]
                tags.delall("TXXX:" + desc)
                if vals:
                    tags.add(id3.TXXX(encoding=3, desc=desc, text=vals))
        else:
            from mutagen.mp4 import MP4FreeForm  # type: ignore[import-untyped]

            if key in _MP4:
                name = _MP4[key]
                tags.pop(name, None)
                if vals:
                    tags[name] = vals
            elif key in {"tracknumber", "discnumber"}:
                name = "trkn" if key == "tracknumber" else "disk"
                tags.pop(name, None)
                if vals:
                    tags[name] = [_pair(vals[0])]
            elif key == "bpm":
                tags.pop("tmpo", None)
                if vals:
                    try:
                        tags["tmpo"] = [int(round(float(vals[0])))]
                    except ValueError:
                        pass
            else:
                name = _MP4_FREEFORM + _MP4_FF_NAMES[key]
                tags.pop(name, None)
                if vals:
                    tags[name] = [MP4FreeForm(v.encode("utf-8")) for v in vals]
    audio.save()


# --------------------------------------------------------------------------- cover art


def _mime(data: bytes) -> str:
    return "image/png" if data[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"


def read_cover(path: str | Path) -> bytes | None:
    target = Path(path)
    audio = _open(target)
    kind = _kind(target)
    tags = audio.tags
    try:
        if target.suffix.lower() == ".flac" and getattr(audio, "pictures", None):
            return bytes(audio.pictures[0].data)
        if kind == "vorbis":
            raw = (tags.get("METADATA_BLOCK_PICTURE") or tags.get("metadata_block_picture") or [None])[0]
            if raw:
                from mutagen.flac import Picture  # type: ignore[import-untyped]

                return bytes(Picture(base64.b64decode(raw)).data)
        if kind == "id3":
            frames = tags.getall("APIC")
            return bytes(frames[0].data) if frames else None
        if kind == "mp4" and tags.get("covr"):
            return bytes(tags["covr"][0])
    except Exception:  # noqa: BLE001 - odd picture blocks
        return None
    return None


def write_cover(path: str | Path, data: bytes | None) -> None:
    """Embed ``data`` as the front cover (replacing any), or remove covers when ``None``."""
    target = Path(path)
    audio = _open(target)
    kind = _kind(target)
    tags = audio.tags
    mime = _mime(data) if data else ""
    if target.suffix.lower() == ".flac":
        from mutagen.flac import Picture  # type: ignore[import-untyped]

        audio.clear_pictures()
        if data:
            pic = Picture()
            pic.type, pic.mime, pic.desc, pic.data = 3, mime, "Front cover", data
            audio.add_picture(pic)
    elif kind == "vorbis":
        from mutagen.flac import Picture  # type: ignore[import-untyped]

        for name in ("METADATA_BLOCK_PICTURE", "metadata_block_picture"):
            if name in tags:
                del tags[name]
        if data:
            pic = Picture()
            pic.type, pic.mime, pic.desc, pic.data = 3, mime, "Front cover", data
            tags["METADATA_BLOCK_PICTURE"] = [base64.b64encode(pic.write()).decode("ascii")]
    elif kind == "id3":
        from mutagen.id3 import APIC  # type: ignore[import-untyped]

        tags.delall("APIC")
        if data:
            tags.add(APIC(encoding=3, mime=mime, type=3, desc="Front cover", data=data))
    else:
        from mutagen.mp4 import MP4Cover  # type: ignore[import-untyped]

        tags.pop("covr", None)
        if data:
            fmt = MP4Cover.FORMAT_PNG if mime == "image/png" else MP4Cover.FORMAT_JPEG
            tags["covr"] = [MP4Cover(data, imageformat=fmt)]
    audio.save()


# --------------------------------------------------------------------------- undoable batches


def batches_dir(name: str) -> Path:
    from api.paths import report_dir

    return report_dir() / name


def record_batch(folder_name: str, kind: str, rows: list[dict[str, Any]], extra: dict[str, Any] | None = None) -> str:
    batch = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
    folder = batches_dir(folder_name)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{batch}.json").write_text(json.dumps({"batch": batch, "kind": kind, "created": time.time(),
                                                      "files": rows, **(extra or {})}, indent=1), encoding="utf-8")
    return batch


def list_batches(folder_name: str) -> list[dict[str, Any]]:
    folder = batches_dir(folder_name)
    if not folder.is_dir():
        return []
    out = []
    for item in sorted(folder.glob("*.json"), reverse=True)[:50]:
        try:
            data = json.loads(item.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        out.append({"batch": data.get("batch"), "kind": data.get("kind"), "created": data.get("created"),
                    "files": len(data.get("files") or []), "undone": bool(data.get("undone")),
                    "label": data.get("label")})
    return out


def load_batch(folder_name: str, batch: str) -> tuple[Path, dict[str, Any]]:
    if not batch or any(c not in "0123456789abcdef-" for c in batch):
        raise TagError("Unknown batch")
    path = batches_dir(folder_name) / f"{batch}.json"
    if not path.is_file():
        raise TagError("Unknown batch")
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("undone"):
        raise TagError("This batch was already undone")
    return path, data


def mark_undone(path: Path, data: dict[str, Any]) -> None:
    data["undone"] = time.time()
    path.write_text(json.dumps(data, indent=1), encoding="utf-8")


def cover_digest(data: bytes | None) -> str | None:
    if not data:
        return None
    import hashlib

    return hashlib.sha256(data).hexdigest()[:16]
