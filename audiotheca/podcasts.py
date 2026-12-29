"""Podcast subscriptions and internet radio for the listening library.

Admins subscribe to podcast feeds (RSS or Atom). Audiotheca reads each feed,
lists its episodes and downloads the ones asked for (or the newest few, when
a channel keeps new episodes automatically). Episodes are kept in the app's
own data folder, not in the library, so a read-only library still works.

Chapters come from the feed's ``podcast:chapters`` file or from the
episode's own chapter marks. Resume points use the same bookmarks as
audiobooks, so a player picks up where it stopped.

Internet radio stations are a simple saved list of stream URLs.

Feeds are fetched over HTTPS only, to public addresses only (the same guard
as other outbound lookups).
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
import urllib.request
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Callable

from audiotheca import music_index

_SCHEMA = """
CREATE TABLE IF NOT EXISTS podcast_channels (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    image_file TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    error TEXT NOT NULL DEFAULT '',
    keep_latest INTEGER NOT NULL DEFAULT 0,
    added_at REAL NOT NULL,
    refreshed_at REAL
);
CREATE TABLE IF NOT EXISTS podcast_episodes (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES podcast_channels(id) ON DELETE CASCADE,
    guid TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    published_at REAL,
    duration REAL NOT NULL DEFAULT 0,
    enclosure_url TEXT NOT NULL,
    enclosure_type TEXT NOT NULL DEFAULT '',
    enclosure_size INTEGER NOT NULL DEFAULT 0,
    chapters_url TEXT NOT NULL DEFAULT '',
    chapters TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    file TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    UNIQUE (channel_id, guid)
);
CREATE INDEX IF NOT EXISTS podcast_episodes_channel ON podcast_episodes(channel_id);
CREATE TABLE IF NOT EXISTS radio_stations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stream_url TEXT NOT NULL,
    home_url TEXT NOT NULL DEFAULT '',
    added_at REAL NOT NULL
);
"""

MAX_FEED_BYTES = 20 * 1024 * 1024
MAX_EPISODE_BYTES = 2 * 1024 * 1024 * 1024
_ready: set[str] = set()
_jobs_lock = threading.Lock()
_running: set[str] = set()

Opener = Callable[[urllib.request.Request], Any]


def _conn():  # noqa: ANN202
    conn_cm = music_index.connect()
    return conn_cm


def _ensure(conn) -> None:  # noqa: ANN001
    key = str(music_index.db_path())
    if key not in _ready:
        conn.executescript(_SCHEMA)
        _ready.add(key)


def podcast_dir() -> Path:
    return music_index.listen_dir() / "podcasts"


def _default_opener(request: urllib.request.Request):  # noqa: ANN202
    from api import security

    return security.open_outbound_url(request, timeout=30.0)


_opener: Opener = _default_opener


def set_opener(opener: Opener | None) -> None:
    """Tests swap the network for canned feeds."""
    global _opener
    _opener = opener or _default_opener


def _request(url: str) -> urllib.request.Request:
    return urllib.request.Request(url, headers={"User-Agent": "Audiotheca podcasts", "Accept": "*/*"})


def _validate_url(url: str) -> str:
    text = (url or "").strip()
    if not re.match(r"^https?://", text, re.IGNORECASE):
        raise ValueError("Use a feed address that starts with https://")
    if text.lower().startswith("http://"):
        text = "https://" + text[7:]
    if len(text) > 2000:
        raise ValueError("That address is too long.")
    return text


# --------------------------------------------------------------------------- feed parsing

_NS = {
    "itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
    "podcast": "https://podcastindex.org/namespace/1.0",
    "atom": "http://www.w3.org/2005/Atom",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "media": "http://search.yahoo.com/mrss/",
}


def _text(node: ET.Element | None) -> str:
    if node is None:
        return ""
    return "".join(node.itertext()).strip()


def _duration(text: str) -> float:
    text = (text or "").strip()
    if not text:
        return 0.0
    if text.isdigit():
        return float(text)
    parts = text.split(":")
    try:
        numbers = [float(p) for p in parts]
    except ValueError:
        return 0.0
    total = 0.0
    for number in numbers:
        total = total * 60 + number
    return total


def _date(text: str) -> float | None:
    if not text:
        return None
    try:
        return parsedate_to_datetime(text).timestamp()
    except (TypeError, ValueError):
        pass
    try:
        from datetime import datetime

        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _strip_html(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text or "")).strip()


def parse_feed(data: bytes) -> dict[str, Any]:
    """Read an RSS 2.0 or Atom podcast feed into a channel and its episodes."""
    if b"<!ENTITY" in data[:4096]:
        raise ValueError("That feed uses XML entities, which are not allowed.")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise ValueError(f"That address is not a podcast feed ({exc}).") from exc
    episodes: list[dict[str, Any]] = []
    if root.tag.endswith("feed"):  # Atom
        ns = {"a": _NS["atom"]}
        title = _text(root.find("a:title", ns))
        description = _text(root.find("a:subtitle", ns))
        image = _text(root.find("a:logo", ns)) or _text(root.find("a:icon", ns))
        for entry in root.findall("a:entry", ns):
            link = None
            for candidate in entry.findall("a:link", ns):
                if candidate.get("rel") == "enclosure":
                    link = candidate
            if link is None:
                continue
            episodes.append({
                "guid": _text(entry.find("a:id", ns)) or link.get("href", ""),
                "title": _text(entry.find("a:title", ns)) or "Episode",
                "description": _strip_html(_text(entry.find("a:summary", ns)) or _text(entry.find("a:content", ns))),
                "published_at": _date(_text(entry.find("a:published", ns)) or _text(entry.find("a:updated", ns))),
                "duration": 0.0,
                "enclosure_url": link.get("href", ""),
                "enclosure_type": link.get("type", ""),
                "enclosure_size": int(link.get("length") or 0) if (link.get("length") or "").isdigit() else 0,
                "chapters_url": "",
            })
        return {"title": title or "Podcast", "description": description, "image_url": image, "episodes": episodes}
    channel = root.find("channel")
    if channel is None:
        raise ValueError("That address is not a podcast feed.")
    title = _text(channel.find("title"))
    description = _strip_html(_text(channel.find("description")) or _text(channel.find("itunes:summary", _NS)))
    image = ""
    itunes_image = channel.find("itunes:image", _NS)
    if itunes_image is not None:
        image = itunes_image.get("href", "")
    if not image:
        image = _text(channel.find("image/url"))
    for item in channel.findall("item"):
        enclosure = item.find("enclosure")
        if enclosure is None or not enclosure.get("url"):
            continue
        chapters = item.find("podcast:chapters", _NS)
        size_text = enclosure.get("length") or "0"
        episodes.append({
            "guid": _text(item.find("guid")) or enclosure.get("url", ""),
            "title": _text(item.find("title")) or "Episode",
            "description": _strip_html(_text(item.find("description")) or _text(item.find("itunes:summary", _NS))),
            "published_at": _date(_text(item.find("pubDate"))),
            "duration": _duration(_text(item.find("itunes:duration", _NS))),
            "enclosure_url": enclosure.get("url", ""),
            "enclosure_type": enclosure.get("type", ""),
            "enclosure_size": int(size_text) if size_text.isdigit() else 0,
            "chapters_url": chapters.get("url", "") if chapters is not None else "",
        })
    return {"title": title or "Podcast", "description": description, "image_url": image, "episodes": episodes}


def parse_chapters_json(data: bytes) -> list[dict[str, Any]]:
    """Podcasting 2.0 chapters JSON -> [{start, title}]."""
    try:
        doc = json.loads(data.decode("utf-8", "replace"))
    except (ValueError, UnicodeDecodeError):
        return []
    out = []
    for chapter in (doc.get("chapters") or [])[:2000]:
        try:
            out.append({"start": float(chapter.get("startTime") or 0), "title": str(chapter.get("title") or "")[:300]})
        except (TypeError, ValueError):
            continue
    out.sort(key=lambda c: c["start"])
    return out


# --------------------------------------------------------------------------- channels


def _channel_id(url: str) -> str:
    return "pc-" + hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]


def _episode_id(channel_id: str, guid: str) -> str:
    return "pe-" + hashlib.sha1(f"{channel_id}\x00{guid}".encode("utf-8")).hexdigest()[:16]


def list_channels() -> list[dict[str, Any]]:
    with music_index.connect() as conn:
        _ensure(conn)
        rows = conn.execute(
            """SELECT c.*, COUNT(e.id) AS episode_count, SUM(CASE WHEN e.status = 'completed' THEN 1 ELSE 0 END) AS downloaded
               FROM podcast_channels c LEFT JOIN podcast_episodes e ON e.channel_id = c.id
               GROUP BY c.id ORDER BY c.title COLLATE NOCASE"""
        ).fetchall()
    return [dict(r) for r in rows]


def get_channel(channel_id: str) -> dict[str, Any] | None:
    with music_index.connect() as conn:
        _ensure(conn)
        row = conn.execute("SELECT * FROM podcast_channels WHERE id = ?", (channel_id,)).fetchone()
    return dict(row) if row else None


def list_episodes(channel_id: str, limit: int = 500) -> list[dict[str, Any]]:
    with music_index.connect() as conn:
        _ensure(conn)
        rows = conn.execute(
            "SELECT * FROM podcast_episodes WHERE channel_id = ? ORDER BY COALESCE(published_at, 0) DESC LIMIT ?",
            (channel_id, limit),
        ).fetchall()
    return [dict(r) for r in rows]


def newest_episodes(count: int = 20) -> list[dict[str, Any]]:
    with music_index.connect() as conn:
        _ensure(conn)
        rows = conn.execute(
            "SELECT * FROM podcast_episodes ORDER BY COALESCE(published_at, 0) DESC LIMIT ?", (max(1, min(count, 200)),)
        ).fetchall()
    return [dict(r) for r in rows]


def get_episode(episode_id: str) -> dict[str, Any] | None:
    with music_index.connect() as conn:
        _ensure(conn)
        row = conn.execute("SELECT * FROM podcast_episodes WHERE id = ?", (episode_id,)).fetchone()
    return dict(row) if row else None


def add_channel(url: str, *, keep_latest: int = 0, refresh: bool = True) -> dict[str, Any]:
    clean = _validate_url(url)
    channel_id = _channel_id(clean)
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(
            "INSERT OR IGNORE INTO podcast_channels (id, url, title, keep_latest, added_at) VALUES (?, ?, ?, ?, ?)",
            (channel_id, clean, clean, max(0, min(int(keep_latest), 50)), time.time()),
        )
    if refresh:
        refresh_channel(channel_id)
    return get_channel(channel_id) or {}


def set_keep_latest(channel_id: str, keep_latest: int) -> bool:
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        cur = conn.execute(
            "UPDATE podcast_channels SET keep_latest = ? WHERE id = ?", (max(0, min(int(keep_latest), 50)), channel_id)
        )
    return cur.rowcount > 0


def delete_channel(channel_id: str) -> bool:
    files = [e["file"] for e in list_episodes(channel_id, limit=100_000) if e.get("file")]
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute("DELETE FROM podcast_episodes WHERE channel_id = ?", (channel_id,))
        cur = conn.execute("DELETE FROM podcast_channels WHERE id = ?", (channel_id,))
    for name in files:
        _remove_file(name)
    return cur.rowcount > 0


def _read(url: str, limit: int) -> bytes:
    with _opener(_request(url)) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("That download is larger than allowed.")
    return data


def refresh_channel(channel_id: str) -> dict[str, Any]:
    channel = get_channel(channel_id)
    if channel is None:
        raise ValueError("Podcast not found")
    try:
        parsed = parse_feed(_read(channel["url"], MAX_FEED_BYTES))
    except Exception as exc:  # noqa: BLE001 — store and show the reason
        with music_index._write_lock, music_index.connect() as conn:
            conn.execute(
                "UPDATE podcast_channels SET status = 'error', error = ?, refreshed_at = ? WHERE id = ?",
                (str(exc)[:300], time.time(), channel_id),
            )
        return {"ok": False, "error": str(exc)}
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(
            "UPDATE podcast_channels SET title = ?, description = ?, image_url = ?, status = 'completed', error = '', refreshed_at = ? WHERE id = ?",
            (parsed["title"][:300], parsed["description"][:4000], parsed["image_url"][:2000], time.time(), channel_id),
        )
        for episode in parsed["episodes"][:5000]:
            conn.execute(
                """INSERT INTO podcast_episodes (id, channel_id, guid, title, description, published_at, duration,
                       enclosure_url, enclosure_type, enclosure_size, chapters_url)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(channel_id, guid) DO UPDATE SET title = excluded.title, description = excluded.description,
                       published_at = excluded.published_at, duration = excluded.duration,
                       enclosure_url = excluded.enclosure_url, chapters_url = excluded.chapters_url""",
                (
                    _episode_id(channel_id, episode["guid"]),
                    channel_id,
                    episode["guid"][:1000],
                    episode["title"][:500],
                    episode["description"][:8000],
                    episode["published_at"],
                    episode["duration"],
                    episode["enclosure_url"][:2000],
                    episode["enclosure_type"][:100],
                    episode["enclosure_size"],
                    episode["chapters_url"][:2000],
                ),
            )
    _fetch_image(channel_id, parsed["image_url"])
    keep = int(channel.get("keep_latest") or 0)
    if keep:
        for episode in list_episodes(channel_id, limit=keep):
            if episode["status"] in {"new", "error"}:
                download_episode(episode["id"])
    return {"ok": True, "episodes": len(parsed["episodes"])}


def _fetch_image(channel_id: str, url: str) -> None:
    channel = get_channel(channel_id) or {}
    if not url or channel.get("image_file"):
        return
    try:
        data = _read(_validate_url(url), 5 * 1024 * 1024)
    except Exception:  # noqa: BLE001 — a missing cover is fine
        return
    if not (data.startswith(b"\xff\xd8") or data.startswith(b"\x89PNG") or data[:4] == b"RIFF" or data[:3] == b"GIF"):
        return
    folder = podcast_dir()
    folder.mkdir(parents=True, exist_ok=True)
    name = channel_id + ".img"
    (folder / name).write_bytes(data)
    with music_index._write_lock, music_index.connect() as conn:
        conn.execute("UPDATE podcast_channels SET image_file = ? WHERE id = ?", (name, channel_id))


def refresh_all() -> None:
    for channel in list_channels():
        refresh_channel(channel["id"])


def refresh_all_async() -> None:
    threading.Thread(target=refresh_all, name="podcast-refresh", daemon=True).start()


_SUFFIX_BY_TYPE = {"audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a",
                   "audio/aac": ".aac", "audio/ogg": ".ogg", "audio/opus": ".opus", "audio/flac": ".flac"}


def _episode_suffix(episode: dict[str, Any]) -> str:
    match = re.search(r"\.(mp3|m4a|m4b|aac|ogg|oga|opus|flac|wav)(?:$|\?)", episode["enclosure_url"], re.IGNORECASE)
    if match:
        return "." + match.group(1).lower()
    return _SUFFIX_BY_TYPE.get((episode.get("enclosure_type") or "").lower(), ".mp3")


def episode_file(episode: dict[str, Any]) -> Path | None:
    name = episode.get("file") or ""
    if not name or "/" in name or "\\" in name or name.startswith("."):
        return None
    path = podcast_dir() / name
    return path if path.is_file() else None


def _remove_file(name: str) -> None:
    if not name or "/" in name or "\\" in name:
        return
    try:
        (podcast_dir() / name).unlink()
    except OSError:
        pass


def _set_episode(episode_id: str, **values: Any) -> None:
    sets = ", ".join(f"{key} = ?" for key in values)
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(f"UPDATE podcast_episodes SET {sets} WHERE id = ?", (*values.values(), episode_id))


def download_episode(episode_id: str) -> dict[str, Any]:
    episode = get_episode(episode_id)
    if episode is None:
        raise ValueError("Episode not found")
    with _jobs_lock:
        if episode_id in _running:
            return {"ok": True, "status": "downloading"}
        _running.add(episode_id)
    try:
        _set_episode(episode_id, status="downloading", error="")
        folder = podcast_dir()
        folder.mkdir(parents=True, exist_ok=True)
        name = episode_id + _episode_suffix(episode)
        tmp = folder / (name + ".part")
        written = 0
        with _opener(_request(_validate_url(episode["enclosure_url"]))) as response, tmp.open("wb") as out:
            while True:
                chunk = response.read(256 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_EPISODE_BYTES:
                    raise ValueError("That episode is larger than 2 GB.")
                out.write(chunk)
        tmp.replace(folder / name)
        tags = music_index.read_tags(folder / name)
        chapters = tags.chapters or []
        if episode.get("chapters_url"):
            try:
                chapters = parse_chapters_json(_read(_validate_url(episode["chapters_url"]), 2 * 1024 * 1024)) or chapters
            except Exception:  # noqa: BLE001 — chapters are optional
                pass
        _set_episode(
            episode_id,
            status="completed",
            file=name,
            duration=tags.duration or episode.get("duration") or 0,
            chapters=json.dumps(chapters) if chapters else "",
        )
        from audiotheca import events

        events.emit("podcast.episode_downloaded", {"episode_id": episode_id, "title": episode.get("title", ""),
                                                   "channel_id": episode.get("channel_id", "")})
        return {"ok": True, "status": "completed"}
    except Exception as exc:  # noqa: BLE001
        _set_episode(episode_id, status="error", error=str(exc)[:300])
        try:
            (podcast_dir() / (episode_id + _episode_suffix(episode) + ".part")).unlink()
        except OSError:
            pass
        return {"ok": False, "error": str(exc)}
    finally:
        with _jobs_lock:
            _running.discard(episode_id)


def download_episode_async(episode_id: str) -> None:
    if get_episode(episode_id) is None:
        raise ValueError("Episode not found")
    threading.Thread(target=download_episode, args=(episode_id,), name="podcast-download", daemon=True).start()


def delete_episode(episode_id: str) -> bool:
    episode = get_episode(episode_id)
    if episode is None:
        return False
    _remove_file(episode.get("file") or "")
    _set_episode(episode_id, status="deleted", file="")
    return True


def episode_track(episode: dict[str, Any]) -> dict[str, Any] | None:
    """A downloaded episode shaped like an index track, for streaming."""
    path = episode_file(episode)
    if path is None:
        return None
    channel = get_channel(episode["channel_id"]) or {}
    suffix = path.suffix.lower().lstrip(".")
    return {
        "id": episode["id"],
        "path": str(path),
        "title": episode["title"],
        "artist": channel.get("title") or "Podcast",
        "album": channel.get("title") or "Podcast",
        "suffix": suffix,
        "bitrate": 0,
        "duration": episode.get("duration") or 0,
        "size": path.stat().st_size,
        "chapters": episode.get("chapters") or "",
    }


# --------------------------------------------------------------------------- radio


def list_radio() -> list[dict[str, Any]]:
    with music_index.connect() as conn:
        _ensure(conn)
        return [dict(r) for r in conn.execute("SELECT * FROM radio_stations ORDER BY name COLLATE NOCASE")]


def _check_stream_url(url: str) -> str:
    text = (url or "").strip()
    if not re.match(r"^https?://", text, re.IGNORECASE) or len(text) > 2000:
        raise ValueError("A stream address starts with http:// or https://")
    return text


def add_radio(name: str, stream_url: str, home_url: str = "") -> str:
    station_id = "rs-" + hashlib.sha1(f"{stream_url}{time.time()}".encode("utf-8")).hexdigest()[:12]
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(
            "INSERT INTO radio_stations (id, name, stream_url, home_url, added_at) VALUES (?, ?, ?, ?, ?)",
            (station_id, (name or "Station")[:200], _check_stream_url(stream_url), (home_url or "")[:2000], time.time()),
        )
    return station_id


def update_radio(station_id: str, name: str, stream_url: str, home_url: str = "") -> bool:
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        cur = conn.execute(
            "UPDATE radio_stations SET name = ?, stream_url = ?, home_url = ? WHERE id = ?",
            ((name or "Station")[:200], _check_stream_url(stream_url), (home_url or "")[:2000], station_id),
        )
    return cur.rowcount > 0


def delete_radio(station_id: str) -> bool:
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        cur = conn.execute("DELETE FROM radio_stations WHERE id = ?", (station_id,))
    return cur.rowcount > 0
