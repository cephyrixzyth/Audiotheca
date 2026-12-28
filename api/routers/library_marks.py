"""Ratings, colour labels, favourites, tags, collections and saved searches for library items."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query, Request

from api import accounts, library_marks, security

router = APIRouter()


def _owner(request: Request) -> str:
    identity = getattr(request.state, "identity", None)
    if not isinstance(identity, accounts.Identity):
        identity = accounts.current_identity()
    return identity.storage_key


def _canonical(paths: object, *, label: str = "path") -> dict[str, str]:
    """Client path -> canonical library path. Paths outside the library are refused."""
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        raise HTTPException(status_code=400, detail="paths must be a list of strings")
    if len(paths) > library_marks.MAX_BATCH:
        raise HTTPException(status_code=400, detail=f"At most {library_marks.MAX_BATCH} paths at once")
    return {raw: str(security.assert_library_path(raw, label=label)) for raw in dict.fromkeys(paths)}


def _guard(call):  # type: ignore[no-untyped-def]
    try:
        return call()
    except library_marks.MarksError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


def _item(path: str) -> dict[str, object]:
    target = Path(path)
    try:
        is_dir = target.is_dir()
        exists = is_dir or target.is_file()
        size = target.stat().st_size if exists and not is_dir else None
    except OSError:
        exists, is_dir, size = False, False, None
    name = re.split(r"[\\/]", path.rstrip("\\/"))[-1] or path
    return {"path": path, "name": name, "exists": exists, "is_dir": is_dir, "size": size}


@router.post("/api/library/marks/lookup")
def marks_lookup(request: Request, body: dict = Body(...)) -> dict[str, object]:
    mapping = _canonical(body.get("paths", []))
    owner = _owner(request)
    marks = library_marks.get_marks(owner, list(mapping.values()))
    member = library_marks.collections_for(owner, list(mapping.values()))
    return {
        "marks": {raw: {**marks[canon], "path": raw} for raw, canon in mapping.items() if canon in marks},
        "collections": {raw: member[canon] for raw, canon in mapping.items() if canon in member},
    }


@router.patch("/api/library/marks")
def marks_update(request: Request, body: dict = Body(...)) -> dict[str, object]:
    mapping = _canonical(body.get("paths", []))
    change = {k: body[k] for k in ("rating", "color", "favorite", "tags", "add_tags", "remove_tags") if k in body}
    owner = _owner(request)
    result = _guard(lambda: library_marks.update_marks(owner, list(mapping.values()), change))
    security.audit("library_marks_update", count=len(mapping), fields=sorted(change))
    back = {canon: raw for raw, canon in mapping.items()}
    return {key: [{**m, "path": back.get(str(m["path"]), m["path"])} for m in rows] for key, rows in result.items()}


@router.put("/api/library/marks/restore")
def marks_restore(request: Request, body: dict = Body(...)) -> dict[str, object]:
    marks = body.get("marks", [])
    if not isinstance(marks, list) or not all(isinstance(m, dict) for m in marks):
        raise HTTPException(status_code=400, detail="marks must be a list of objects")
    mapping = _canonical([str(m.get("path", "")) for m in marks])
    owner = _owner(request)
    restored = _guard(lambda: library_marks.restore_marks(owner, [{**m, "path": mapping[str(m.get("path", ""))]} for m in marks]))
    return {"restored": restored}


@router.get("/api/library/marked")
def marks_find(
    request: Request,
    favorite: bool = Query(default=False),
    min_rating: int = Query(default=0, ge=0, le=5),
    color: str = Query(default=""),
    tag: str = Query(default="", max_length=64),
    under: str = Query(default=""),
    limit: int = Query(default=500, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
) -> dict[str, object]:
    root = str(security.assert_library_path(under, label="under")) if under.strip() else ""
    rows, total = _guard(lambda: library_marks.marked_page(
        _owner(request), favorite=favorite or None, min_rating=min_rating, color=color, tag=tag, under=root, limit=limit, offset=offset))
    return {"total": total, "next_offset": offset + len(rows) if offset + len(rows) < total else None,
            "items": [{**_item(str(row["path"])), "mark": row} for row in rows]}


@router.get("/api/library/tags")
def marks_tags(request: Request) -> dict[str, object]:
    return {"tags": library_marks.all_tags(_owner(request)), "colors": list(library_marks.COLORS)}


@router.get("/api/library/collections")
def collections_list(request: Request) -> dict[str, object]:
    return {"collections": library_marks.list_collections(_owner(request))}


@router.post("/api/library/collections")
def collections_create(request: Request, body: dict = Body(...)) -> dict[str, object]:
    mapping = _canonical(body.get("paths", []) or [])
    owner = _owner(request)
    return _guard(lambda: library_marks.create_collection(owner, body.get("name"), body.get("color", ""), list(mapping.values())))


@router.patch("/api/library/collections/{collection_id}")
def collections_update(request: Request, collection_id: str, body: dict = Body(...)) -> dict[str, object]:
    owner = _owner(request)
    return _guard(lambda: library_marks.update_collection(owner, collection_id, body.get("name"), body.get("color")))


@router.delete("/api/library/collections/{collection_id}")
def collections_delete(request: Request, collection_id: str) -> dict[str, object]:
    owner = _owner(request)
    return _guard(lambda: library_marks.delete_collection(owner, collection_id))


@router.get("/api/library/collections/{collection_id}/items")
def collections_items(request: Request, collection_id: str, limit: int = Query(default=2000, ge=1, le=10000)) -> dict[str, object]:
    owner = _owner(request)
    paths = _guard(lambda: library_marks.collection_items(owner, collection_id, limit))
    marks = library_marks.get_marks(owner, paths)
    return {"items": [{**_item(p), "mark": marks.get(p)} for p in paths]}


@router.post("/api/library/collections/{collection_id}/items")
def collections_add(request: Request, collection_id: str, body: dict = Body(...)) -> dict[str, object]:
    mapping = _canonical(body.get("paths", []))
    owner = _owner(request)
    return _guard(lambda: library_marks.add_to_collection(owner, collection_id, list(mapping.values())))


@router.post("/api/library/collections/{collection_id}/items/remove")
def collections_remove(request: Request, collection_id: str, body: dict = Body(...)) -> dict[str, object]:
    mapping = _canonical(body.get("paths", []))
    owner = _owner(request)
    return _guard(lambda: library_marks.remove_from_collection(owner, collection_id, list(mapping.values())))


@router.get("/api/library/searches")
def searches_list(request: Request) -> dict[str, object]:
    return {"searches": library_marks.list_searches(_owner(request))}


@router.post("/api/library/searches")
def searches_save(request: Request, body: dict = Body(...)) -> dict[str, object]:
    owner = _owner(request)
    return _guard(lambda: library_marks.save_search(owner, body.get("name"), body.get("query"), bool(body.get("pinned"))))


@router.delete("/api/library/searches/{search_id}")
def searches_delete(request: Request, search_id: str) -> dict[str, bool]:
    owner = _owner(request)
    _guard(lambda: library_marks.delete_search(owner, search_id))
    return {"ok": True}


@router.get("/api/library/pins")
def pins_list(request: Request) -> dict[str, object]:
    return {"pins": library_marks.list_pins(_owner(request))}


@router.post("/api/library/pins")
def pins_add(request: Request, body: dict = Body(...)) -> dict[str, object]:
    owner = _owner(request)
    return _guard(lambda: library_marks.pin_view(owner, body.get("name"), body.get("route")))


@router.post("/api/library/pins/{pin_id}/move")
def pins_move(request: Request, pin_id: str, body: dict = Body(...)) -> dict[str, object]:
    owner = _owner(request)
    try:
        delta = int(body.get("delta", 0))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="delta must be a number") from None
    return {"pins": _guard(lambda: library_marks.move_pin(owner, pin_id, delta))}


@router.delete("/api/library/pins/{pin_id}")
def pins_delete(request: Request, pin_id: str) -> dict[str, bool]:
    owner = _owner(request)
    _guard(lambda: library_marks.unpin_view(owner, pin_id))
    return {"ok": True}
