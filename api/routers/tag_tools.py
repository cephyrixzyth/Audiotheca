"""Tag tools: album lookup, rename by tags, and tempo, key, chord and section analysis."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query

from api import security
from api.deps import require_live
from audiotheca import music_analysis, tag_io, tag_lookup, tag_rename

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


# --------------------------------------------------------------------------- rename by tags


def _rename_args(body: dict) -> dict[str, object]:
    dest = body.get("destination")
    return {"destination": security.assert_library_path(str(dest), label="destination") if dest else None,
            "recursive": body.get("recursive", True) is not False, "analyse": bool(body.get("analyse")),
            "spaces": str(body.get("spaces") if body.get("spaces") is not None else " "),
            "case": body.get("case") if body.get("case") in {"keep", "lower", "title"} else "keep"}


def _rename_targets(body: dict) -> list[Path]:
    paths = body.get("paths") or []
    if not isinstance(paths, list) or not paths:
        raise HTTPException(status_code=400, detail="Choose files or folders to rename")
    if len(paths) > 5000:
        raise HTTPException(status_code=400, detail="Choose at most 5,000 files or folders at once.")
    return [security.assert_library_path(str(p), must_exist=True, label="path") for p in paths]


@router.get("/api/tag-rename/presets")
def rename_presets() -> dict[str, object]:
    return {"presets": tag_rename.PRESETS, "fields": list(tag_rename.FIELDS)}


@router.post("/api/tag-rename/plan")
async def rename_plan(body: dict = Body(...)) -> dict[str, object]:
    targets = _rename_targets(body)
    try:
        result = await asyncio.to_thread(tag_rename.plan, targets, str(body.get("template") or ""), **_rename_args(body))
    except tag_rename.RenameError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    limit = int(body.get("limit") or 500)
    return {**result, "rows": result["rows"][:limit], "total": len(result["rows"])}


@router.post("/api/tag-rename/apply")
async def rename_apply(body: dict = Body(...)) -> dict[str, object]:
    require_live(body, "rename", dry_run=False)
    targets = _rename_targets(body)
    args = _rename_args(body)
    for target in targets + ([args["destination"]] if args["destination"] else []):
        if security.path_is_read_only(target if target.is_dir() else target.parent):
            raise HTTPException(status_code=409, detail=f"{target} is read-only. " + security.READ_ONLY_LIBRARY_HINT)
    try:
        planned = await asyncio.to_thread(tag_rename.plan, targets, str(body.get("template") or ""), **args)
    except tag_rename.RenameError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    skip = set(body.get("skip_paths") or [])
    planned["rows"] = [r for r in planned["rows"] if r["path"] not in skip]
    for row in planned["rows"]:
        if row["status"] == "ok":
            security.assert_library_path(row["target"], label="target")
    result = await asyncio.to_thread(tag_rename.apply, planned)
    security.audit("tag_rename_apply", template=planned["template"], moved=result["moved"], batch=result["batch"])
    return {**result, "summary": planned["summary"]}


@router.get("/api/tag-rename/batches")
def rename_batches() -> dict[str, object]:
    return {"batches": tag_io.list_batches(tag_rename.BATCH_FOLDER)}


@router.post("/api/tag-rename/batches/{batch}/undo")
async def rename_undo(batch: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "rename undo", dry_run=False)
    try:
        result = await asyncio.to_thread(tag_rename.undo, batch)
    except tag_io.TagError as exc:
        raise _fail(exc) from exc
    security.audit("tag_rename_undo", batch=batch, restored=result["restored"])
    return result


# --------------------------------------------------------------------------- musical analysis


@router.get("/api/music-analysis/file")
async def analysis_file(path: str = Query(...), refresh: bool = False) -> dict[str, object]:
    target = security.assert_library_path(path, must_exist=True, label="file")
    try:
        return await asyncio.to_thread(music_analysis.cached, target, refresh=refresh)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Could not analyse this file: {exc}") from exc


@router.post("/api/music-analysis/jobs")
def analysis_start(body: dict = Body(...)) -> dict[str, object]:
    targets = _rename_targets(body)
    write = bool(body.get("write_tags"))
    if write:
        require_live(body, "tempo and key tag write", dry_run=False)
    job = music_analysis.start_batch(targets, write_tags=write, refresh=bool(body.get("refresh")))
    security.audit("music_analysis_start", files=job["total"], write_tags=write)
    return job


@router.get("/api/music-analysis/jobs/{job_id}")
def analysis_job(job_id: str) -> dict[str, object]:
    job = music_analysis.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="No such job")
    return job


@router.post("/api/music-analysis/jobs/{job_id}/cancel")
def analysis_cancel(job_id: str) -> dict[str, object]:
    return {"cancelled": music_analysis.cancel(job_id)}
