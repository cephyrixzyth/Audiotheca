"""Sign-in for listening apps (the Subsonic / OpenSubsonic API).

Phone and desktop players sign in with a username and a password, often sent
as ``md5(password + salt)``. That scheme needs the server to know the password
itself, so players never get the account password: each person creates
*app passwords* in Audiotheca (one per player, revocable any time), and those
are what players use. An app password is stored encrypted with a key kept
next to the database; the account password stays a one-way hash.

OpenSubsonic players can use an API key instead (``apiKey=``). Only a hash of
each key is stored.

The API is off until an admin turns it on. Failed tries count towards the
same per-account and per-address pauses as the web sign-in.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from api import accounts
from audiotheca import music_index

# Username players use before any account exists (the shared workspace).
LOCAL_USERNAME = "owner"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_passwords (
    id TEXT PRIMARY KEY,
    storage_key TEXT NOT NULL,
    user_id INTEGER,
    username TEXT NOT NULL COLLATE NOCASE,
    label TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'password',
    secret_enc TEXT NOT NULL DEFAULT '',
    key_hash TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    last_used_at REAL,
    last_client TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS app_passwords_user ON app_passwords(username);
CREATE INDEX IF NOT EXISTS app_passwords_key ON app_passwords(key_hash);
"""

_lock = threading.RLock()
_ready: set[str] = set()


def _db() -> Path:
    return music_index.listen_dir() / "listen_auth.sqlite3"


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    path = _db()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        if str(path) not in _ready:
            conn.executescript(_SCHEMA)
            _ready.add(str(path))
            try:
                os.chmod(path, 0o600)
            except OSError:
                pass
        yield conn
        conn.commit()
    finally:
        conn.close()


# --------------------------------------------------------------------------- config


def _config_path() -> Path:
    return music_index.listen_dir() / "server.json"


_DEFAULTS = {
    "subsonic_enabled": False,
    "shares_enabled": False,
    "members_can_share": True,
    "share_max_days": 30,
    "dlna_enabled": False,
    "allow_transcoding": True,
}


def load_config() -> dict[str, object]:
    data = dict(_DEFAULTS)
    if os.environ.get("AUDIOTHECA_SUBSONIC", "").strip().lower() in {"1", "true", "yes", "on"}:
        data["subsonic_enabled"] = True
    try:
        saved = json.loads(_config_path().read_text(encoding="utf-8"))
        if isinstance(saved, dict):
            data.update({k: saved[k] for k in _DEFAULTS if k in saved})
    except (OSError, json.JSONDecodeError):
        pass
    return data


def save_config(values: dict[str, object]) -> dict[str, object]:
    data = load_config()
    for key, default in _DEFAULTS.items():
        if key not in values:
            continue
        if isinstance(default, bool):
            data[key] = bool(values[key])
        else:
            try:
                data[key] = max(1, min(int(values[key]), 3650))  # type: ignore[arg-type]
            except (TypeError, ValueError) as exc:
                raise ValueError(f"{key} must be a number") from exc
    path = _config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    tmp.replace(path)
    return data


def subsonic_enabled() -> bool:
    return bool(load_config().get("subsonic_enabled"))


# --------------------------------------------------------------------------- secret box


def _key_path() -> Path:
    return music_index.listen_dir() / ".app_password.key"


def _box_key() -> bytes:
    path = _key_path()
    with _lock:
        if path.is_file():
            raw = path.read_bytes()
            if len(raw) == 32:
                return raw
        path.parent.mkdir(parents=True, exist_ok=True)
        key = secrets.token_bytes(32)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(key)
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(path)
        return key


def _seal(secret: str) -> str:
    key = _box_key()
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError:
        # Without the cryptography package, mask with an HMAC keystream (still
        # unreadable without the key file next to it).
        nonce = secrets.token_bytes(16)
        data = secret.encode("utf-8")
        stream = hashlib.sha256(key + nonce).digest()
        while len(stream) < len(data):
            stream += hashlib.sha256(key + stream[-32:]).digest()
        masked = bytes(a ^ b for a, b in zip(data, stream))
        mac = hmac.new(key, nonce + masked, hashlib.sha256).digest()[:16]
        return "x1:" + base64.b64encode(nonce + mac + masked).decode("ascii")
    nonce = secrets.token_bytes(12)
    sealed = AESGCM(key).encrypt(nonce, secret.encode("utf-8"), b"audiotheca-app-password")
    return "g1:" + base64.b64encode(nonce + sealed).decode("ascii")


def _open(sealed: str) -> str | None:
    key = _box_key()
    try:
        scheme, body = sealed.split(":", 1)
        raw = base64.b64decode(body)
        if scheme == "g1":
            from cryptography.hazmat.primitives.ciphers.aead import AESGCM

            return AESGCM(key).decrypt(raw[:12], raw[12:], b"audiotheca-app-password").decode("utf-8")
        if scheme == "x1":
            nonce, mac, masked = raw[:16], raw[16:32], raw[32:]
            if not hmac.compare_digest(mac, hmac.new(key, nonce + masked, hashlib.sha256).digest()[:16]):
                return None
            stream = hashlib.sha256(key + nonce).digest()
            while len(stream) < len(masked):
                stream += hashlib.sha256(key + stream[-32:]).digest()
            return bytes(a ^ b for a, b in zip(masked, stream)).decode("utf-8")
    except Exception:  # noqa: BLE001
        return None
    return None


def _hash_key(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------- app passwords


def player_username(identity: accounts.Identity) -> str:
    return identity.username or LOCAL_USERNAME


def _readable_password() -> str:
    # Easy to type on a phone: 4 groups of 5 lowercase letters and digits (~100 bits).
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    groups = ["".join(secrets.choice(alphabet) for _ in range(5)) for _ in range(4)]
    return "-".join(groups)


def create_app_password(identity: accounts.Identity, label: str, *, kind: str = "password") -> dict[str, object]:
    if kind not in {"password", "apikey"}:
        raise ValueError("kind must be password or apikey")
    clean_label = " ".join(str(label or "").split())[:64] or ("Player" if kind == "password" else "API key")
    secret = _readable_password() if kind == "password" else "atk_" + secrets.token_urlsafe(32)
    entry_id = secrets.token_hex(8)
    with _lock, _connect() as conn:
        count = conn.execute("SELECT COUNT(*) FROM app_passwords WHERE storage_key = ?", (identity.storage_key,)).fetchone()[0]
        if count >= 50:
            raise ValueError("You already have 50 app passwords. Remove an old one first.")
        conn.execute(
            "INSERT INTO app_passwords (id, storage_key, user_id, username, label, kind, secret_enc, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                entry_id,
                identity.storage_key,
                identity.user_id,
                player_username(identity),
                clean_label,
                kind,
                _seal(secret) if kind == "password" else "",
                _hash_key(secret) if kind == "apikey" else "",
                time.time(),
            ),
        )
    return {"id": entry_id, "label": clean_label, "kind": kind, "secret": secret, "username": player_username(identity)}


def list_app_passwords(identity: accounts.Identity, *, everyone: bool = False) -> list[dict[str, object]]:
    with _connect() as conn:
        if everyone:
            rows = conn.execute("SELECT * FROM app_passwords ORDER BY created_at DESC").fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM app_passwords WHERE storage_key = ? ORDER BY created_at DESC", (identity.storage_key,)
            ).fetchall()
    return [
        {
            "id": row["id"],
            "label": row["label"],
            "kind": row["kind"],
            "username": row["username"],
            "created_at": row["created_at"],
            "last_used_at": row["last_used_at"],
            "last_client": row["last_client"],
        }
        for row in rows
    ]


def delete_app_password(identity: accounts.Identity, entry_id: str) -> bool:
    with _lock, _connect() as conn:
        if identity.is_admin:
            cur = conn.execute("DELETE FROM app_passwords WHERE id = ?", (entry_id,))
        else:
            cur = conn.execute("DELETE FROM app_passwords WHERE id = ? AND storage_key = ?", (entry_id, identity.storage_key))
    return cur.rowcount > 0


def forget_user(user_id: int) -> None:
    with _lock, _connect() as conn:
        conn.execute("DELETE FROM app_passwords WHERE user_id = ?", (user_id,))


def _identity_for(row: sqlite3.Row) -> accounts.Identity | None:
    """The account an app password belongs to, if it is still active."""
    if row["user_id"] is None:
        # Created before accounts existed; only valid while there are none, or
        # for the owner account that inherited the shared workspace.
        if not accounts.accounts_enabled():
            return accounts.LOCAL_OWNER
        owner = _owner_identity()
        return owner
    try:
        user = accounts.get_user(int(row["user_id"]))
    except accounts.AccountError:
        return None
    if user.get("disabled"):
        return None
    return accounts.Identity(
        kind="user",
        role=str(user["role"]),
        user_id=int(user["id"]),  # type: ignore[arg-type]
        username=str(user["username"]),
        display_name=str(user["display_name"]),
        owner=bool(user["owner"]),
    )


def _owner_identity() -> accounts.Identity | None:
    for user in accounts.list_users():
        if user.get("owner") and not user.get("disabled"):
            return accounts.Identity(
                kind="user",
                role=str(user["role"]),
                user_id=int(user["id"]),  # type: ignore[arg-type]
                username=str(user["username"]),
                display_name=str(user["display_name"]),
                owner=True,
            )
    return None


def _mark_used(entry_id: str, client: str) -> None:
    with _lock, _connect() as conn:
        conn.execute(
            "UPDATE app_passwords SET last_used_at = ?, last_client = ? WHERE id = ?",
            (time.time(), client[:64], entry_id),
        )


def _usernames_match(row_username: str, username: str, identity: accounts.Identity | None) -> bool:
    if not username:
        return False
    names = {row_username.casefold()}
    if identity is not None and identity.username:
        names.add(identity.username.casefold())
    return username.casefold() in names


def authenticate(
    *,
    username: str = "",
    password: str = "",
    token: str = "",
    salt: str = "",
    api_key: str = "",
    client: str = "",
) -> accounts.Identity | None:
    """Check Subsonic credentials. Returns the identity, or None."""
    if api_key:
        with _connect() as conn:
            row = conn.execute(
                "SELECT * FROM app_passwords WHERE kind = 'apikey' AND key_hash = ?", (_hash_key(api_key),)
            ).fetchone()
        if row is None:
            return None
        identity = _identity_for(row)
        if identity is not None:
            _mark_used(row["id"], client)
        return identity
    if not username:
        return None
    if password.startswith("enc:"):
        try:
            password = bytes.fromhex(password[4:]).decode("utf-8")
        except ValueError:
            return None
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM app_passwords WHERE kind = 'password'").fetchall()
    for row in rows:
        identity = _identity_for(row)
        if identity is None or not _usernames_match(row["username"], username, identity):
            continue
        secret = _open(row["secret_enc"])
        if not secret:
            continue
        if token:
            if len(salt) < 6 or len(salt) > 64:
                return None
            expected = hashlib.md5((secret + salt).encode("utf-8")).hexdigest()  # noqa: S324 — Subsonic protocol
            ok = hmac.compare_digest(expected, token.lower())
        else:
            ok = bool(password) and hmac.compare_digest(secret, password)
        if ok:
            _mark_used(row["id"], client)
            return identity
    return None
