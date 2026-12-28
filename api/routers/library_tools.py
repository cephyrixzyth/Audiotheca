"""Library tools: CUE sheet splitting, sample pack licences and usage."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.responses import Response

from api import security
from api.deps import require_live
from audiotheca import cue_split, pack_tools, tag_io

router = APIRouter()


def _path(raw: str | None, label: str = "path") -> Path:
    if not raw:
        raise HTTPException(status_code=400, detail=f"Choose a {label}")
    return security.assert_library_path(str(raw), must_exist=True, label=label)


def _writable(folder: Path) -> None:
    if security.path_is_read_only(folder):
        raise HTTPException(status_code=409, detail=f"{folder} is read-only. " + security.READ_ONLY_LIBRARY_HINT)


# --------------------------------------------------------------------------- CUE sheets


@router.get("/api/cue/find")
async def cue_find(folder: str = Query(...)) -> dict[str, object]:
    target = _path(folder, "folder")
    return {"sheets": await asyncio.to_thread(cue_split.find_sheets, target)}


@router.get("/api/cue/inspect")
async def cue_inspect(path: str = Query(...), gaps: str = "append") -> dict[str, object]:
    try:
        return await asyncio.to_thread(cue_split.inspect, _path(path, "file"), gaps=gaps)
    except cue_split.CueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/cue/split")
async def cue_run(body: dict = Body(...)) -> dict[str, object]:
    require_live(body, "CUE split", dry_run=False)
    sheet = _path(body.get("path"), "file")
    out_dir = security.assert_library_path(str(body["out_dir"]), label="output folder") if body.get("out_dir") else None
    _writable(out_dir or sheet.parent)
    try:
        result = await asyncio.to_thread(cue_split.split, sheet, out_dir=out_dir, fmt=str(body.get("format") or "flac"),
                                         gaps=str(body.get("gaps") or "append"),
                                         name_template=str(body.get("name_template") or "{number} {title}")[:200])
    except cue_split.CueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("cue_split", sheet=str(sheet), tracks=result["tracks"], batch=result["batch"])
    return result


@router.get("/api/cue/batches")
def cue_batches() -> dict[str, object]:
    return {"batches": tag_io.list_batches(cue_split.BATCH_FOLDER)}


@router.post("/api/cue/batches/{batch}/undo")
def cue_undo(batch: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "CUE split undo", dry_run=False)
    try:
        result = cue_split.undo(batch)
    except tag_io.TagError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("cue_split_undo", batch=batch, removed=result["removed"])
    return result


# --------------------------------------------------------------------------- sample packs


@router.get("/api/packs")
async def packs_overview(root: str = Query(...), depth: int = Query(1, ge=1, le=4),
                         usage: bool = True) -> dict[str, object]:
    return await asyncio.to_thread(pack_tools.overview, _path(root, "folder"), depth=depth, usage=usage)


@router.put("/api/packs/record")
def packs_save(body: dict = Body(...)) -> dict[str, object]:
    folder = _path(body.get("folder"), "folder")
    try:
        saved = pack_tools.save(folder, body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("pack_licence_save", folder=str(folder), licence=saved.get("licence", ""))
    return saved


@router.post("/api/packs/detect")
async def packs_detect(body: dict = Body(...)) -> dict[str, object]:
    folder = _path(body.get("folder"), "folder")
    found = await asyncio.to_thread(pack_tools.detect, folder)
    pack_tools.save_detected(folder, found)
    return found


@router.get("/api/packs/file")
def packs_file(path: str = Query(...)) -> dict[str, object]:
    return pack_tools.licence_for(_path(path, "file"))


@router.put("/api/packs/file")
def packs_file_save(body: dict = Body(...)) -> dict[str, object]:
    target = _path(body.get("path"), "file")
    try:
        return pack_tools.save_file(target, body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/packs/credits")
def packs_credits(project: str = Query(...)) -> dict[str, object]:
    try:
        return pack_tools.credits_for_project(project)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/api/packs/export")
async def packs_export(root: str = Query(...), depth: int = Query(1, ge=1, le=4)) -> Response:
    text = await asyncio.to_thread(pack_tools.export, _path(root, "folder"), depth=depth)
    return Response(text, media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="sample-packs.csv"'})


@router.post("/api/packs/move-unused")
async def packs_move_unused(body: dict = Body(...)) -> dict[str, object]:
    require_live(body, "move unused packs", dry_run=False)
    folders = [_path(f, "folder") for f in (body.get("folders") or [])][:500]
    if not folders:
        raise HTTPException(status_code=400, detail="Choose packs to move")
    holding = security.assert_library_path(str(body.get("holding") or folders[0].parent / "_Unused"),
                                           label="holding folder")
    for folder in folders + [holding.parent]:
        _writable(folder)
    result = await asyncio.to_thread(pack_tools.move_unused, folders, holding)
    security.audit("packs_move_unused", moved=result["moved"], holding=str(holding), batch=result["batch"])
    return result


@router.get("/api/packs/batches")
def packs_batches() -> dict[str, object]:
    return {"batches": tag_io.list_batches(pack_tools.TRASH_BATCHES)}


@router.post("/api/packs/batches/{batch}/undo")
def packs_undo(batch: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "move packs back", dry_run=False)
    try:
        result = pack_tools.undo_move(batch)
    except tag_io.TagError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("packs_move_undo", batch=batch, restored=result["restored"])
    return result
