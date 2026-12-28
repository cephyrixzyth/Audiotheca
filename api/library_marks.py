"""Per-person marks on library items: star ratings, colour labels, favourites, tags,
collections and saved searches.

Marks live in the app's own data folder (beside the accounts store), never next to
the audio, so they work on read-only libraries and each signed-in person keeps
their own. Items are keyed by their canonical library path.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterable, Iterator

from api import accounts

COLORS = ("red", "orange", "yellow", "green", "blue", "purple", "gray")
MAX_TAGS = 32
MAX_TAG_LEN = 48
MAX_NAME_LEN = 80
MAX_BATCH = 2000


class MarksError(ValueError):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


_SCHEMA = """
CREATE TABLE IF NOT EXISTS marks (
    owner TEXT NOT NULL,
    path TEXT NOT NULL,
    rating INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    updated_at REAL NOT NULL,
    PRIMARY KEY (owner, path)
);
CREATE INDEX IF NOT EXISTS marks_fav ON marks(owner, favorite);
CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS collections_owner ON collections(owner);
CREATE TABLE IF NOT EXISTS collection_items (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    added_at REAL NOT NULL,
    PRIMARY KEY (collection_id, path)
);
CREATE TABLE IF NOT EXISTS saved_searches (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS searches_owner ON saved_searches(owner);
CREATE TABLE IF NOT EXISTS pinned_views (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    name TEXT NOT NULL,
    route TEXT NOT NULL,
    position REAL NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS pins_owner ON pinned_views(owner);
"""

_lock = threading.RLock()
_initialized: set[str] = set()


def db_path() -> Path:
    raw = os.environ.get("AUDIOTHECA_MARKS_DB", "").strip()
    return Path(raw) if raw else accounts.accounts_dir() / "library_marks.sqlite3"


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
        yield conn
        conn.commit()
    finally:
        conn.close()


# --------------------------------------------------------------------------- cleaning


def _clean_tags(values: Iterable[object]) -> list[str]:
    out: list[str] = []
    for value in values:
        tag = " ".join(str(value).split()).strip().lower()[:MAX_TAG_LEN]
        if tag and tag not in out:
            out.append(tag)
    return out[:MAX_TAGS]


def _clean_name(value: object, what: str) -> str:
    name = " ".join(str(value or "").split())[:MAX_NAME_LEN]
    if not name:
        raise MarksError(f"Give the {what} a name.")
    return name


def _clean_color(value: object) -> str:
    color = str(value or "").strip().lower()
    if color and color not in COLORS:
        raise MarksError(f"Colour must be one of: {', '.join(COLORS)}.")
    return color


def _clean_rating(value: object) -> int:
    try:
        rating = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise MarksError("Rating must be a whole number from 0 to 5.") from exc
    if not 0 <= rating <= 5:
        raise MarksError("Rating must be a whole number from 0 to 5.")
    return rating


def _row(row: sqlite3.Row) -> dict[str, object]:
    return {
        "path": row["path"],
        "rating": int(row["rating"]),
        "color": row["color"],
        "favorite": bool(row["favorite"]),
        "tags": json.loads(row["tags"] or "[]"),
        "updated_at": row["updated_at"],
    }


def _empty(path: str) -> dict[str, object]:
    return {"path": path, "rating": 0, "color": "", "favorite": False, "tags": [], "updated_at": None}


def _is_empty(mark: dict[str, object]) -> bool:
    return not mark["rating"] and not mark["color"] and not mark["favorite"] and not mark["tags"]


# --------------------------------------------------------------------------- marks


def get_marks(owner: str, paths: list[str]) -> dict[str, dict[str, object]]:
    """Marks for these canonical paths; unmarked paths are left out."""
    if not paths:
        return {}
    out: dict[str, dict[str, object]] = {}
    with _connect() as conn:
        for start in range(0, len(paths), 500):
            chunk = paths[start:start + 500]
            marks = ",".join("?" * len(chunk))
            for row in conn.execute(f"SELECT * FROM marks WHERE owner = ? AND path IN ({marks})", [owner, *chunk]):
                out[row["path"]] = _row(row)
    return out


def update_marks(owner: str, paths: list[str], change: dict[str, object]) -> dict[str, list[dict[str, object]]]:
    """Apply one change to many items. Returns the marks before and after, so the UI can undo."""
    if not paths:
        raise MarksError("Choose at least one item.")
    if len(paths) > MAX_BATCH:
        raise MarksError(f"Mark at most {MAX_BATCH} items at once.")
    rating = _clean_rating(change["rating"]) if "rating" in change and change["rating"] is not None else None
    color = _clean_color(change["color"]) if "color" in change and change["color"] is not None else None
    favorite = bool(change["favorite"]) if "favorite" in change and change["favorite"] is not None else None
    add_tags = _clean_tags(change.get("add_tags") or [])  # type: ignore[arg-type]
    remove_tags = set(_clean_tags(change.get("remove_tags") or []))  # type: ignore[arg-type]
    set_tags = _clean_tags(change["tags"]) if isinstance(change.get("tags"), list) else None  # type: ignore[arg-type]
    if rating is None and color is None and favorite is None and not add_tags and not remove_tags and set_tags is None:
        raise MarksError("Nothing to change.")
    unique = list(dict.fromkeys(paths))
    with _lock:
        before = get_marks(owner, unique)
        before_list = [dict(before.get(path) or _empty(path)) for path in unique]
        after_list: list[dict[str, object]] = []
        now = time.time()
        with _connect() as conn:
            for mark in before_list:
                new = dict(mark)
                if rating is not None:
                    new["rating"] = rating
                if color is not None:
                    new["color"] = color
                if favorite is not None:
                    new["favorite"] = favorite
                tags = list(set_tags) if set_tags is not None else list(mark["tags"])  # type: ignore[arg-type]
                tags = [t for t in tags if t not in remove_tags]
                tags = _clean_tags([*tags, *add_tags])
                new["tags"] = tags
                new["updated_at"] = now
                _store(conn, owner, new)
                after_list.append(new)
    return {"before": before_list, "after": after_list}


def _store(conn: sqlite3.Connection, owner: str, mark: dict[str, object]) -> None:
    if _is_empty(mark):
        conn.execute("DELETE FROM marks WHERE owner = ? AND path = ?", (owner, mark["path"]))
        return
    conn.execute(
        """INSERT INTO marks(owner, path, rating, color, favorite, tags, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(owner, path) DO UPDATE SET rating = excluded.rating, color = excluded.color,
           favorite = excluded.favorite, tags = excluded.tags, updated_at = excluded.updated_at""",
        (owner, mark["path"], int(mark["rating"]), str(mark["color"]), 1 if mark["favorite"] else 0,  # type: ignore[call-overload]
         json.dumps(mark["tags"]), mark.get("updated_at") or time.time()),
    )


def restore_marks(owner: str, marks: list[dict[str, object]]) -> int:
    """Write marks back exactly as given (the 'before' list of an update), for Undo."""
    if len(marks) > MAX_BATCH:
        raise MarksError(f"Restore at most {MAX_BATCH} items at once.")
    with _lock, _connect() as conn:
        for raw in marks:
            path = str(raw.get("path") or "")
            if not path:
                continue
            mark = {
                "path": path,
                "rating": _clean_rating(raw.get("rating") or 0),
                "color": _clean_color(raw.get("color")),
                "favorite": bool(raw.get("favorite")),
                "tags": _clean_tags(raw.get("tags") or []),  # type: ignore[arg-type]
                "updated_at": time.time(),
            }
            _store(conn, owner, mark)
    return len(marks)


def marked_page(
    owner: str,
    *,
    favorite: bool | None = None,
    min_rating: int = 0,
    color: str = "",
    tag: str = "",
    under: str = "",
    limit: int = 500,
    offset: int = 0,
) -> tuple[list[dict[str, object]], int]:
    """Items with marks matching every given filter, newest first."""
    sql = "FROM marks WHERE owner = ?"
    args: list[object] = [owner]
    if favorite:
        sql += " AND favorite = 1"
    if min_rating:
        sql += " AND rating >= ?"
        args.append(_clean_rating(min_rating))
    if color:
        sql += " AND color = ?"
        args.append(_clean_color(color))
    if under:
        # Normalize separators without making % or _ into wildcards.
        root = under.replace("\\", "/").rstrip("/")
        path_sql = "replace(path, char(92), '/')"
        if os.name == "nt":
            path_sql = f"lower({path_sql})"
            root = root.lower()
        sql += f" AND ({path_sql} = ? OR instr({path_sql}, ?) = 1)"
        args += [root, root + "/"]
    if tag.strip():
        sql += " AND EXISTS (SELECT 1 FROM json_each(marks.tags) WHERE value = ?)"
        args.append(_clean_tags([tag])[0])
    with _connect() as conn:
        conn.execute("BEGIN")
        total = conn.execute("SELECT COUNT(*) " + sql, args).fetchone()[0]
        page = "SELECT * " + sql + " ORDER BY updated_at DESC, path LIMIT ? OFFSET ?"
        rows = [_row(row) for row in conn.execute(page, [*args, max(1, min(int(limit), 5000)), max(0, offset)])]
    return rows, total


def find_marked(owner: str, **filters) -> list[dict[str, object]]:
    return marked_page(owner, **filters)[0]


def all_tags(owner: str) -> list[dict[str, object]]:
    counts: dict[str, int] = {}
    with _connect() as conn:
        for row in conn.execute("SELECT tags FROM marks WHERE owner = ? AND tags != '[]'", (owner,)):
            for tag in json.loads(row["tags"]):
                counts[tag] = counts.get(tag, 0) + 1
    return [{"tag": tag, "count": n} for tag, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]


# --------------------------------------------------------------------------- collections


def _collection_row(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, object]:
    count = conn.execute("SELECT COUNT(*) FROM collection_items WHERE collection_id = ?", (row["id"],)).fetchone()[0]
    return {"id": row["id"], "name": row["name"], "color": row["color"], "count": int(count),
            "created_at": row["created_at"], "updated_at": row["updated_at"]}


def _owned(conn: sqlite3.Connection, owner: str, collection_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM collections WHERE id = ? AND owner = ?", (collection_id, owner)).fetchone()
    if row is None:
        raise MarksError("That collection no longer exists.", status=404)
    return row


def list_collections(owner: str) -> list[dict[str, object]]:
    with _connect() as conn:
        rows = conn.execute("SELECT * FROM collections WHERE owner = ? ORDER BY name COLLATE NOCASE", (owner,)).fetchall()
        return [_collection_row(conn, row) for row in rows]


def create_collection(owner: str, name: object, color: object = "", paths: list[str] | None = None) -> dict[str, object]:
    clean = _clean_name(name, "collection")
    now = time.time()
    collection_id = uuid.uuid4().hex[:16]
    with _lock, _connect() as conn:
        if conn.execute("SELECT 1 FROM collections WHERE owner = ? AND name = ? COLLATE NOCASE", (owner, clean)).fetchone():
            raise MarksError(f"You already have a collection called “{clean}”.", status=409)
        conn.execute("INSERT INTO collections(id, owner, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                     (collection_id, owner, clean, _clean_color(color), now, now))
        for path in list(dict.fromkeys(paths or []))[:MAX_BATCH]:
            conn.execute("INSERT OR IGNORE INTO collection_items(collection_id, path, added_at) VALUES (?, ?, ?)",
                         (collection_id, path, now))
        return _collection_row(conn, _owned(conn, owner, collection_id))


def update_collection(owner: str, collection_id: str, name: object = None, color: object = None) -> dict[str, object]:
    with _lock, _connect() as conn:
        row = _owned(conn, owner, collection_id)
        new_name = _clean_name(name, "collection") if name is not None else row["name"]
        new_color = _clean_color(color) if color is not None else row["color"]
        clash = conn.execute("SELECT 1 FROM collections WHERE owner = ? AND name = ? COLLATE NOCASE AND id != ?",
                             (owner, new_name, collection_id)).fetchone()
        if clash:
            raise MarksError(f"You already have a collection called “{new_name}”.", status=409)
        conn.execute("UPDATE collections SET name = ?, color = ?, updated_at = ? WHERE id = ?",
                     (new_name, new_color, time.time(), collection_id))
        return _collection_row(conn, _owned(conn, owner, collection_id))


def delete_collection(owner: str, collection_id: str) -> dict[str, object]:
    """Delete a collection; returns its name and items so the UI can undo."""
    with _lock, _connect() as conn:
        row = _owned(conn, owner, collection_id)
        items = [r["path"] for r in conn.execute("SELECT path FROM collection_items WHERE collection_id = ? ORDER BY added_at", (collection_id,))]
        conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
        return {"name": row["name"], "color": row["color"], "paths": items}


def collection_items(owner: str, collection_id: str, limit: int = 2000) -> list[str]:
    with _connect() as conn:
        _owned(conn, owner, collection_id)
        return [r["path"] for r in conn.execute(
            "SELECT path FROM collection_items WHERE collection_id = ? ORDER BY added_at DESC LIMIT ?",
            (collection_id, max(1, min(int(limit), 10000))))]


def add_to_collection(owner: str, collection_id: str, paths: list[str]) -> dict[str, object]:
    if len(paths) > MAX_BATCH:
        raise MarksError(f"Add at most {MAX_BATCH} items at once.")
    now = time.time()
    with _lock, _connect() as conn:
        _owned(conn, owner, collection_id)
        added = 0
        for path in dict.fromkeys(paths):
            cur = conn.execute("INSERT OR IGNORE INTO collection_items(collection_id, path, added_at) VALUES (?, ?, ?)",
                               (collection_id, path, now))
            added += cur.rowcount
        conn.execute("UPDATE collections SET updated_at = ? WHERE id = ?", (now, collection_id))
        result = _collection_row(conn, _owned(conn, owner, collection_id))
        result["added"] = added
        return result


def remove_from_collection(owner: str, collection_id: str, paths: list[str]) -> dict[str, object]:
    with _lock, _connect() as conn:
        _owned(conn, owner, collection_id)
        removed = 0
        for path in dict.fromkeys(paths):
            removed += conn.execute("DELETE FROM collection_items WHERE collection_id = ? AND path = ?", (collection_id, path)).rowcount
        conn.execute("UPDATE collections SET updated_at = ? WHERE id = ?", (time.time(), collection_id))
        result = _collection_row(conn, _owned(conn, owner, collection_id))
        result["removed"] = removed
        return result


def collections_for(owner: str, paths: list[str]) -> dict[str, list[str]]:
    """Collection ids each path belongs to."""
    out: dict[str, list[str]] = {}
    if not paths:
        return out
    with _connect() as conn:
        for start in range(0, len(paths), 500):
            chunk = paths[start:start + 500]
            marks = ",".join("?" * len(chunk))
            for row in conn.execute(
                f"""SELECT i.path, i.collection_id FROM collection_items i JOIN collections c ON c.id = i.collection_id
                    WHERE c.owner = ? AND i.path IN ({marks})""", [owner, *chunk]):
                out.setdefault(row["path"], []).append(row["collection_id"])
    return out


# --------------------------------------------------------------------------- saved searches


def list_searches(owner: str) -> list[dict[str, object]]:
    with _connect() as conn:
        return [{"id": r["id"], "name": r["name"], "query": json.loads(r["query"]), "pinned": bool(r["pinned"]),
                 "created_at": r["created_at"]}
                for r in conn.execute("SELECT * FROM saved_searches WHERE owner = ? ORDER BY pinned DESC, name COLLATE NOCASE", (owner,))]


def save_search(owner: str, name: object, query: object, pinned: bool = False) -> dict[str, object]:
    clean = _clean_name(name, "search")
    if not isinstance(query, dict):
        raise MarksError("A saved search needs its filters.")
    encoded = json.dumps(query, sort_keys=True)
    if len(encoded) > 8000:
        raise MarksError("That search has too many filters to save.")
    with _lock, _connect() as conn:
        existing = conn.execute("SELECT id FROM saved_searches WHERE owner = ? AND name = ? COLLATE NOCASE", (owner, clean)).fetchone()
        search_id = existing["id"] if existing else uuid.uuid4().hex[:16]
        conn.execute(
            """INSERT INTO saved_searches(id, owner, name, query, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET query = excluded.query, pinned = excluded.pinned""",
            (search_id, owner, clean, encoded, 1 if pinned else 0, time.time()))
    return next(s for s in list_searches(owner) if s["id"] == search_id)


def delete_search(owner: str, search_id: str) -> None:
    with _lock, _connect() as conn:
        if not conn.execute("DELETE FROM saved_searches WHERE id = ? AND owner = ?", (search_id, owner)).rowcount:
            raise MarksError("That saved search no longer exists.", status=404)


# --------------------------------------------------------------------------- dashboard pins

MAX_PINS = 24


def _clean_route(value: object) -> str:
    route = str(value or "").strip()
    # An in-app location only: a path inside the workspace plus its query string.
    if not route.startswith("/") or route.startswith("//") or "\\" in route or len(route) > 600:
        raise MarksError("A pinned view needs an in-app location.")
    if any(ch in route for ch in "\r\n\t"):
        raise MarksError("A pinned view needs an in-app location.")
    return route


def list_pins(owner: str) -> list[dict[str, object]]:
    with _connect() as conn:
        return [{"id": r["id"], "name": r["name"], "route": r["route"], "created_at": r["created_at"]}
                for r in conn.execute("SELECT * FROM pinned_views WHERE owner = ? ORDER BY position, created_at", (owner,))]


def pin_view(owner: str, name: object, route: object) -> dict[str, object]:
    """Pin a view to the dashboard; pinning the same location again renames it."""
    clean_name = _clean_name(name, "pinned view")
    clean_route = _clean_route(route)
    with _lock, _connect() as conn:
        existing = conn.execute("SELECT id FROM pinned_views WHERE owner = ? AND route = ?", (owner, clean_route)).fetchone()
        if existing:
            pin_id = existing["id"]
            conn.execute("UPDATE pinned_views SET name = ? WHERE id = ?", (clean_name, pin_id))
        else:
            total = conn.execute("SELECT COUNT(*) FROM pinned_views WHERE owner = ?", (owner,)).fetchone()[0]
            if total >= MAX_PINS:
                raise MarksError(f"The dashboard holds {MAX_PINS} pinned views. Unpin one first.")
            last = conn.execute("SELECT MAX(position) FROM pinned_views WHERE owner = ?", (owner,)).fetchone()[0]
            pin_id = uuid.uuid4().hex[:16]
            now = time.time()
            conn.execute("INSERT INTO pinned_views(id, owner, name, route, position, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                         (pin_id, owner, clean_name, clean_route, (last or 0) + 1, now))
    return next(p for p in list_pins(owner) if p["id"] == pin_id)


def unpin_view(owner: str, pin_id: str) -> None:
    with _lock, _connect() as conn:
        if not conn.execute("DELETE FROM pinned_views WHERE id = ? AND owner = ?", (pin_id, owner)).rowcount:
            raise MarksError("That pinned view no longer exists.", status=404)


def move_pin(owner: str, pin_id: str, delta: int) -> list[dict[str, object]]:
    """Move a pin earlier (negative) or later (positive) on the dashboard."""
    with _lock, _connect() as conn:
        ids = [r["id"] for r in conn.execute(
            "SELECT id FROM pinned_views WHERE owner = ? ORDER BY position, created_at", (owner,))]
        if pin_id not in ids:
            raise MarksError("That pinned view no longer exists.", status=404)
        index = ids.index(pin_id)
        target = max(0, min(len(ids) - 1, index + (1 if delta > 0 else -1 if delta < 0 else 0)))
        ids.insert(target, ids.pop(index))
        for position, item in enumerate(ids):
            conn.execute("UPDATE pinned_views SET position = ? WHERE id = ?", (position, item))
    return list_pins(owner)
