"""Listening library: an index of the music in the library folders.

The rest of Audiotheca looks at files and products. Listening needs songs,
albums and artists, so this module walks the music folders, reads tags with
mutagen and keeps a small SQLite index:

* ``tracks``, ``albums``, ``artists`` and ``dirs`` (for folder browsing),
* per-person data keyed by the account's storage key: stars, ratings, play
  counts, playlists, the saved play queue and resume bookmarks.

Files without tags still show up: the album falls back to the folder name and
the artist to the folder above it. Short files (one-shots, loops) are left out
by default so a sample library does not flood the album list; the cut-off is a
setting.

The index lives in ``<reports>/listen/music.sqlite3`` (or
``AUDIOTHECA_LISTEN_DIR``). Nothing here changes a library file.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Iterator

from api.paths import report_dir

# Everything a listening app may want to play. Formats a browser can't play
# are sent through ffmpeg when a player asks for them.
LISTEN_MIME_BY_SUFFIX: dict[str, str] = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".oga": "audio/ogg",
    ".opus": "audio/ogg",
    ".m4a": "audio/mp4",
    ".m4b": "audio/mp4",
    ".mp4": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".wave": "audio/wav",
    ".aif": "audio/aiff",
    ".aiff": "audio/aiff",
    ".wv": "audio/x-wavpack",
    ".ape": "audio/x-ape",
    ".wma": "audio/x-ms-wma",
    ".mka": "audio/x-matroska",
    ".dsf": "audio/x-dsf",
    ".dff": "audio/x-dff",
}
LISTEN_EXTS = frozenset(LISTEN_MIME_BY_SUFFIX)
# Playable by every current browser without transcoding.
BROWSER_NATIVE = frozenset({".mp3", ".flac", ".ogg", ".oga", ".opus", ".m4a", ".m4b", ".mp4", ".aac", ".wav", ".wave"})
AUDIOBOOK_EXTS = frozenset({".m4b"})

COVER_NAMES = ("cover", "folder", "front", "album", "albumart", "albumartsmall", "artwork")
COVER_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
ARTIST_IMAGE_NAMES = ("artist", "band", "photo")

UNKNOWN_ARTIST = "Unknown artist"
UNKNOWN_ALBUM = "Unknown album"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    dir_id TEXT NOT NULL,
    folder_id INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL,
    sort_title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL,
    artist_id TEXT NOT NULL,
    album_artist TEXT NOT NULL,
    album TEXT NOT NULL,
    album_id TEXT NOT NULL,
    track_no INTEGER,
    disc_no INTEGER,
    year INTEGER,
    genre TEXT NOT NULL DEFAULT '',
    duration REAL NOT NULL DEFAULT 0,
    bitrate INTEGER NOT NULL DEFAULT 0,
    sample_rate INTEGER NOT NULL DEFAULT 0,
    channels INTEGER NOT NULL DEFAULT 0,
    bit_depth INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    suffix TEXT NOT NULL,
    mtime REAL NOT NULL,
    cover TEXT NOT NULL DEFAULT '',
    bpm REAL,
    comment TEXT NOT NULL DEFAULT '',
    mbid TEXT NOT NULL DEFAULT '',
    rg_track_gain REAL,
    rg_track_peak REAL,
    rg_album_gain REAL,
    rg_album_peak REAL,
    lyrics TEXT NOT NULL DEFAULT '',
    lyrics_source TEXT NOT NULL DEFAULT '',
    chapters TEXT NOT NULL DEFAULT '',
    audiobook INTEGER NOT NULL DEFAULT 0,
    added_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album_id);
CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist_id);
CREATE INDEX IF NOT EXISTS tracks_dir ON tracks(dir_id);
CREATE INDEX IF NOT EXISTS tracks_genre ON tracks(genre);
CREATE TABLE IF NOT EXISTS albums (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    artist TEXT NOT NULL,
    artist_id TEXT NOT NULL,
    year INTEGER,
    genre TEXT NOT NULL DEFAULT '',
    song_count INTEGER NOT NULL DEFAULT 0,
    duration REAL NOT NULL DEFAULT 0,
    cover TEXT NOT NULL DEFAULT '',
    dir_id TEXT NOT NULL DEFAULT '',
    folder_id INTEGER NOT NULL DEFAULT 0,
    audiobook INTEGER NOT NULL DEFAULT 0,
    added_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS albums_artist ON albums(artist_id);
CREATE TABLE IF NOT EXISTS artists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_name TEXT NOT NULL,
    album_count INTEGER NOT NULL DEFAULT 0,
    song_count INTEGER NOT NULL DEFAULT 0,
    cover TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS dirs (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    parent_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    folder_id INTEGER NOT NULL DEFAULT 0,
    cover TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS dirs_parent ON dirs(parent_id);
CREATE TABLE IF NOT EXISTS user_items (
    storage_key TEXT NOT NULL,
    item_id TEXT NOT NULL,
    starred_at REAL,
    rating INTEGER NOT NULL DEFAULT 0,
    play_count INTEGER NOT NULL DEFAULT 0,
    played_at REAL,
    PRIMARY KEY (storage_key, item_id)
);
CREATE TABLE IF NOT EXISTS playlists (
    id TEXT PRIMARY KEY,
    storage_key TEXT NOT NULL,
    owner_name TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    public INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_entries (
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_id TEXT NOT NULL,
    PRIMARY KEY (playlist_id, position)
);
CREATE TABLE IF NOT EXISTS play_queues (
    storage_key TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at REAL NOT NULL,
    changed_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS bookmarks (
    storage_key TEXT NOT NULL,
    track_id TEXT NOT NULL,
    position_ms INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (storage_key, track_id)
);
CREATE TABLE IF NOT EXISTS now_playing (
    storage_key TEXT NOT NULL,
    username TEXT NOT NULL,
    player TEXT NOT NULL,
    track_id TEXT NOT NULL,
    at REAL NOT NULL,
    PRIMARY KEY (storage_key, player)
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def listen_dir() -> Path:
    raw = os.environ.get("AUDIOTHECA_LISTEN_DIR", "").strip()
    return Path(raw) if raw else report_dir() / "listen"


def db_path() -> Path:
    return listen_dir() / "music.sqlite3"


_write_lock = threading.RLock()
_initialized: set[str] = set()


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        key = str(path)
        if key not in _initialized:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(_SCHEMA)
            _initialized.add(key)
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
        yield conn
        conn.commit()
    finally:
        conn.close()


def short_id(prefix: str, text: str) -> str:
    return prefix + hashlib.sha1(text.encode("utf-8", "surrogatepass")).hexdigest()[:16]


def norm_key(text: str) -> str:
    return " ".join(str(text or "").casefold().split())


def sort_name(name: str) -> str:
    lowered = name.strip()
    for article in ("The ", "A ", "An "):
        if lowered[: len(article)].lower() == article.lower() and len(lowered) > len(article):
            return lowered[len(article):]
    return lowered


# --------------------------------------------------------------------------- settings

_SETTINGS_DEFAULTS: dict[str, Any] = {
    "music_folders": [],  # empty: every library folder
    "min_seconds": 20,
    "include_audiobooks": True,
    "lyrics_online": False,
}


def settings_path() -> Path:
    return listen_dir() / "settings.json"


def load_settings() -> dict[str, Any]:
    data = dict(_SETTINGS_DEFAULTS)
    try:
        saved = json.loads(settings_path().read_text(encoding="utf-8"))
        if isinstance(saved, dict):
            data.update({k: v for k, v in saved.items() if k in _SETTINGS_DEFAULTS or k.startswith("x_")})
    except (OSError, json.JSONDecodeError):
        pass
    return data


def save_settings(values: dict[str, Any]) -> dict[str, Any]:
    data = load_settings()
    if "music_folders" in values:
        folders = values["music_folders"] or []
        if not isinstance(folders, list):
            raise ValueError("music_folders must be a list of folders")
        data["music_folders"] = [str(item).strip() for item in folders if str(item).strip()][:64]
    if "min_seconds" in values:
        try:
            data["min_seconds"] = max(0, min(int(values["min_seconds"]), 3600))
        except (TypeError, ValueError) as exc:
            raise ValueError("min_seconds must be a number of seconds") from exc
    for flag in ("include_audiobooks", "lyrics_online"):
        if flag in values:
            data[flag] = bool(values[flag])
    path = settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    tmp.replace(path)
    return data


def music_folders(library_roots: Iterable[Path]) -> list[Path]:
    """The folders the listening library is built from (always inside a library root)."""
    roots = [Path(root) for root in library_roots]
    chosen = load_settings().get("music_folders") or []
    if not chosen:
        return roots
    picked: list[Path] = []
    for raw in chosen:
        candidate = Path(raw)
        for root in roots:
            try:
                candidate.resolve(strict=False).relative_to(root.resolve(strict=False))
            except ValueError:
                continue
            picked.append(candidate)
            break
    return picked or roots


# --------------------------------------------------------------------------- tag reading


def _first(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return _first(value[0]) if value else ""
    text = getattr(value, "text", None)
    if text is not None and not isinstance(value, (str, bytes)):
        return _first(text)
    if isinstance(value, bytes):
        try:
            return value.decode("utf-8", "replace").strip()
        except Exception:  # noqa: BLE001
            return ""
    return str(value).strip()


def _int_prefix(text: str) -> int | None:
    match = re.match(r"\s*(\d{1,4})", text or "")
    return int(match.group(1)) if match else None


def _year(text: str) -> int | None:
    match = re.search(r"(1[89]\d\d|20\d\d|21\d\d)", text or "")
    return int(match.group(1)) if match else None


def _gain(text: str) -> float | None:
    match = re.search(r"[-+]?\d+(?:\.\d+)?", text or "")
    if not match:
        return None
    try:
        return float(match.group(0))
    except ValueError:
        return None


@dataclass
class TrackTags:
    title: str = ""
    artist: str = ""
    album_artist: str = ""
    album: str = ""
    track_no: int | None = None
    disc_no: int | None = None
    year: int | None = None
    genre: str = ""
    duration: float = 0.0
    bitrate: int = 0
    sample_rate: int = 0
    channels: int = 0
    bit_depth: int = 0
    bpm: float | None = None
    comment: str = ""
    mbid: str = ""
    rg_track_gain: float | None = None
    rg_track_peak: float | None = None
    rg_album_gain: float | None = None
    rg_album_peak: float | None = None
    lyrics: str = ""
    has_embedded_cover: bool = False
    chapters: list[dict[str, Any]] | None = None


def _lower_map(tags: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if tags is None:
        return out
    try:
        items = tags.items()
    except Exception:  # noqa: BLE001
        return out
    for key, value in items:
        out[str(key).lower()] = value
    return out


def read_tags(path: Path) -> TrackTags:
    """Read the tags a listening app needs. Never raises for odd files."""
    result = TrackTags()
    try:
        from mutagen import File as MutagenFile  # type: ignore[import-untyped]
    except ImportError:
        return result
    try:
        audio = MutagenFile(str(path))
    except Exception:  # noqa: BLE001 — tag parsers vary widely
        audio = None
    if audio is None:
        return result
    info = getattr(audio, "info", None)
    if info is not None:
        result.duration = float(getattr(info, "length", 0) or 0)
        result.bitrate = int((getattr(info, "bitrate", 0) or 0) // 1000)
        result.sample_rate = int(getattr(info, "sample_rate", 0) or 0)
        result.channels = int(getattr(info, "channels", 0) or 0)
        result.bit_depth = int(getattr(info, "bits_per_sample", 0) or getattr(info, "bits_per_raw_sample", 0) or 0)
    raw = _lower_map(getattr(audio, "tags", None))

    def pick(*keys: str) -> str:
        for key in keys:
            if key in raw:
                text = _first(raw[key])
                if text:
                    return text
        return ""

    # ID3 frames, Vorbis comments, MP4 atoms and APE keys, in that order.
    result.title = pick("tit2", "title", "\xa9nam")
    result.artist = pick("tpe1", "artist", "\xa9art")
    result.album_artist = pick("tpe2", "albumartist", "album artist", "aart", "album_artist")
    result.album = pick("talb", "album", "\xa9alb")
    result.genre = pick("tcon", "genre", "\xa9gen")
    result.comment = pick("comm::eng", "comment", "\xa9cmt", "description")
    for key in raw:
        if key.startswith("comm") and not result.comment:
            result.comment = _first(raw[key])
    track = pick("trck", "tracknumber", "track")
    disc = pick("tpos", "discnumber", "disc")
    if "trkn" in raw:
        try:
            track = str(raw["trkn"][0][0])
        except Exception:  # noqa: BLE001
            pass
    if "disk" in raw:
        try:
            disc = str(raw["disk"][0][0])
        except Exception:  # noqa: BLE001
            pass
    result.track_no = _int_prefix(track)
    result.disc_no = _int_prefix(disc)
    result.year = _year(pick("tdrc", "tyer", "date", "year", "\xa9day", "originaldate"))
    bpm_text = pick("tbpm", "bpm", "tmpo")
    if "tmpo" in raw:
        try:
            bpm_text = str(raw["tmpo"][0])
        except Exception:  # noqa: BLE001
            pass
    try:
        result.bpm = float(bpm_text) if bpm_text else None
    except ValueError:
        result.bpm = None
    result.mbid = pick("ufid:http://musicbrainz.org", "musicbrainz_trackid", "----:com.apple.itunes:musicbrainz track id")
    for key, value in raw.items():
        name = key
        if key.startswith("txxx:"):
            name = key[5:]
        elif key.startswith("----:com.apple.itunes:"):
            name = key[len("----:com.apple.itunes:"):]
        text = _first(value)
        if name == "replaygain_track_gain":
            result.rg_track_gain = _gain(text)
        elif name == "replaygain_track_peak":
            result.rg_track_peak = _gain(text)
        elif name == "replaygain_album_gain":
            result.rg_album_gain = _gain(text)
        elif name == "replaygain_album_peak":
            result.rg_album_peak = _gain(text)
        elif name in {"r128_track_gain"} and result.rg_track_gain is None:
            value_q = _gain(text)
            result.rg_track_gain = (value_q / 256.0 + 5.0) if value_q is not None else None
        elif name in {"r128_album_gain"} and result.rg_album_gain is None:
            value_q = _gain(text)
            result.rg_album_gain = (value_q / 256.0 + 5.0) if value_q is not None else None
        elif key.startswith("uslt") or name in {"lyrics", "unsyncedlyrics", "\xa9lyr"}:
            if not result.lyrics:
                result.lyrics = text
        elif key.startswith("apic") or key == "covr" or key == "metadata_block_picture":
            result.has_embedded_cover = True
    if getattr(audio, "pictures", None):
        result.has_embedded_cover = True
    result.chapters = _chapters(audio, raw)
    return result


def _chapters(audio: Any, raw: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Chapters from ID3 CHAP frames or MP4 chapter lists (audiobooks, podcasts)."""
    chapters: list[dict[str, Any]] = []
    for key, value in raw.items():
        if key.startswith("chap:") or key.startswith("chap"):
            start = getattr(value, "start_time", None)
            if start is None:
                continue
            title = ""
            sub = getattr(value, "sub_frames", None) or {}
            for sub_key, frame in getattr(sub, "items", lambda: [])():
                if str(sub_key).upper().startswith("TIT2"):
                    title = _first(frame)
            chapters.append({"start": float(start) / 1000.0, "title": title or getattr(value, "element_id", "")})
    mp4_chapters = getattr(audio, "chapters", None)
    if mp4_chapters:
        try:
            for chapter in mp4_chapters:
                chapters.append({"start": float(chapter.start), "title": str(chapter.title or "")})
        except Exception:  # noqa: BLE001
            pass
    if not chapters:
        return None
    chapters.sort(key=lambda item: item["start"])
    return chapters[:2000]


def embedded_cover(path: Path) -> tuple[bytes, str] | None:
    """The first embedded picture of a file, as (bytes, mime)."""
    try:
        from mutagen import File as MutagenFile  # type: ignore[import-untyped]
    except ImportError:
        return None
    try:
        audio = MutagenFile(str(path))
    except Exception:  # noqa: BLE001
        return None
    if audio is None:
        return None
    pictures = getattr(audio, "pictures", None)
    if pictures:
        pic = pictures[0]
        return bytes(pic.data), pic.mime or "image/jpeg"
    tags = getattr(audio, "tags", None)
    if tags is None:
        return None
    try:
        keys = list(tags.keys())
    except Exception:  # noqa: BLE001
        return None
    for key in keys:
        value = tags[key]
        if str(key).startswith("APIC"):
            return bytes(value.data), value.mime or "image/jpeg"
        if key == "covr" and value:
            cover = value[0]
            fmt = getattr(cover, "imageformat", 13)
            return bytes(cover), "image/png" if fmt == 14 else "image/jpeg"
        if str(key).lower() == "metadata_block_picture":
            try:
                import base64

                from mutagen.flac import Picture  # type: ignore[import-untyped]

                pic = Picture(base64.b64decode(_first(value)))
                return bytes(pic.data), pic.mime or "image/jpeg"
            except Exception:  # noqa: BLE001
                continue
    return None


def folder_image(folder: Path, names: tuple[str, ...] = COVER_NAMES) -> Path | None:
    try:
        entries = {entry.name.lower(): entry for entry in folder.iterdir() if entry.is_file()}
    except OSError:
        return None
    for name in names:
        for ext in COVER_EXTS:
            hit = entries.get(name + ext)
            if hit is not None:
                return hit
    if names is COVER_NAMES:
        for lower, entry in sorted(entries.items()):
            if lower.endswith(COVER_EXTS):
                return entry
    return None


def sidecar_lyrics(path: Path) -> str:
    for candidate in (path.with_suffix(".lrc"), path.with_suffix(".LRC"), path.with_suffix(".txt")):
        try:
            if candidate.is_file() and candidate.stat().st_size < 512 * 1024:
                return candidate.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
    return ""


# --------------------------------------------------------------------------- scanning

_scan_state: dict[str, Any] = {"scanning": False, "count": 0, "started_at": None, "finished_at": None, "error": ""}
_scan_lock = threading.Lock()


def scan_status() -> dict[str, Any]:
    with _scan_lock:
        state = dict(_scan_state)
    with connect() as conn:
        state["tracks"] = conn.execute("SELECT COUNT(*) FROM tracks").fetchone()[0]
        state["albums"] = conn.execute("SELECT COUNT(*) FROM albums").fetchone()[0]
        state["artists"] = conn.execute("SELECT COUNT(*) FROM artists").fetchone()[0]
        row = conn.execute("SELECT value FROM meta WHERE key = 'last_scan'").fetchone()
        state["last_scan"] = float(row[0]) if row else None
    return state


def start_scan_thread(folders: list[Path], *, full: bool = False) -> bool:
    with _scan_lock:
        if _scan_state["scanning"]:
            return False
        _scan_state.update({"scanning": True, "count": 0, "started_at": time.time(), "error": ""})

    def run() -> None:
        result: dict[str, Any] = {}
        try:
            result = scan(folders, full=full)
        except Exception as exc:  # noqa: BLE001
            with _scan_lock:
                _scan_state["error"] = str(exc)[:300]
        finally:
            from audiotheca import events

            events.emit("listen.scan_finished", {"status": "error" if _scan_state["error"] else "done", **result,
                                                 "error": _scan_state["error"]})
            with _scan_lock:
                _scan_state["scanning"] = False
                _scan_state["finished_at"] = time.time()

    threading.Thread(target=run, name="music-index-scan", daemon=True).start()
    return True


def _walk_audio(folder: Path) -> Iterator[Path]:
    stack = [folder]
    while stack:
        current = stack.pop()
        try:
            entries = list(os.scandir(current))
        except OSError:
            continue
        for entry in entries:
            name = entry.name
            if name.startswith(".") or name.startswith("@eaDir") or name == "#recycle":
                continue
            try:
                if entry.is_dir(follow_symlinks=False):
                    stack.append(Path(entry.path))
                elif entry.is_file(follow_symlinks=False) and os.path.splitext(name)[1].lower() in LISTEN_EXTS:
                    yield Path(entry.path)
            except OSError:
                continue


def scan(folders: list[Path], *, full: bool = False) -> dict[str, int]:
    """(Re)build the index from ``folders``. Unchanged files are skipped unless ``full``."""
    settings = load_settings()
    min_seconds = float(settings.get("min_seconds") or 0)
    include_books = bool(settings.get("include_audiobooks", True))
    with connect() as conn:
        known = {row["path"]: (row["mtime"], row["size"]) for row in conn.execute("SELECT path, mtime, size FROM tracks")}
    seen: set[str] = set()
    added = updated = 0
    cover_cache: dict[str, str] = {}
    batch: list[tuple[Any, ...]] = []

    def flush() -> None:
        if not batch:
            return
        with _write_lock, connect() as conn:
            conn.executemany(_UPSERT_TRACK, batch)
        batch.clear()

    for folder_index, folder in enumerate(folders, start=1):
        if not folder.is_dir():
            continue
        for path in _walk_audio(folder):
            text = str(path)
            try:
                stat = path.stat()
            except OSError:
                continue
            seen.add(text)
            with _scan_lock:
                _scan_state["count"] = len(seen)
            previous = known.get(text)
            if previous and not full and abs(previous[0] - stat.st_mtime) < 0.001 and previous[1] == stat.st_size:
                continue
            tags = read_tags(path)
            is_book = path.suffix.lower() in AUDIOBOOK_EXTS or bool(tags.chapters and tags.duration > 1800)
            if is_book and not include_books:
                continue
            if tags.duration and tags.duration < min_seconds and not is_book:
                continue
            row = _track_row(path, folder, folder_index, stat, tags, cover_cache, is_book)
            batch.append(row)
            if previous:
                updated += 1
            else:
                added += 1
            if len(batch) >= 200:
                flush()
    flush()
    removed = 0
    gone = [path for path in known if path not in seen]
    # Keep tracks under folders that could not be reached (an unmounted share), so a
    # sleeping NAS disk does not empty the library.
    reachable = [str(folder) for folder in folders if folder.is_dir()]
    gone = [path for path in gone if any(path.startswith(root) for root in reachable) or not reachable]
    if gone and reachable:
        with _write_lock, connect() as conn:
            for start in range(0, len(gone), 500):
                chunk = gone[start:start + 500]
                conn.execute(f"DELETE FROM tracks WHERE path IN ({','.join('?' * len(chunk))})", chunk)
        removed = len(gone)
    rebuild_aggregates(folders)
    with _write_lock, connect() as conn:
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_scan', ?)", (str(time.time()),))
    return {"added": added, "updated": updated, "removed": removed, "seen": len(seen)}


_UPSERT_TRACK = """
INSERT INTO tracks (id, path, dir_id, folder_id, title, sort_title, artist, artist_id, album_artist, album, album_id,
    track_no, disc_no, year, genre, duration, bitrate, sample_rate, channels, bit_depth, size, suffix, mtime, cover,
    bpm, comment, mbid, rg_track_gain, rg_track_peak, rg_album_gain, rg_album_peak, lyrics, lyrics_source, chapters,
    audiobook, added_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(path) DO UPDATE SET dir_id=excluded.dir_id, folder_id=excluded.folder_id, title=excluded.title,
    sort_title=excluded.sort_title, artist=excluded.artist, artist_id=excluded.artist_id,
    album_artist=excluded.album_artist, album=excluded.album, album_id=excluded.album_id,
    track_no=excluded.track_no, disc_no=excluded.disc_no, year=excluded.year, genre=excluded.genre,
    duration=excluded.duration, bitrate=excluded.bitrate, sample_rate=excluded.sample_rate,
    channels=excluded.channels, bit_depth=excluded.bit_depth, size=excluded.size, suffix=excluded.suffix,
    mtime=excluded.mtime, cover=excluded.cover, bpm=excluded.bpm, comment=excluded.comment, mbid=excluded.mbid,
    rg_track_gain=excluded.rg_track_gain, rg_track_peak=excluded.rg_track_peak,
    rg_album_gain=excluded.rg_album_gain, rg_album_peak=excluded.rg_album_peak,
    lyrics=CASE WHEN excluded.lyrics != '' THEN excluded.lyrics ELSE tracks.lyrics END,
    lyrics_source=CASE WHEN excluded.lyrics != '' THEN excluded.lyrics_source ELSE tracks.lyrics_source END,
    chapters=excluded.chapters, audiobook=excluded.audiobook
"""


def _track_row(
    path: Path,
    folder: Path,
    folder_index: int,
    stat: os.stat_result,
    tags: TrackTags,
    cover_cache: dict[str, str],
    is_book: bool,
) -> tuple[Any, ...]:
    parent = path.parent
    album_name = tags.album or (parent.name if parent != folder else UNKNOWN_ALBUM)
    folder_artist = parent.parent.name if parent.parent != folder.parent and parent != folder else ""
    artist = tags.artist or tags.album_artist or folder_artist or UNKNOWN_ARTIST
    album_artist = tags.album_artist or tags.artist or folder_artist or UNKNOWN_ARTIST
    title = tags.title or path.stem
    artist_id = short_id("ar-", norm_key(album_artist))
    track_artist_id = short_id("ar-", norm_key(artist))
    # Same album name by the same album artist is one album, even across disc folders.
    album_id = short_id("al-", norm_key(album_artist) + "\x00" + norm_key(album_name))
    dir_key = str(parent)
    cover = ""
    if tags.has_embedded_cover:
        cover = "embedded:" + str(path)
    else:
        if dir_key not in cover_cache:
            found = folder_image(parent)
            cover_cache[dir_key] = str(found) if found else ""
        cover = cover_cache[dir_key]
    lyrics = sidecar_lyrics(path)
    lyrics_source = "file" if lyrics else ""
    if not lyrics and tags.lyrics:
        lyrics, lyrics_source = tags.lyrics, "tag"
    return (
        short_id("tr-", str(path)),
        str(path),
        short_id("dr-", dir_key),
        folder_index,
        title,
        sort_name(title).casefold(),
        artist,
        track_artist_id if artist != album_artist else artist_id,
        album_artist,
        album_name,
        album_id,
        tags.track_no,
        tags.disc_no,
        tags.year,
        tags.genre,
        tags.duration,
        tags.bitrate,
        tags.sample_rate,
        tags.channels,
        tags.bit_depth,
        stat.st_size,
        path.suffix.lower().lstrip("."),
        stat.st_mtime,
        cover,
        tags.bpm,
        tags.comment[:2000],
        tags.mbid,
        tags.rg_track_gain,
        tags.rg_track_peak,
        tags.rg_album_gain,
        tags.rg_album_peak,
        lyrics[:200_000],
        lyrics_source,
        json.dumps(tags.chapters) if tags.chapters else "",
        1 if is_book else 0,
        time.time(),
    )


def rebuild_aggregates(folders: list[Path]) -> None:
    """Rebuild albums, artists and folder rows from the tracks table."""
    now = time.time()
    with _write_lock, connect() as conn:
        old_added = {row["id"]: row["added_at"] for row in conn.execute("SELECT id, added_at FROM albums")}
        conn.execute("DELETE FROM albums")
        conn.execute("DELETE FROM artists")
        conn.execute("DELETE FROM dirs")
        albums = conn.execute(
            """
            SELECT album_id, album, album_artist, MIN(year) AS year, MAX(genre) AS genre, COUNT(*) AS n,
                   SUM(duration) AS dur, MAX(cover) AS cover, MIN(dir_id) AS dir_id, MIN(folder_id) AS folder_id,
                   MAX(audiobook) AS book, MIN(added_at) AS added
            FROM tracks GROUP BY album_id
            """
        ).fetchall()
        for row in albums:
            conn.execute(
                "INSERT INTO albums (id, name, artist, artist_id, year, genre, song_count, duration, cover, dir_id, folder_id, audiobook, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    row["album_id"],
                    row["album"],
                    row["album_artist"],
                    short_id("ar-", norm_key(row["album_artist"])),
                    row["year"],
                    row["genre"] or "",
                    row["n"],
                    row["dur"] or 0,
                    row["cover"] or "",
                    row["dir_id"] or "",
                    row["folder_id"] or 0,
                    row["book"] or 0,
                    old_added.get(row["album_id"], row["added"] or now),
                ),
            )
        artist_rows: dict[str, dict[str, Any]] = {}
        for row in conn.execute("SELECT artist_id, artist, COUNT(*) AS n FROM tracks GROUP BY artist_id"):
            artist_rows[row["artist_id"]] = {"name": row["artist"], "songs": row["n"], "albums": 0, "cover": ""}
        for row in conn.execute("SELECT artist_id, artist, COUNT(*) AS n, MAX(cover) AS cover FROM albums GROUP BY artist_id"):
            entry = artist_rows.setdefault(row["artist_id"], {"name": row["artist"], "songs": 0, "albums": 0, "cover": ""})
            entry["albums"] = row["n"]
            entry["name"] = row["artist"]
            entry["cover"] = row["cover"] or ""
        conn.executemany(
            "INSERT INTO artists (id, name, sort_name, album_count, song_count, cover) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (key, value["name"], sort_name(value["name"]).casefold(), value["albums"], value["songs"], value["cover"])
                for key, value in artist_rows.items()
            ],
        )
        # Folder tree: every folder holding a track, plus its parents up to the music folder.
        roots = {str(folder): index for index, folder in enumerate(folders, start=1)}
        dirs: dict[str, tuple[str, str, int, str]] = {}
        for row in conn.execute("SELECT path, folder_id, cover FROM tracks"):
            current = Path(row["path"]).parent
            cover = row["cover"]
            while True:
                key = str(current)
                parent = current.parent
                is_root = key in roots
                if key not in dirs:
                    dirs[key] = (
                        "" if is_root else short_id("dr-", str(parent)),
                        current.name or key,
                        int(row["folder_id"] or 0),
                        cover,
                    )
                if is_root or parent == current:
                    break
                cover = ""
                current = parent
        conn.executemany(
            "INSERT OR REPLACE INTO dirs (id, path, parent_id, name, folder_id, cover) VALUES (?, ?, ?, ?, ?, ?)",
            [(short_id("dr-", key), key, value[0], value[1], value[2], value[3]) for key, value in dirs.items()],
        )


# --------------------------------------------------------------------------- reads


def row_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


def get_track(track_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        return row_dict(conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone())


def get_tracks(track_ids: list[str]) -> list[dict[str, Any]]:
    if not track_ids:
        return []
    found: dict[str, dict[str, Any]] = {}
    with connect() as conn:
        for start in range(0, len(track_ids), 500):
            chunk = track_ids[start:start + 500]
            for row in conn.execute(f"SELECT * FROM tracks WHERE id IN ({','.join('?' * len(chunk))})", chunk):
                found[row["id"]] = dict(row)
    return [found[item] for item in track_ids if item in found]


def get_album(album_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        return row_dict(conn.execute("SELECT * FROM albums WHERE id = ?", (album_id,)).fetchone())


def album_tracks(album_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM tracks WHERE album_id = ? ORDER BY COALESCE(disc_no, 1), COALESCE(track_no, 9999), sort_title, path",
            (album_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_artist(artist_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        return row_dict(conn.execute("SELECT * FROM artists WHERE id = ?", (artist_id,)).fetchone())


def artist_albums(artist_id: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT * FROM albums WHERE artist_id = ? OR id IN (SELECT DISTINCT album_id FROM tracks WHERE artist_id = ?) ORDER BY COALESCE(year, 0), name",
            (artist_id, artist_id),
        ).fetchall()
    return [dict(row) for row in rows]


def list_artists(folder_id: int | None = None) -> list[dict[str, Any]]:
    with connect() as conn:
        if folder_id:
            rows = conn.execute(
                "SELECT * FROM artists WHERE id IN (SELECT artist_id FROM albums WHERE folder_id = ?) ORDER BY sort_name",
                (folder_id,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM artists WHERE album_count > 0 ORDER BY sort_name").fetchall()
    return [dict(row) for row in rows]


ALBUM_ORDERS = {
    "alphabeticalByName": "albums.name COLLATE NOCASE",
    "alphabeticalByArtist": "albums.artist COLLATE NOCASE, albums.name COLLATE NOCASE",
    "newest": "albums.added_at DESC",
    "recent": "ui.played_at DESC",
    "frequent": "ui.play_count DESC",
    "highest": "ui.rating DESC",
    "starred": "ui.starred_at DESC",
    "random": "RANDOM()",
    "byYear": "albums.year",
    "byGenre": "albums.name COLLATE NOCASE",
}


def list_albums(
    order: str,
    *,
    storage_key: str,
    size: int = 10,
    offset: int = 0,
    from_year: int | None = None,
    to_year: int | None = None,
    genre: str | None = None,
    folder_id: int | None = None,
    audiobooks: bool | None = None,
) -> list[dict[str, Any]]:
    if order not in ALBUM_ORDERS:
        raise ValueError(f"Unknown album list type: {order}")
    where = []
    params: list[Any] = [storage_key]
    join = "LEFT JOIN user_items ui ON ui.item_id = albums.id AND ui.storage_key = ?"
    if order == "recent":
        where.append("ui.played_at IS NOT NULL")
    elif order == "frequent":
        where.append("ui.play_count > 0")
    elif order == "highest":
        where.append("ui.rating > 0")
    elif order == "starred":
        where.append("ui.starred_at IS NOT NULL")
    order_sql = ALBUM_ORDERS[order]
    if order == "byYear":
        lo, hi = from_year or 0, to_year or 9999
        if lo > hi:
            where.append("albums.year BETWEEN ? AND ?")
            params.extend([hi, lo])
            order_sql = "albums.year DESC"
        else:
            where.append("albums.year BETWEEN ? AND ?")
            params.extend([lo, hi])
    if order == "byGenre" or genre:
        where.append("albums.id IN (SELECT album_id FROM tracks WHERE genre = ? COLLATE NOCASE)")
        params.append(genre or "")
    if folder_id:
        where.append("albums.folder_id = ?")
        params.append(folder_id)
    if audiobooks is not None:
        where.append("albums.audiobook = ?")
        params.append(1 if audiobooks else 0)
    sql = f"SELECT albums.* FROM albums {join}"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += f" ORDER BY {order_sql} LIMIT ? OFFSET ?"
    params.extend([max(0, min(size, 500)), max(0, offset)])
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def random_tracks(
    *, size: int = 10, genre: str | None = None, from_year: int | None = None, to_year: int | None = None,
    folder_id: int | None = None,
) -> list[dict[str, Any]]:
    where = ["audiobook = 0"]
    params: list[Any] = []
    if genre:
        where.append("genre = ? COLLATE NOCASE")
        params.append(genre)
    if from_year:
        where.append("year >= ?")
        params.append(from_year)
    if to_year:
        where.append("year <= ?")
        params.append(to_year)
    if folder_id:
        where.append("folder_id = ?")
        params.append(folder_id)
    params.append(max(1, min(size, 500)))
    with connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM tracks WHERE {' AND '.join(where)} ORDER BY RANDOM() LIMIT ?", params
        ).fetchall()
    return [dict(row) for row in rows]


def genres() -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            "SELECT genre AS name, COUNT(*) AS songs, COUNT(DISTINCT album_id) AS albums FROM tracks WHERE genre != '' GROUP BY genre COLLATE NOCASE ORDER BY genre COLLATE NOCASE"
        ).fetchall()
    return [dict(row) for row in rows]


def tracks_by_genre(genre: str, *, count: int = 10, offset: int = 0, folder_id: int | None = None) -> list[dict[str, Any]]:
    params: list[Any] = [genre]
    sql = "SELECT * FROM tracks WHERE genre = ? COLLATE NOCASE"
    if folder_id:
        sql += " AND folder_id = ?"
        params.append(folder_id)
    sql += " ORDER BY album, COALESCE(disc_no, 1), COALESCE(track_no, 0) LIMIT ? OFFSET ?"
    params.extend([max(0, min(count, 500)), max(0, offset)])
    with connect() as conn:
        return [dict(row) for row in conn.execute(sql, params).fetchall()]


def _like(query: str) -> str:
    cleaned = query.strip().strip('"').replace("%", "").replace("_", " ")
    if cleaned in {"", "*"}:
        return "%"
    return "%" + "%".join(cleaned.split()) + "%"


def search(
    query: str,
    *,
    artist_count: int = 20,
    artist_offset: int = 0,
    album_count: int = 20,
    album_offset: int = 0,
    song_count: int = 20,
    song_offset: int = 0,
    folder_id: int | None = None,
) -> dict[str, list[dict[str, Any]]]:
    pattern = _like(query)
    folder_sql = " AND folder_id = ?" if folder_id else ""
    folder_params: list[Any] = [folder_id] if folder_id else []
    with connect() as conn:
        artists = conn.execute(
            "SELECT * FROM artists WHERE name LIKE ? AND album_count > 0 ORDER BY sort_name LIMIT ? OFFSET ?",
            (pattern, max(0, min(artist_count, 500)), max(0, artist_offset)),
        ).fetchall()
        albums = conn.execute(
            f"SELECT * FROM albums WHERE (name LIKE ? OR artist LIKE ?){folder_sql} ORDER BY name COLLATE NOCASE LIMIT ? OFFSET ?",
            (pattern, pattern, *folder_params, max(0, min(album_count, 500)), max(0, album_offset)),
        ).fetchall()
        songs = conn.execute(
            f"SELECT * FROM tracks WHERE (title LIKE ? OR artist LIKE ? OR album LIKE ? OR path LIKE ?){folder_sql} ORDER BY sort_title LIMIT ? OFFSET ?",
            (pattern, pattern, pattern, pattern, *folder_params, max(0, min(song_count, 500)), max(0, song_offset)),
        ).fetchall()
    return {
        "artists": [dict(row) for row in artists],
        "albums": [dict(row) for row in albums],
        "songs": [dict(row) for row in songs],
    }


def get_dir(dir_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        return row_dict(conn.execute("SELECT * FROM dirs WHERE id = ?", (dir_id,)).fetchone())


def dir_children(dir_id: str) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    with connect() as conn:
        subdirs = conn.execute("SELECT * FROM dirs WHERE parent_id = ? ORDER BY name COLLATE NOCASE", (dir_id,)).fetchall()
        tracks = conn.execute(
            "SELECT * FROM tracks WHERE dir_id = ? ORDER BY COALESCE(disc_no, 1), COALESCE(track_no, 9999), sort_title",
            (dir_id,),
        ).fetchall()
    return [dict(row) for row in subdirs], [dict(row) for row in tracks]


def root_dirs(folder_id: int | None = None) -> list[dict[str, Any]]:
    """Top-level folders under each music folder (the Subsonic ``getIndexes`` view)."""
    with connect() as conn:
        roots = conn.execute("SELECT id, folder_id FROM dirs WHERE parent_id = ''").fetchall()
        out: list[dict[str, Any]] = []
        for root in roots:
            if folder_id and root["folder_id"] != folder_id:
                continue
            out.extend(dict(row) for row in conn.execute("SELECT * FROM dirs WHERE parent_id = ?", (root["id"],)))
    out.sort(key=lambda row: sort_name(row["name"]).casefold())
    return out


def root_tracks(folder_id: int | None = None) -> list[dict[str, Any]]:
    with connect() as conn:
        roots = [row["id"] for row in conn.execute("SELECT id, folder_id FROM dirs WHERE parent_id = ''") if not folder_id or row["folder_id"] == folder_id]
        if not roots:
            return []
        rows = conn.execute(f"SELECT * FROM tracks WHERE dir_id IN ({','.join('?' * len(roots))}) ORDER BY sort_title", roots).fetchall()
    return [dict(row) for row in rows]


def item_kind(item_id: str) -> str:
    return {"tr-": "track", "al-": "album", "ar-": "artist", "dr-": "dir", "pl-": "playlist"}.get(item_id[:3], "")


def cover_for(item_id: str) -> str:
    """The cover reference (file path or ``embedded:<path>``) for any item id."""
    kind = item_kind(item_id)
    with connect() as conn:
        if kind == "track":
            row = conn.execute("SELECT cover FROM tracks WHERE id = ?", (item_id,)).fetchone()
        elif kind == "album":
            row = conn.execute("SELECT cover FROM albums WHERE id = ?", (item_id,)).fetchone()
        elif kind == "artist":
            row = conn.execute("SELECT cover FROM artists WHERE id = ?", (item_id,)).fetchone()
        elif kind == "dir":
            row = conn.execute("SELECT cover FROM dirs WHERE id = ?", (item_id,)).fetchone()
            if row is not None and not row["cover"]:
                row = conn.execute("SELECT MAX(cover) AS cover FROM tracks WHERE dir_id = ?", (item_id,)).fetchone()
        elif kind == "playlist":
            row = conn.execute(
                "SELECT tracks.cover FROM playlist_entries JOIN tracks ON tracks.id = playlist_entries.track_id WHERE playlist_id = ? AND tracks.cover != '' ORDER BY position LIMIT 1",
                (item_id,),
            ).fetchone()
        else:
            row = None
    return str(row["cover"]) if row is not None and row["cover"] else ""


# --------------------------------------------------------------------------- per-person data


def user_items(storage_key: str, item_ids: list[str]) -> dict[str, dict[str, Any]]:
    if not item_ids:
        return {}
    out: dict[str, dict[str, Any]] = {}
    with connect() as conn:
        for start in range(0, len(item_ids), 500):
            chunk = item_ids[start:start + 500]
            for row in conn.execute(
                f"SELECT * FROM user_items WHERE storage_key = ? AND item_id IN ({','.join('?' * len(chunk))})",
                (storage_key, *chunk),
            ):
                out[row["item_id"]] = dict(row)
    return out


def _touch_item(conn: sqlite3.Connection, storage_key: str, item_id: str) -> None:
    conn.execute("INSERT OR IGNORE INTO user_items (storage_key, item_id) VALUES (?, ?)", (storage_key, item_id))


def set_starred(storage_key: str, item_ids: list[str], starred: bool) -> None:
    now = time.time()
    with _write_lock, connect() as conn:
        for item_id in item_ids:
            _touch_item(conn, storage_key, item_id)
            conn.execute(
                "UPDATE user_items SET starred_at = ? WHERE storage_key = ? AND item_id = ?",
                (now if starred else None, storage_key, item_id),
            )


def set_rating(storage_key: str, item_id: str, rating: int) -> None:
    with _write_lock, connect() as conn:
        _touch_item(conn, storage_key, item_id)
        conn.execute(
            "UPDATE user_items SET rating = ? WHERE storage_key = ? AND item_id = ?",
            (max(0, min(int(rating), 5)), storage_key, item_id),
        )


def record_play(storage_key: str, track_id: str, *, at: float | None = None) -> None:
    track = get_track(track_id)
    if track is None:
        return
    when = at or time.time()
    with _write_lock, connect() as conn:
        for item_id in (track_id, track["album_id"], track["artist_id"]):
            _touch_item(conn, storage_key, item_id)
            conn.execute(
                "UPDATE user_items SET play_count = play_count + 1, played_at = ? WHERE storage_key = ? AND item_id = ?",
                (when, storage_key, item_id),
            )


def set_now_playing(storage_key: str, username: str, player: str, track_id: str) -> None:
    with _write_lock, connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO now_playing (storage_key, username, player, track_id, at) VALUES (?, ?, ?, ?, ?)",
            (storage_key, username, player[:64] or "player", track_id, time.time()),
        )


def now_playing(max_age_s: float = 15 * 60) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM now_playing WHERE at >= ? ORDER BY at DESC", (time.time() - max_age_s,)).fetchall()
    return [dict(row) for row in rows]


def starred(storage_key: str) -> dict[str, list[dict[str, Any]]]:
    with connect() as conn:
        ids = [row["item_id"] for row in conn.execute(
            "SELECT item_id FROM user_items WHERE storage_key = ? AND starred_at IS NOT NULL ORDER BY starred_at DESC",
            (storage_key,),
        )]
    tracks = get_tracks([item for item in ids if item.startswith("tr-")])
    albums = [album for album in (get_album(item) for item in ids if item.startswith("al-")) if album]
    artists = [artist for artist in (get_artist(item) for item in ids if item.startswith("ar-")) if artist]
    return {"songs": tracks, "albums": albums, "artists": artists}


# Playlists


def list_playlists(storage_key: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT playlists.*, COUNT(playlist_entries.track_id) AS song_count,
                   COALESCE(SUM(tracks.duration), 0) AS duration
            FROM playlists
            LEFT JOIN playlist_entries ON playlist_entries.playlist_id = playlists.id
            LEFT JOIN tracks ON tracks.id = playlist_entries.track_id
            WHERE playlists.storage_key = ? OR playlists.public = 1
            GROUP BY playlists.id ORDER BY playlists.name COLLATE NOCASE
            """,
            (storage_key,),
        ).fetchall()
    return [dict(row) for row in rows]


def get_playlist(playlist_id: str, storage_key: str) -> tuple[dict[str, Any], list[dict[str, Any]]] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if row is None or (row["storage_key"] != storage_key and not row["public"]):
            return None
        ids = [entry["track_id"] for entry in conn.execute(
            "SELECT track_id FROM playlist_entries WHERE playlist_id = ? ORDER BY position", (playlist_id,)
        )]
    tracks = get_tracks(ids)
    playlist = dict(row)
    playlist["song_count"] = len(tracks)
    playlist["duration"] = sum(float(track["duration"] or 0) for track in tracks)
    return playlist, tracks


def save_playlist(
    storage_key: str,
    owner_name: str,
    *,
    playlist_id: str | None = None,
    name: str | None = None,
    comment: str | None = None,
    public: bool | None = None,
    track_ids: list[str] | None = None,
    add_ids: list[str] | None = None,
    remove_indexes: list[int] | None = None,
) -> str:
    now = time.time()
    with _write_lock, connect() as conn:
        if playlist_id:
            row = conn.execute("SELECT * FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
            if row is None or row["storage_key"] != storage_key:
                raise PermissionError("Only the owner can change this playlist.")
        else:
            playlist_id = "pl-" + hashlib.sha1(f"{storage_key}{now}{os.urandom(8).hex()}".encode()).hexdigest()[:16]
            conn.execute(
                "INSERT INTO playlists (id, storage_key, owner_name, name, comment, public, created_at, updated_at) VALUES (?, ?, ?, ?, '', 0, ?, ?)",
                (playlist_id, storage_key, owner_name, (name or "New playlist")[:200], now, now),
            )
        if name is not None:
            conn.execute("UPDATE playlists SET name = ? WHERE id = ?", (name[:200] or "Playlist", playlist_id))
        if comment is not None:
            conn.execute("UPDATE playlists SET comment = ? WHERE id = ?", (comment[:2000], playlist_id))
        if public is not None:
            conn.execute("UPDATE playlists SET public = ? WHERE id = ?", (1 if public else 0, playlist_id))
        current = [entry["track_id"] for entry in conn.execute(
            "SELECT track_id FROM playlist_entries WHERE playlist_id = ? ORDER BY position", (playlist_id,)
        )]
        entries = list(current)
        if track_ids is not None:
            entries = list(track_ids)
        if remove_indexes:
            drop = set(int(i) for i in remove_indexes)
            entries = [item for index, item in enumerate(entries) if index not in drop]
        if add_ids:
            entries.extend(add_ids)
        entries = entries[:20_000]
        if entries != current:
            conn.execute("DELETE FROM playlist_entries WHERE playlist_id = ?", (playlist_id,))
            conn.executemany(
                "INSERT INTO playlist_entries (playlist_id, position, track_id) VALUES (?, ?, ?)",
                [(playlist_id, index, item) for index, item in enumerate(entries)],
            )
        conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
    return playlist_id


def delete_playlist(storage_key: str, playlist_id: str) -> bool:
    with _write_lock, connect() as conn:
        cur = conn.execute("DELETE FROM playlists WHERE id = ? AND storage_key = ?", (playlist_id, storage_key))
    return cur.rowcount > 0


# Play queue and bookmarks (resume)


def save_play_queue(storage_key: str, track_ids: list[str], current: str | None, position_ms: int, changed_by: str) -> None:
    data = json.dumps({"ids": track_ids[:5000], "current": current or "", "position": max(0, int(position_ms))})
    with _write_lock, connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO play_queues (storage_key, data, updated_at, changed_by) VALUES (?, ?, ?, ?)",
            (storage_key, data, time.time(), changed_by[:64]),
        )


def get_play_queue(storage_key: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute("SELECT * FROM play_queues WHERE storage_key = ?", (storage_key,)).fetchone()
    if row is None:
        return None
    data = json.loads(row["data"])
    data["updated_at"] = row["updated_at"]
    data["changed_by"] = row["changed_by"]
    return data


def save_bookmark(storage_key: str, track_id: str, position_ms: int, comment: str = "") -> None:
    now = time.time()
    with _write_lock, connect() as conn:
        conn.execute(
            """
            INSERT INTO bookmarks (storage_key, track_id, position_ms, comment, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(storage_key, track_id) DO UPDATE SET position_ms = excluded.position_ms,
                comment = excluded.comment, updated_at = excluded.updated_at
            """,
            (storage_key, track_id, max(0, int(position_ms)), comment[:500], now, now),
        )


def delete_bookmark(storage_key: str, track_id: str) -> None:
    with _write_lock, connect() as conn:
        conn.execute("DELETE FROM bookmarks WHERE storage_key = ? AND track_id = ?", (storage_key, track_id))


def bookmarks(storage_key: str) -> list[dict[str, Any]]:
    with connect() as conn:
        rows = conn.execute("SELECT * FROM bookmarks WHERE storage_key = ? ORDER BY updated_at DESC", (storage_key,)).fetchall()
    return [dict(row) for row in rows]


# Lyrics


_LRC_LINE = re.compile(r"^\s*((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)(.*)$")
_LRC_STAMP = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_LRC_OFFSET = re.compile(r"^\s*\[offset:\s*([-+]?\d+)\s*\]", re.IGNORECASE)


def parse_lyrics(text: str) -> dict[str, Any]:
    """Split LRC text into timed lines; plain text comes back unsynced."""
    offset_ms = 0
    timed: list[dict[str, Any]] = []
    plain: list[str] = []
    for raw in (text or "").splitlines():
        offset = _LRC_OFFSET.match(raw)
        if offset:
            offset_ms = int(offset.group(1))
            continue
        match = _LRC_LINE.match(raw)
        if match:
            words = match.group(2).strip()
            for stamp in _LRC_STAMP.finditer(match.group(1)):
                frac = stamp.group(3) or "0"
                ms = int(frac.ljust(3, "0")[:3])
                start = (int(stamp.group(1)) * 60 + int(stamp.group(2))) * 1000 + ms
                timed.append({"start": start, "value": words})
            continue
        if re.match(r"^\s*\[[a-z]+:.*\]\s*$", raw, re.IGNORECASE):
            continue  # [ar:..], [ti:..] headers
        plain.append(raw.rstrip())
    if timed:
        timed.sort(key=lambda line: line["start"])
        # LRC offset: positive values make lyrics show earlier.
        for line in timed:
            line["start"] = max(0, line["start"] - offset_ms)
        return {"synced": True, "lines": timed, "offset": 0}
    while plain and not plain[-1]:
        plain.pop()
    while plain and not plain[0]:
        plain.pop(0)
    return {"synced": False, "lines": [{"value": line} for line in plain], "offset": 0}


def store_lyrics(track_id: str, text: str, source: str) -> None:
    with _write_lock, connect() as conn:
        conn.execute("UPDATE tracks SET lyrics = ?, lyrics_source = ? WHERE id = ?", (text[:200_000], source[:32], track_id))


def fetch_lyrics_online(track: dict[str, Any], opener: Any = None) -> str:
    """Look up lyrics on LRCLIB (an open, free synced-lyrics database). Returns '' when none."""
    import urllib.parse
    import urllib.request

    params = {
        "artist_name": track.get("artist") or "",
        "track_name": track.get("title") or "",
        "album_name": track.get("album") or "",
    }
    if track.get("duration"):
        params["duration"] = str(int(round(float(track["duration"]))))
    url = "https://lrclib.net/api/get?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": "Audiotheca (https://github.com/cephyrixzyth/Audiotheca)"})
    if opener is None:
        from api import security

        def opener(req):  # noqa: ANN001, ANN202
            return security.open_outbound_url(req, timeout=8.0)

    try:
        with opener(request) as response:
            data = json.loads(response.read(1024 * 1024).decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001 — no lyrics is a normal answer
        return ""
    if not isinstance(data, dict):
        return ""
    return str(data.get("syncedLyrics") or data.get("plainLyrics") or "")


def lyrics_for(track: dict[str, Any], *, allow_online: bool | None = None) -> tuple[str, str]:
    text = track.get("lyrics") or ""
    source = track.get("lyrics_source") or ""
    if text:
        return text, source
    if allow_online is None:
        allow_online = bool(load_settings().get("lyrics_online"))
    if allow_online:
        text = fetch_lyrics_online(track)
        if text:
            store_lyrics(track["id"], text, "lrclib")
            return text, "lrclib"
    return "", ""
