"""Play counts and scrobbling to ListenBrainz and Last.fm.

Every signed-in person has their own play history (play count and last played
per file) beside their ratings. When they connect a service, listens are sent
there too:

* **ListenBrainz**: paste the user token from listenbrainz.org/settings.
* **Last.fm**: an API account (key and secret, free from last.fm/api) and a
  one-time approval in the browser; the session key it returns never expires.

A play counts once it lasted half the track or four minutes, and the track is
longer than 30 seconds (the rule both services use). Listens that cannot be
sent (offline, air-gap mode, service down) wait in a queue and are sent later,
oldest first. Tokens and keys are encrypted with the licence vault's key.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import time
import urllib.parse
from contextlib import contextmanager
from typing import Any, Callable, Iterator

from api import library_marks
from audiotheca import license_vault

LISTENBRAINZ = "https://api.listenbrainz.org/1/submit-listens"
LASTFM = "https://ws.audioscrobbler.com/2.0/"
LASTFM_AUTH = "https://www.last.fm/api/auth/"
MAX_QUEUE = 5000
Poster = Callable[[str, bytes, dict[str, str]], bytes]

_SCHEMA = """
CREATE TABLE IF NOT EXISTS plays (
    owner TEXT NOT NULL, path TEXT NOT NULL, count INTEGER NOT NULL, last_played REAL NOT NULL,
    PRIMARY KEY (owner, path)
);
CREATE TABLE IF NOT EXISTS scrobble_accounts (
    owner TEXT NOT NULL, service TEXT NOT NULL, secret TEXT NOT NULL, info TEXT NOT NULL,
    PRIMARY KEY (owner, service)
);
CREATE TABLE IF NOT EXISTS scrobble_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, service TEXT NOT NULL, listen TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT ''
);
"""
_ready: set[str] = set()


class ScrobbleError(ValueError):
    pass


def _http_post(url: str, data: bytes, headers: dict[str, str]) -> bytes:
    from urllib.request import Request

    from api.security import open_outbound_url

    with open_outbound_url(Request(url, data=data, headers=headers, method="POST"), timeout=20) as resp:
        return resp.read(1_000_000)


_post: Poster = _http_post


def set_poster(poster: Poster | None) -> None:
    global _post
    _post = poster or _http_post


@contextmanager
def _db() -> Iterator[sqlite3.Connection]:
    with library_marks._connect() as conn:  # noqa: SLF001 - same per-person database
        key = str(library_marks.db_path())
        if key not in _ready:
            conn.executescript(_SCHEMA)
            _ready.add(key)
        yield conn


def counts_as_play(duration: float | None, played: float) -> bool:
    if duration is not None and duration <= 30:
        return False
    return played >= 240 or (duration is not None and played >= duration / 2)


def _vault_key(owner: str, service: str) -> str:
    return f"scrobble:{owner}:{service}"


def connect_listenbrainz(owner: str, token: str) -> dict[str, Any]:
    token = token.strip()
    if not (20 <= len(token) <= 80) or not token.replace("-", "").isalnum():
        raise ScrobbleError("That does not look like a ListenBrainz user token")
    _save_account(owner, "listenbrainz", {"token": token}, {"connected": time.time()})
    return accounts(owner)


def lastfm_start(owner: str, api_key: str, api_secret: str) -> dict[str, Any]:
    """First Last.fm step: get a request token and the address where the person approves it."""
    if not (api_key.isalnum() and api_secret.isalnum() and len(api_key) == 32 and len(api_secret) == 32):
        raise ScrobbleError("A Last.fm API key and secret are each 32 letters and digits")
    data = _lastfm_call({"method": "auth.getToken", "api_key": api_key}, api_secret)
    token = data.get("token")
    if not token:
        raise ScrobbleError("Last.fm did not return a token")
    _save_account(owner, "lastfm_pending", {"api_key": api_key, "api_secret": api_secret, "token": token},
                  {"started": time.time()})
    return {"approve_url": f"{LASTFM_AUTH}?api_key={api_key}&token={token}"}


def lastfm_finish(owner: str) -> dict[str, Any]:
    pending = _secret(owner, "lastfm_pending")
    if not pending:
        raise ScrobbleError("Start connecting Last.fm first")
    data = _lastfm_call({"method": "auth.getSession", "api_key": pending["api_key"], "token": pending["token"]},
                        pending["api_secret"])
    session = data.get("session") or {}
    if not session.get("key"):
        raise ScrobbleError("Approve Audiotheca on the Last.fm page first, then finish")
    _save_account(owner, "lastfm", {"api_key": pending["api_key"], "api_secret": pending["api_secret"],
                                    "session": session["key"]}, {"user": session.get("name", ""),
                                                                 "connected": time.time()})
    disconnect(owner, "lastfm_pending")
    return accounts(owner)


def _lastfm_sign(params: dict[str, str], secret: str) -> str:
    text = "".join(f"{k}{params[k]}" for k in sorted(params) if k not in {"format", "callback"}) + secret
    return hashlib.md5(text.encode("utf-8")).hexdigest()  # noqa: S324 - the Last.fm API signature is MD5


def _lastfm_call(params: dict[str, str], secret: str) -> dict[str, Any]:
    from audiotheca.runtime_policy import outbound_allowed

    if not outbound_allowed():
        raise ScrobbleError("Online services are off (air-gap mode)")
    signed = {**params, "api_sig": _lastfm_sign(params, secret), "format": "json"}
    raw = _post(LASTFM, urllib.parse.urlencode(signed).encode(), {"Content-Type": "application/x-www-form-urlencoded",
                                                                  "User-Agent": "Audiotheca"})
    data = json.loads(raw or b"{}")
    if data.get("error"):
        raise ScrobbleError(f"Last.fm: {data.get('message') or data['error']}")
    return data


def _save_account(owner: str, service: str, secret: dict[str, str], info: dict[str, Any]) -> None:
    sealed = license_vault._seal(json.dumps(secret), _vault_key(owner, service))  # noqa: SLF001
    with _db() as conn:
        conn.execute("INSERT OR REPLACE INTO scrobble_accounts VALUES (?,?,?,?)",
                     (owner, service, sealed, json.dumps(info)))


def _secret(owner: str, service: str) -> dict[str, str] | None:
    with _db() as conn:
        row = conn.execute("SELECT secret FROM scrobble_accounts WHERE owner=? AND service=?", (owner, service)).fetchone()
    if not row:
        return None
    return json.loads(license_vault._open(row["secret"], _vault_key(owner, service)))  # noqa: SLF001


def accounts(owner: str) -> dict[str, Any]:
    with _db() as conn:
        rows = conn.execute("SELECT service, info FROM scrobble_accounts WHERE owner=?", (owner,)).fetchall()
        queued = conn.execute("SELECT service, COUNT(*) n, MAX(last_error) e FROM scrobble_queue WHERE owner=? "
                              "GROUP BY service", (owner,)).fetchall()
    return {"services": {r["service"]: json.loads(r["info"]) for r in rows if r["service"] != "lastfm_pending"},
            "pending_lastfm": any(r["service"] == "lastfm_pending" for r in rows),
            "queued": {r["service"]: {"count": r["n"], "last_error": r["e"]} for r in queued},
            "encryption": license_vault.crypto_available()}


def disconnect(owner: str, service: str) -> dict[str, Any]:
    with _db() as conn:
        conn.execute("DELETE FROM scrobble_accounts WHERE owner=? AND service=?", (owner, service))
        if service != "lastfm_pending":
            conn.execute("DELETE FROM scrobble_queue WHERE owner=? AND service=?", (owner, service))
    return accounts(owner)


def _track_info(path: str, meta: dict[str, Any]) -> dict[str, Any]:
    from pathlib import Path

    info = {k: str(meta.get(k) or "").strip() for k in ("artist", "title", "album", "albumartist", "tracknumber",
                                                        "musicbrainz_trackid")}
    if not info["artist"] or not info["title"]:
        try:
            from audiotheca import tag_io

            tags = tag_io.read(Path(path))
            for key in info:
                info[key] = info[key] or (tags.get(key) or [""])[0]
        except Exception:  # noqa: BLE001
            pass
    if not info["title"]:
        info["title"] = Path(path).stem
    return info


def record_play(owner: str, path: str, *, played: float, duration: float | None = None,
                started_at: float | None = None, meta: dict[str, Any] | None = None) -> dict[str, Any]:
    """Count a play and queue scrobbles. Returns whether it counted and what was sent."""
    if not counts_as_play(duration, played):
        return {"counted": False, "reason": "Too short to count as a play"}
    now = time.time()
    with _db() as conn:
        conn.execute("INSERT INTO plays VALUES (?,?,1,?) ON CONFLICT(owner, path) DO UPDATE SET count=count+1, "
                     "last_played=excluded.last_played", (owner, path, now))
        services = [r["service"] for r in conn.execute(
            "SELECT service FROM scrobble_accounts WHERE owner=? AND service IN ('listenbrainz','lastfm')", (owner,))]
    info = _track_info(path, meta or {})
    listen = {**info, "started_at": int(started_at or now - played), "duration": int(duration or 0)}
    if info["artist"] and services:
        with _db() as conn:
            for service in services:
                conn.execute("INSERT INTO scrobble_queue (owner, service, listen) VALUES (?,?,?)",
                             (owner, service, json.dumps(listen)))
            conn.execute("DELETE FROM scrobble_queue WHERE id IN (SELECT id FROM scrobble_queue WHERE owner=? ORDER BY "
                         "id DESC LIMIT -1 OFFSET ?)", (owner, MAX_QUEUE))
    sent = flush(owner) if services and info["artist"] else {}
    return {"counted": True, "scrobble": sent, "skipped": None if info["artist"] else "No artist tag to scrobble"}


def now_playing(owner: str, path: str, *, duration: float | None = None, meta: dict[str, Any] | None = None) -> dict[str, Any]:
    info = _track_info(path, meta or {})
    if not info["artist"]:
        return {}
    out = {}
    for service in ("listenbrainz", "lastfm"):
        secret = _secret(owner, service)
        if not secret:
            continue
        try:
            if service == "listenbrainz":
                _send_listenbrainz(secret, [{**info, "duration": int(duration or 0)}], playing_now=True)
            else:
                params = {"method": "track.updateNowPlaying", "artist": info["artist"], "track": info["title"],
                          "api_key": secret["api_key"], "sk": secret["session"]}
                if info["album"]:
                    params["album"] = info["album"]
                _lastfm_call(params, secret["api_secret"])
            out[service] = "ok"
        except Exception as exc:  # noqa: BLE001 - now-playing is best effort
            out[service] = str(exc)[:200]
    return out


def _send_listenbrainz(secret: dict[str, str], listens: list[dict[str, Any]], *, playing_now: bool = False) -> None:
    from audiotheca.runtime_policy import outbound_allowed

    if not outbound_allowed():
        raise ScrobbleError("Online services are off (air-gap mode)")
    payload = []
    for item in listens:
        extra = {"media_player": "Audiotheca", "submission_client": "Audiotheca"}
        if item.get("duration"):
            extra["duration"] = item["duration"]
        if item.get("musicbrainz_trackid"):
            extra["recording_mbid"] = item["musicbrainz_trackid"]
        if item.get("tracknumber"):
            extra["tracknumber"] = item["tracknumber"].split("/")[0]
        meta = {"artist_name": item["artist"], "track_name": item["title"], "additional_info": extra}
        if item.get("album"):
            meta["release_name"] = item["album"]
        entry: dict[str, Any] = {"track_metadata": meta}
        if not playing_now:
            entry["listened_at"] = item["started_at"]
        payload.append(entry)
    body = {"listen_type": "playing_now" if playing_now else ("single" if len(payload) == 1 else "import"),
            "payload": payload}
    _post(LISTENBRAINZ, json.dumps(body).encode(), {"Authorization": f"Token {secret['token']}",
                                                    "Content-Type": "application/json", "User-Agent": "Audiotheca"})


def _send_lastfm(secret: dict[str, str], listens: list[dict[str, Any]]) -> None:
    params = {"method": "track.scrobble", "api_key": secret["api_key"], "sk": secret["session"]}
    for i, item in enumerate(listens[:50]):
        params[f"artist[{i}]"] = item["artist"]
        params[f"track[{i}]"] = item["title"]
        params[f"timestamp[{i}]"] = str(item["started_at"])
        if item.get("album"):
            params[f"album[{i}]"] = item["album"]
        if item.get("albumartist"):
            params[f"albumArtist[{i}]"] = item["albumartist"]
        if item.get("duration"):
            params[f"duration[{i}]"] = str(item["duration"])
        if item.get("musicbrainz_trackid"):
            params[f"mbid[{i}]"] = item["musicbrainz_trackid"]
    _lastfm_call(params, secret["api_secret"])


def flush(owner: str) -> dict[str, Any]:
    """Send queued listens, oldest first, in batches."""
    out: dict[str, Any] = {}
    for service in ("listenbrainz", "lastfm"):
        with _db() as conn:
            rows = conn.execute("SELECT id, listen FROM scrobble_queue WHERE owner=? AND service=? ORDER BY id LIMIT 50",
                                (owner, service)).fetchall()
        if not rows:
            continue
        secret = _secret(owner, service)
        if not secret:
            continue
        listens = [json.loads(r["listen"]) for r in rows]
        ids = [r["id"] for r in rows]
        marks = ",".join("?" * len(ids))
        try:
            (_send_listenbrainz if service == "listenbrainz" else _send_lastfm)(secret, listens)
            with _db() as conn:
                conn.execute(f"DELETE FROM scrobble_queue WHERE id IN ({marks})", ids)  # noqa: S608
            out[service] = {"sent": len(ids)}
        except Exception as exc:  # noqa: BLE001 - left in the queue for the next try
            with _db() as conn:
                conn.execute(f"UPDATE scrobble_queue SET tries=tries+1, last_error=? WHERE id IN ({marks})",  # noqa: S608
                             (str(exc)[:300], *ids))
            out[service] = {"queued": len(ids), "error": str(exc)[:300]}
    return out


def history(owner: str, *, limit: int = 200, order: str = "recent") -> list[dict[str, Any]]:
    sort = "count DESC, last_played DESC" if order == "most" else "last_played DESC"
    with _db() as conn:
        rows = conn.execute(f"SELECT path, count, last_played FROM plays WHERE owner=? ORDER BY {sort} LIMIT ?",  # noqa: S608
                            (owner, limit)).fetchall()
    return [dict(r) for r in rows]


def play_counts(owner: str, paths: list[str]) -> dict[str, dict[str, Any]]:
    if not paths:
        return {}
    marks = ",".join("?" * len(paths))
    with _db() as conn:
        rows = conn.execute(f"SELECT path, count, last_played FROM plays WHERE owner=? AND path IN ({marks})",  # noqa: S608
                            (owner, *paths)).fetchall()
    return {r["path"]: {"count": r["count"], "last_played": r["last_played"]} for r in rows}
