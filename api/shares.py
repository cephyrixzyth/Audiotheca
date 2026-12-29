"""Public share links for songs, albums and playlists.

A share is a long random link that plays the shared songs in a browser with
no sign-in. Each one can expire, can need a password, can allow or refuse
downloads and can be cut off at a number of plays. Only the shared songs are
reachable through it, never the rest of the library.

Shares are off until an admin turns them on (Listen settings). Members may
make shares too unless the admin turns that off.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
from typing import Any

from api import accounts
from audiotheca import music_index

_SCHEMA = """
CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    storage_key TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL DEFAULT '',
    track_ids TEXT NOT NULL,
    created_at REAL NOT NULL,
    expires_at REAL,
    last_visited_at REAL,
    visit_count INTEGER NOT NULL DEFAULT 0,
    max_visits INTEGER,
    allow_download INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT NOT NULL DEFAULT ''
);
"""

_ready: set[str] = set()


def _ensure(conn) -> None:  # noqa: ANN001
    key = str(music_index.db_path())
    if key not in _ready:
        conn.executescript(_SCHEMA)
        _ready.add(key)


def _resolve_tracks(item_ids: list[str], storage_key: str) -> tuple[str, str, list[str], str]:
    """Turn shared item ids into (kind, item_id, track ids, default description)."""
    tracks: list[str] = []
    kind = "songs"
    item_id = ""
    title = ""
    for raw in item_ids:
        kind_of = music_index.item_kind(raw)
        if kind_of == "track":
            track = music_index.get_track(raw)
            if track:
                tracks.append(raw)
                title = title or f"{track['title']} by {track['artist']}"
        elif kind_of == "album":
            album = music_index.get_album(raw)
            if album:
                tracks.extend(track["id"] for track in music_index.album_tracks(raw))
                kind, item_id = "album", raw
                title = title or f"{album['name']} by {album['artist']}"
        elif kind_of == "playlist":
            found = music_index.get_playlist(raw, storage_key)
            if found:
                playlist, entries = found
                tracks.extend(track["id"] for track in entries)
                kind, item_id = "playlist", raw
                title = title or playlist["name"]
        elif kind_of == "dir":
            _subdirs, entries = music_index.dir_children(raw)
            tracks.extend(track["id"] for track in entries)
            folder = music_index.get_dir(raw)
            kind, item_id = "album", raw
            title = title or (folder["name"] if folder else "Folder")
    if len(item_ids) > 1:
        kind, item_id = "songs", ""
    seen: set[str] = set()
    unique = [t for t in tracks if not (t in seen or seen.add(t))]
    return kind, item_id, unique[:2000], title or "Shared music"


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return salt.hex() + "$" + digest.hex()


def _check_password(password: str, stored: str) -> bool:
    try:
        salt_hex, digest_hex = stored.split("$")
        got = hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt_hex), n=2**14, r=8, p=1, dklen=32)
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(got.hex(), digest_hex)


def create_share(
    identity: accounts.Identity,
    item_ids: list[str],
    *,
    description: str = "",
    expires_at: float | None = None,
    max_days: int = 30,
    allow_download: bool = False,
    password: str = "",
    max_visits: int | None = None,
) -> dict[str, Any]:
    kind, item_id, track_ids, title = _resolve_tracks([str(i) for i in item_ids if i], identity.storage_key)
    if not track_ids:
        raise ValueError("Nothing to share: those songs were not found.")
    now = time.time()
    limit = now + max(1, max_days) * 86400
    expiry = float(expires_at) if expires_at else limit
    if expiry <= now:
        raise ValueError("Pick an expiry date in the future.")
    expiry = min(expiry, limit)
    share_id = "sh-" + secrets.token_hex(8)
    token = secrets.token_urlsafe(18)
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(
            """INSERT INTO shares (id, token, storage_key, username, description, kind, item_id, track_ids, created_at,
                expires_at, max_visits, allow_download, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                share_id,
                token,
                identity.storage_key,
                identity.username or "owner",
                (description or title)[:500],
                kind,
                item_id,
                json.dumps(track_ids),
                now,
                expiry,
                max_visits if max_visits and max_visits > 0 else None,
                1 if allow_download else 0,
                _hash_password(password) if password else "",
            ),
        )
    return get_share(share_id) or {}


def _public(row: Any) -> dict[str, Any]:
    data = dict(row)
    data["track_ids"] = json.loads(data["track_ids"])
    data["has_password"] = bool(data.pop("password_hash", ""))
    data["expired"] = bool(data["expires_at"] and data["expires_at"] <= time.time()) or bool(
        data["max_visits"] and data["visit_count"] >= data["max_visits"]
    )
    return data


def get_share(share_id: str) -> dict[str, Any] | None:
    with music_index.connect() as conn:
        _ensure(conn)
        row = conn.execute("SELECT * FROM shares WHERE id = ?", (share_id,)).fetchone()
    return _public(row) if row else None


def list_shares(identity: accounts.Identity, *, everyone: bool = False) -> list[dict[str, Any]]:
    with music_index.connect() as conn:
        _ensure(conn)
        if everyone:
            rows = conn.execute("SELECT * FROM shares ORDER BY created_at DESC").fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM shares WHERE storage_key = ? ORDER BY created_at DESC", (identity.storage_key,)
            ).fetchall()
    return [_public(row) for row in rows]


def update_share(identity: accounts.Identity, share_id: str, *, description: str | None = None,
                 expires_at: float | None = None, allow_download: bool | None = None, max_days: int = 30) -> bool:
    share = get_share(share_id)
    if share is None or (share["storage_key"] != identity.storage_key and not identity.is_admin):
        return False
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        if description is not None:
            conn.execute("UPDATE shares SET description = ? WHERE id = ?", (description[:500], share_id))
        if expires_at is not None:
            limit = time.time() + max(1, max_days) * 86400
            conn.execute("UPDATE shares SET expires_at = ? WHERE id = ?", (min(float(expires_at), limit), share_id))
        if allow_download is not None:
            conn.execute("UPDATE shares SET allow_download = ? WHERE id = ?", (1 if allow_download else 0, share_id))
    return True


def delete_share(identity: accounts.Identity, share_id: str) -> bool:
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        if identity.is_admin:
            cur = conn.execute("DELETE FROM shares WHERE id = ?", (share_id,))
        else:
            cur = conn.execute("DELETE FROM shares WHERE id = ? AND storage_key = ?", (share_id, identity.storage_key))
    return cur.rowcount > 0


def open_share(token: str) -> dict[str, Any] | None:
    """The share for a public token, or None when it does not exist or has run out."""
    if not token or len(token) > 64:
        return None
    with music_index.connect() as conn:
        _ensure(conn)
        row = conn.execute("SELECT * FROM shares WHERE token = ?", (token,)).fetchone()
    if row is None:
        return None
    share = _public(row)
    share["password_hash"] = row["password_hash"]
    if share["expired"]:
        return None
    return share


def check_share_password(share: dict[str, Any], password: str) -> bool:
    stored = share.get("password_hash") or ""
    if not stored:
        return True
    return bool(password) and _check_password(password, stored)


def unlock_cookie(share: dict[str, Any]) -> str:
    """A value proving the visitor typed the password (bound to this share)."""
    key = (share.get("password_hash") or "") + share["token"]
    return hmac.new(key.encode("utf-8"), b"share-unlocked", hashlib.sha256).hexdigest()[:32]


def record_visit(share_id: str) -> None:
    with music_index._write_lock, music_index.connect() as conn:
        _ensure(conn)
        conn.execute(
            "UPDATE shares SET visit_count = visit_count + 1, last_visited_at = ? WHERE id = ?", (time.time(), share_id)
        )
