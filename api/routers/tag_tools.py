"""Tag tools: find an album online and write its tags and cover, with review and undo."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query

from api import security
from api.deps import require_live
from audiotheca import tag_io, tag_lookup

router = APIRouter()


def _folder(raw: str | None) -> Path:
    if not raw:
        raise HTTPException(status_code=400, detail="Choose a folder")
    path = security.assert_library_path(raw, must_exist=True, label="folder")
    if not path.is_dir():
        raise HTTPException(status_code=400, detail="Choose a folder, not a file")
    return path


def _fail(exc: Exception) -> HTTPException:
    return HTTPException(status_code=400 if isinstance(exc, (tag_lookup.LookupError_, tag_io.TagError)) else 500,
                         detail=str(exc))


@router.get("/api/tag-lookup/settings")
def lookup_settings() -> dict[str, object]:
    return tag_lookup.settings_status()


@router.put("/api/tag-lookup/settings")
def lookup_save_settings(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role()
    try:
        result = tag_lookup.save_settings(body)
    except tag_lookup.LookupError_ as exc:
        raise _fail(exc) from exc
    security.audit("tag_lookup_settings", discogs=result["discogs"])
    return result


@router.get("/api/tag-lookup/folder")
async def lookup_folder(folder: str = Query(...)) -> dict[str, object]:
    return await asyncio.to_thread(tag_lookup.describe_folder, _folder(folder))


@router.post("/api/tag-lookup/search")
async def lookup_search(body: dict = Body(...)) -> dict[str, object]:
    sources = tuple(s for s in (body.get("sources") or ["musicbrainz"]) if s in {"musicbrainz", "discogs"})
    try:
        if body.get("fingerprint_path"):
            path = security.assert_library_path(str(body["fingerprint_path"]), must_exist=True, label="file")
            return await asyncio.to_thread(tag_lookup.from_acoustid, path)
        return await asyncio.to_thread(
            tag_lookup.search, artist=str(body.get("artist") or "")[:200], album=str(body.get("album") or "")[:200],
            barcode=str(body.get("barcode") or "")[:40], catno=str(body.get("catno") or "")[:60],
            sources=sources or ("musicbrainz",))
    except tag_lookup.LookupError_ as exc:
        raise _fail(exc) from exc


def _plan_args(body: dict) -> dict[str, object]:
    overrides = body.get("pairs") or {}
    if not isinstance(overrides, dict):
        raise HTTPException(status_code=400, detail="pairs must map a file to a track number")
    cover = body.get("cover") or "embed"
    if cover not in {"embed", "file", "both", "none"}:
        raise HTTPException(status_code=400, detail="cover must be embed, file, both or none")
    return {"fields": body.get("fields") or None, "keep_existing": bool(body.get("keep_existing")), "cover": cover,
            "pairs_override": {str(k): int(v) for k, v in overrides.items()}}


@router.post("/api/tag-lookup/plan")
async def lookup_plan(body: dict = Body(...)) -> dict[str, object]:
    folder = _folder(body.get("folder"))
    try:
        return await asyncio.to_thread(tag_lookup.plan, folder, str(body.get("source") or ""),
                                       str(body.get("release_id") or ""), **_plan_args(body))
    except tag_lookup.LookupError_ as exc:
        raise _fail(exc) from exc


@router.post("/api/tag-lookup/apply")
async def lookup_apply(body: dict = Body(...)) -> dict[str, object]:
    require_live(body, "tag write", dry_run=False)
    folder = _folder(body.get("folder"))
    if security.path_is_read_only(folder):
        raise HTTPException(status_code=409, detail=f"{folder} is read-only, so tags cannot be written. "
                            + security.READ_ONLY_LIBRARY_HINT)
    try:
        planned = await asyncio.to_thread(tag_lookup.plan, folder, str(body.get("source") or ""),
                                          str(body.get("release_id") or ""), **_plan_args(body))
        skip = set(body.get("skip_paths") or [])
        planned["rows"] = [r for r in planned["rows"] if r["path"] not in skip]
        result = await asyncio.to_thread(tag_lookup.apply, planned, min_score=float(body.get("min_score") or 0))
    except (tag_lookup.LookupError_, tag_io.TagError) as exc:
        raise _fail(exc) from exc
    security.audit("tag_lookup_apply", folder=str(folder), source=body.get("source"), release=body.get("release_id"),
                   written=result["written"], batch=result["batch"])
    return result


@router.get("/api/tag-lookup/batches")
def lookup_batches() -> dict[str, object]:
    return {"batches": tag_io.list_batches(tag_lookup.BATCH_FOLDER)}


@router.post("/api/tag-lookup/batches/{batch}/undo")
async def lookup_undo(batch: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "tag undo", dry_run=False)
    try:
        result = await asyncio.to_thread(tag_lookup.undo, batch)
    except tag_io.TagError as exc:
        raise _fail(exc) from exc
    security.audit("tag_lookup_undo", batch=batch, restored=result["restored"])
    return result
