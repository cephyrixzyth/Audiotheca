"""User accounts: sign-in, per-user sessions and per-user saved work.

Accounts are optional. Until the first account exists the app behaves as it
always has (one shared workspace). Once an account exists, browsers reaching
the app through the web UI must sign in, and each person gets their own saved
settings and Studio projects.

Storage lives next to the reports (``<reports>/accounts`` by default, or
``AUDIOTHECA_ACCOUNTS_DIR``):

* ``accounts.sqlite3`` holds users, sign-in sessions (only a hash of each
  session id is stored), per-user preferences and the project index.
* ``projects/<owner>/<id>.audiotheca`` holds each saved Studio project.
"""

from __future__ import annotations

import base64
import contextvars
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

from api.paths import report_dir

ROLES = ("admin", "member")
USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$")
MIN_PASSWORD_LENGTH = 8
MAX_PASSWORD_LENGTH = 256
MAX_PREFS_BYTES = 2 * 1024 * 1024
PROJECT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")

# scrypt cost: ~16 MiB of memory, a few tens of milliseconds per check.
_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1


@dataclass(frozen=True)
class Identity:
    """Who a request is from.

    ``kind`` is ``user`` for a signed-in account and ``local`` for the
    workspace owner reaching the API directly (desktop app, API token, or any
    browser while no accounts exist).
    """

    kind: str
    role: str
    user_id: int | None = None
    username: str = ""
    display_name: str = ""
    owner: bool = False

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"

    @property
    def storage_key(self) -> str:
        # The first account inherits the work that was saved before accounts existed.
        if self.kind == "local" or self.owner or self.user_id is None:
            return "local"
        return f"u{self.user_id}"


LOCAL_OWNER = Identity(kind="local", role="admin", username="", display_name="This workspace")

current_identity_var: contextvars.ContextVar[Identity | None] = contextvars.ContextVar(
    "audiotheca_identity", default=None
)


def current_identity() -> Identity:
    return current_identity_var.get() or LOCAL_OWNER


class AccountError(ValueError):
    """A request the accounts store refuses, with a message fit to show a person."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


class PermissionDenied(AccountError):
    def __init__(self, message: str = "Only an admin can do this. Ask an admin of this Audiotheca.") -> None:
        super().__init__(message, status=403)


# --------------------------------------------------------------------------- storage


def accounts_dir() -> Path:
    raw = os.environ.get("AUDIOTHECA_ACCOUNTS_DIR", "").strip()
    return Path(raw) if raw else report_dir() / "accounts"


def db_path() -> Path:
    return accounts_dir() / "accounts.sqlite3"


def projects_dir(storage_key: str) -> Path:
    if not re.fullmatch(r"local|u\d+", storage_key):
        raise AccountError("Invalid storage owner")
    return accounts_dir() / "projects" / storage_key


_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    disabled INTEGER NOT NULL DEFAULT 0,
    owner INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    last_login_at REAL
);
CREATE TABLE IF NOT EXISTS sessions (
    id_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL,
    last_seen_at REAL NOT NULL,
    client TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS prefs (
    storage_key TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    storage_key TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(storage_key);
"""

_write_lock = threading.RLock()
_initialized: set[str] = set()


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        key = str(path)
        if key not in _initialized:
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


def _now() -> float:
    return time.time()


# --------------------------------------------------------------------------- passwords


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=32
    )
    return "scrypt${}${}${}${}${}".format(
        _SCRYPT_N,
        _SCRYPT_R,
        _SCRYPT_P,
        base64.b64encode(salt).decode("ascii"),
        base64.b64encode(digest).decode("ascii"),
    )


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt_b64, digest_b64 = stored.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        got = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=int(n), r=int(r), p=int(p), dklen=len(expected)
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(got, expected)


# A real hash to check against when the username is unknown, so a failed sign-in
# takes the same time whether or not the account exists.
_DUMMY_HASH: str | None = None


def _dummy_hash() -> str:
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_urlsafe(12))
    return _DUMMY_HASH


def _check_password_rules(password: str) -> None:
    if not isinstance(password, str) or len(password) < MIN_PASSWORD_LENGTH:
        raise AccountError(f"Use a password of at least {MIN_PASSWORD_LENGTH} characters.")
    if len(password) > MAX_PASSWORD_LENGTH:
        raise AccountError("That password is too long.")


def _check_username(username: str) -> str:
    name = (username or "").strip()
    if not USERNAME_RE.match(name):
        raise AccountError(
            "Usernames are 3 to 32 characters: letters, numbers, dots, dashes or underscores, starting with a letter or number."
        )
    return name


def _clean_display_name(value: str | None, fallback: str) -> str:
    text = " ".join(str(value or "").split())[:64]
    return text or fallback


# --------------------------------------------------------------------------- users

_enabled_cache: tuple[float, bool] | None = None


def accounts_enabled() -> bool:
    """True once at least one account exists."""
    global _enabled_cache
    now = time.monotonic()
    if _enabled_cache and now - _enabled_cache[0] < 2.0:
        return _enabled_cache[1]
    if not db_path().is_file():
        enabled = False
    else:
        with _connect() as conn:
            enabled = conn.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None
    _enabled_cache = (now, enabled)
    return enabled


def _invalidate_enabled() -> None:
    global _enabled_cache
    _enabled_cache = None
    _session_cache.clear()


def login_required() -> bool:
    """Browsers coming through the web UI must sign in.

    True once an account exists, or always with ``AUDIOTHECA_REQUIRE_LOGIN=1``
    (then only the first-run setup form is reachable until an admin exists).
    """
    if os.environ.get("AUDIOTHECA_REQUIRE_LOGIN", "").strip().lower() in {"1", "true", "yes"}:
        return True
    return accounts_enabled()


def _public_user(row: sqlite3.Row) -> dict[str, object]:
    return {
        "id": int(row["id"]),
        "username": row["username"],
        "display_name": row["display_name"] or row["username"],
        "role": row["role"],
        "disabled": bool(row["disabled"]),
        "owner": bool(row["owner"]),
        "created_at": row["created_at"],
        "last_login_at": row["last_login_at"],
    }


def identity_for_row(row: sqlite3.Row) -> Identity:
    return Identity(
        kind="user",
        role=row["role"],
        user_id=int(row["id"]),
        username=row["username"],
        display_name=row["display_name"] or row["username"],
        owner=bool(row["owner"]),
    )


def identity_payload(identity: Identity) -> dict[str, object]:
    return {
        "kind": identity.kind,
        "id": identity.user_id,
        "username": identity.username,
        "display_name": identity.display_name,
        "role": identity.role,
        "owner": identity.owner,
    }


def create_user(
    username: str,
    password: str,
    *,
    role: str = "member",
    display_name: str | None = None,
    first_admin: bool = False,
) -> dict[str, object]:
    name = _check_username(username)
    _check_password_rules(password)
    if role not in ROLES:
        raise AccountError("Role must be admin or member.")
    password_hash = hash_password(password)
    with _write_lock, _connect() as conn:
        has_users = conn.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None
        if first_admin and has_users:
            raise AccountError("Accounts are already set up. Sign in instead.", status=409)
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (name,)).fetchone():
            raise AccountError("That username is taken.", status=409)
        owner = 0 if has_users else 1
        if owner:
            role = "admin"
        cur = conn.execute(
            "INSERT INTO users (username, display_name, password_hash, role, owner, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (name, _clean_display_name(display_name, name), password_hash, role, owner, _now()),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    _invalidate_enabled()
    return _public_user(row)


def seed_admin_from_env() -> None:
    """Create the first admin from AUDIOTHECA_ADMIN_USERNAME / AUDIOTHECA_ADMIN_PASSWORD."""
    username = os.environ.get("AUDIOTHECA_ADMIN_USERNAME", "").strip()
    password = os.environ.get("AUDIOTHECA_ADMIN_PASSWORD", "")
    if not username or not password or accounts_enabled():
        return
    try:
        create_user(username, password, role="admin", first_admin=True)
    except AccountError:
        return


def list_users() -> list[dict[str, object]]:
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY owner DESC, username COLLATE NOCASE").fetchall()
    return [_public_user(row) for row in rows]


def get_user(user_id: int) -> dict[str, object]:
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None:
        raise AccountError("No such user.", status=404)
    return _public_user(row)


def _active_admins(conn: sqlite3.Connection) -> int:
    return int(conn.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0").fetchone()[0])


def update_user(
    user_id: int,
    *,
    role: str | None = None,
    disabled: bool | None = None,
    display_name: str | None = None,
    password: str | None = None,
) -> dict[str, object]:
    if role is not None and role not in ROLES:
        raise AccountError("Role must be admin or member.")
    if password is not None:
        _check_password_rules(password)
    with _write_lock, _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise AccountError("No such user.", status=404)
        loses_admin = row["role"] == "admin" and not row["disabled"] and (
            (role is not None and role != "admin") or bool(disabled)
        )
        if loses_admin and _active_admins(conn) <= 1:
            raise AccountError("Keep at least one admin who can sign in.", status=409)
        if role is not None:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (role, user_id))
        if disabled is not None:
            conn.execute("UPDATE users SET disabled = ? WHERE id = ?", (1 if disabled else 0, user_id))
            if disabled:
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        if display_name is not None:
            conn.execute(
                "UPDATE users SET display_name = ? WHERE id = ?",
                (_clean_display_name(display_name, row["username"]), user_id),
            )
        if password is not None:
            conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(password), user_id))
            conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    _session_cache.clear()
    return _public_user(row)


def delete_user(user_id: int) -> None:
    with _write_lock, _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if row is None:
            raise AccountError("No such user.", status=404)
        if row["role"] == "admin" and not row["disabled"] and _active_admins(conn) <= 1:
            raise AccountError("Keep at least one admin who can sign in.", status=409)
        identity = identity_for_row(row)
        key = identity.storage_key
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        if key != "local":
            conn.execute("DELETE FROM prefs WHERE storage_key = ?", (key,))
            conn.execute("DELETE FROM projects WHERE storage_key = ?", (key,))
    if key != "local":
        folder = projects_dir(key)
        if folder.is_dir():
            for item in folder.iterdir():
                try:
                    item.unlink()
                except OSError:
                    pass
            try:
                folder.rmdir()
            except OSError:
                pass
    _invalidate_enabled()


def authenticate(username: str, password: str) -> Identity | None:
    name = (username or "").strip()
    if not name or not isinstance(password, str) or len(password) > MAX_PASSWORD_LENGTH:
        verify_password("x", _dummy_hash())
        return None
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (name,)).fetchone()
    if row is None:
        verify_password(password, _dummy_hash())
        return None
    if not verify_password(password, row["password_hash"]) or row["disabled"]:
        return None
    with _write_lock, _connect() as conn:
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (_now(), row["id"]))
    return identity_for_row(row)


def change_own_password(identity: Identity, current: str, new: str) -> None:
    if identity.user_id is None:
        raise AccountError("Sign in to an account to change its password.")
    with _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (identity.user_id,)).fetchone()
    if row is None or not verify_password(current or "", row["password_hash"]):
        raise AccountError("Your current password is not right.", status=403)
    update_user(identity.user_id, password=new)


# --------------------------------------------------------------------------- sessions


def _session_ttl() -> float:
    return max(300.0, float(os.environ.get("AUDIOTHECA_SESSION_TTL_S", str(60 * 60 * 24 * 30))))


def _hash_session(session_id: str) -> str:
    return hashlib.sha256(session_id.encode("utf-8")).hexdigest()


# id_hash -> (identity, expires_at, checked_monotonic)
_session_cache: dict[str, tuple[Identity, float, float]] = {}
_SESSION_CACHE_S = 15.0


def create_session(identity: Identity, *, client: str = "", user_agent: str = "") -> str:
    if identity.user_id is None:
        raise AccountError("Only accounts have sign-in sessions.")
    session_id = "u." + secrets.token_urlsafe(32)
    now = _now()
    with _write_lock, _connect() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, client, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (_hash_session(session_id), identity.user_id, now, now + _session_ttl(), now, client[:64], user_agent[:200]),
        )
    return session_id


def resolve_session(session_id: str | None) -> Identity | None:
    """Return the signed-in account for a session cookie, or None."""
    if not session_id or not session_id.startswith("u.") or len(session_id) > 128:
        return None
    if not db_path().is_file():
        return None
    key = _hash_session(session_id)
    mono = time.monotonic()
    cached = _session_cache.get(key)
    if cached and mono - cached[2] < _SESSION_CACHE_S and cached[1] > _now():
        return cached[0]
    with _connect() as conn:
        row = conn.execute(
            "SELECT users.*, sessions.expires_at AS session_expires FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.id_hash = ?",
            (key,),
        ).fetchone()
        if row is not None and row["session_expires"] > _now() and not row["disabled"]:
            conn.execute("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?", (_now(), key))
    if row is None or row["session_expires"] <= _now() or row["disabled"]:
        _session_cache.pop(key, None)
        return None
    identity = identity_for_row(row)
    _session_cache[key] = (identity, float(row["session_expires"]), mono)
    return identity


def end_session(session_id: str | None) -> None:
    if not session_id or not session_id.startswith("u."):
        return
    key = _hash_session(session_id)
    _session_cache.pop(key, None)
    if not db_path().is_file():
        return
    with _write_lock, _connect() as conn:
        conn.execute("DELETE FROM sessions WHERE id_hash = ?", (key,))


def end_other_sessions(identity: Identity, keep_session_id: str | None) -> int:
    if identity.user_id is None:
        return 0
    keep = _hash_session(keep_session_id) if keep_session_id else ""
    with _write_lock, _connect() as conn:
        cur = conn.execute("DELETE FROM sessions WHERE user_id = ? AND id_hash != ?", (identity.user_id, keep))
    _session_cache.clear()
    return int(cur.rowcount or 0)


# --------------------------------------------------------------------------- roles


def require_admin(identity: Identity | None = None, *, action: str = "") -> None:
    who = identity or current_identity()
    if not who.is_admin:
        what = f" ({action})" if action else ""
        raise PermissionDenied(
            f"Only an admin can make live changes to the shared library{what}. Ask an admin of this Audiotheca."
            if action
            else "Only an admin can do this. Ask an admin of this Audiotheca."
        )


# --------------------------------------------------------------------------- preferences


def read_prefs(identity: Identity) -> dict[str, object]:
    with _connect() as conn:
        row = conn.execute("SELECT data, updated_at FROM prefs WHERE storage_key = ?", (identity.storage_key,)).fetchone()
    if row is None:
        return {"values": {}, "updated_at": None}
    try:
        values = json.loads(row["data"])
    except json.JSONDecodeError:
        values = {}
    return {"values": values if isinstance(values, dict) else {}, "updated_at": row["updated_at"]}


def write_prefs(identity: Identity, values: object) -> dict[str, object]:
    if not isinstance(values, dict):
        raise AccountError("Preferences must be an object of strings.")
    clean: dict[str, str] = {}
    for key, value in values.items():
        if not isinstance(key, str) or not key.startswith("audiotheca") or len(key) > 200:
            continue
        if not isinstance(value, str):
            continue
        clean[key] = value
    data = json.dumps(clean, separators=(",", ":"))
    if len(data.encode("utf-8")) > MAX_PREFS_BYTES:
        raise AccountError("Saved settings are too large.", status=413)
    now = _now()
    with _write_lock, _connect() as conn:
        conn.execute(
            "INSERT INTO prefs (storage_key, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(storage_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            (identity.storage_key, data, now),
        )
    return {"ok": True, "updated_at": now, "count": len(clean)}


# --------------------------------------------------------------------------- projects


def max_project_bytes() -> int:
    raw = os.environ.get("AUDIOTHECA_MAX_PROJECT_MB", "2048").strip()
    try:
        mb = max(1, int(raw))
    except ValueError:
        mb = 2048
    if os.environ.get("AUDIOTHECA_DEPLOYMENT") in {"split", "all-in-one"}:
        mb = min(mb, 2048)
    return mb * 1024 * 1024


def _clean_project_name(name: str | None) -> str:
    text = " ".join(str(name or "").split())
    text = re.sub(r"[\x00-\x1f/\\]", "", text)[:120]
    return text or "Untitled project"


def _project_row(row: sqlite3.Row) -> dict[str, object]:
    return {
        "id": row["id"],
        "name": row["name"],
        "size": int(row["size"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_projects(identity: Identity) -> list[dict[str, object]]:
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM projects WHERE storage_key = ? ORDER BY updated_at DESC", (identity.storage_key,)
        ).fetchall()
    return [_project_row(row) for row in rows]


def _owned_project(conn: sqlite3.Connection, identity: Identity, project_id: str) -> sqlite3.Row:
    if not PROJECT_ID_RE.match(project_id or ""):
        raise AccountError("No such project.", status=404)
    row = conn.execute(
        "SELECT * FROM projects WHERE id = ? AND storage_key = ?", (project_id, identity.storage_key)
    ).fetchone()
    if row is None:
        raise AccountError("No such project.", status=404)
    return row


def project_file(identity: Identity, project_id: str) -> tuple[Path, dict[str, object]]:
    with _connect() as conn:
        row = _owned_project(conn, identity, project_id)
    path = projects_dir(identity.storage_key) / f"{row['id']}.audiotheca"
    if not path.is_file():
        raise AccountError("This project's file is missing.", status=404)
    return path, _project_row(row)


def save_project(identity: Identity, project_id: str | None, name: str | None, chunks: Iterator[bytes]) -> dict[str, object]:
    """Store a project file. Without an id a new project is made; with one it is replaced."""
    tmp = new_upload(identity)
    try:
        with tmp.open("xb") as handle:
            size = 0
            for chunk in chunks:
                size += len(chunk)
                if size > max_project_bytes():
                    raise AccountError("This project is larger than the upload limit.", status=413)
                handle.write(chunk)
        return publish_project(identity, project_id, name, tmp)
    finally:
        tmp.unlink(missing_ok=True)


def new_upload(identity: Identity) -> Path:
    folder = projects_dir(identity.storage_key)
    folder.mkdir(parents=True, exist_ok=True)
    # Backups ignore .partial files. A disconnected upload is never a project.
    return folder / f".upload-{secrets.token_hex(16)}.partial"


@contextmanager
def _publish_with_index(tmp: Path, target: Path) -> Iterator[sqlite3.Connection]:
    """Keep the previous bytes until the metadata commit has succeeded."""
    previous = tmp.with_suffix(".previous.partial")
    published = False
    try:
        with _connect() as conn:
            yield conn
            if target.is_file():
                try:
                    os.link(target, previous)
                except OSError:
                    # Filesystems such as FAT cannot hard-link the old version.
                    shutil.copyfile(target, previous)
            os.replace(tmp, target)
            published = True
    except BaseException:
        if published:
            if previous.exists():
                os.replace(previous, target)
            else:
                target.unlink(missing_ok=True)
        else:
            previous.unlink(missing_ok=True)
        raise
    else:
        previous.unlink(missing_ok=True)


def publish_project(identity: Identity, project_id: str | None, name: str | None, tmp: Path) -> dict[str, object]:
    """Publish only a complete, closed upload from this account's project directory."""
    folder = projects_dir(identity.storage_key)
    if tmp.parent != folder or not tmp.name.startswith(".upload-"):
        raise AccountError("Invalid upload location.")
    size = tmp.stat().st_size
    if size > max_project_bytes():
        raise AccountError("This project is larger than the upload limit.", status=413)
    if size == 0:
        raise AccountError("The project file is empty.")
    now = _now()
    if project_id and not PROJECT_ID_RE.fullmatch(project_id):
        raise AccountError("No such project.", status=404)
    pid = project_id or secrets.token_urlsafe(12)
    with _write_lock, _publish_with_index(tmp, folder / f"{pid}.audiotheca") as conn:
        if project_id:
            row = _owned_project(conn, identity, project_id)
            final_name = _clean_project_name(name) if name else row["name"]
            conn.execute(
                "UPDATE projects SET name = ?, size = ?, updated_at = ? WHERE id = ?",
                (final_name, size, now, row["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO projects (id, storage_key, name, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (pid, identity.storage_key, _clean_project_name(name), size, now, now),
            )
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (pid,)).fetchone()
    return _project_row(row)


def rename_project(identity: Identity, project_id: str, name: str) -> dict[str, object]:
    with _write_lock, _connect() as conn:
        row = _owned_project(conn, identity, project_id)
        conn.execute("UPDATE projects SET name = ? WHERE id = ?", (_clean_project_name(name), row["id"]))
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (row["id"],)).fetchone()
    return _project_row(row)


def delete_project(identity: Identity, project_id: str) -> None:
    with _write_lock, _connect() as conn:
        row = _owned_project(conn, identity, project_id)
        conn.execute("DELETE FROM projects WHERE id = ?", (row["id"],))
    path = projects_dir(identity.storage_key) / f"{row['id']}.audiotheca"
    try:
        path.unlink()
    except OSError:
        pass


def _main(argv: list[str]) -> int:
    """``python -m api.accounts set-password <username>`` / ``list``: recovery from a shell."""
    import getpass
    import sys

    if len(argv) >= 1 and argv[0] == "list":
        for user in list_users():
            flags = [str(user["role"])] + (["blocked"] if user["disabled"] else [])
            print(f"{user['username']}\t{', '.join(flags)}")
        return 0
    if len(argv) == 2 and argv[0] == "set-password":
        with _connect() as conn:
            row = conn.execute("SELECT id FROM users WHERE username = ?", (argv[1],)).fetchone()
        if row is None:
            print(f"No account named {argv[1]!r}.", file=sys.stderr)
            return 1
        password = getpass.getpass("New password: ")
        if password != getpass.getpass("Again: "):
            print("The passwords don't match.", file=sys.stderr)
            return 1
        try:
            update_user(int(row["id"]), password=password, disabled=False)
        except AccountError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        print(f"Password set for {argv[1]}; it can sign in again.")
        return 0
    print("Usage: python -m api.accounts list | set-password <username>", file=sys.stderr)
    return 2


if __name__ == "__main__":
    import sys

    raise SystemExit(_main(sys.argv[1:]))
