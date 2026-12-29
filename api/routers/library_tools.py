"""Library tools: CUE splitting, pack licences and usage, notes and markers, MIDI and preset libraries."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import Response

from api import library_notes, security
from api.deps import require_live
from audiotheca import cue_split, midi_library, pack_tools, preset_library, tag_io, ucs_editor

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


# --------------------------------------------------------------------------- notes and markers


def _owner(request: Request) -> str:
    from api.routers.library_marks import _owner as marks_owner

    return marks_owner(request)


def _file_key(raw: str | None) -> str:
    if not raw:
        raise HTTPException(status_code=400, detail="Choose a file")
    return str(security.assert_library_path(str(raw), label="path"))


def _notes_guard(call):  # type: ignore[no-untyped-def]
    try:
        return call()
    except library_notes.NotesError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/library/notes")
def notes_get(request: Request, path: str = Query(...)) -> dict[str, object]:
    key = _file_key(path)
    owner = _owner(request)
    in_file = library_notes.read_wav_markers(Path(key)) if Path(key).is_file() else []
    return {**library_notes.get_note(owner, key), "markers": library_notes.markers(owner, key), "file_markers": in_file}


@router.put("/api/library/notes")
def notes_put(request: Request, body: dict = Body(...)) -> dict[str, object]:
    key = _file_key(body.get("path"))
    return _notes_guard(lambda: library_notes.set_note(_owner(request), key, str(body.get("text") or "")))


@router.post("/api/library/notes/lookup")
def notes_lookup(request: Request, body: dict = Body(...)) -> dict[str, object]:
    paths = [str(p) for p in (body.get("paths") or [])][:2000]
    return {"items": library_notes.noted_paths(_owner(request), paths)}


@router.get("/api/library/notes/search")
def notes_search(request: Request, q: str = Query(..., min_length=1)) -> dict[str, object]:
    return {"results": library_notes.search_notes(_owner(request), q)}


@router.post("/api/library/markers")
def markers_save(request: Request, body: dict = Body(...)) -> dict[str, object]:
    key = _file_key(body.get("path"))
    return _notes_guard(lambda: library_notes.save_marker(_owner(request), key, body))


@router.delete("/api/library/markers/{marker_id}")
def markers_delete(request: Request, marker_id: str, path: str = Query(...)) -> dict[str, object]:
    return {"deleted": library_notes.delete_marker(_owner(request), _file_key(path), marker_id)}


@router.post("/api/library/markers/import")
def markers_import(request: Request, body: dict = Body(...)) -> dict[str, object]:
    key = _file_key(body.get("path"))
    source = body.get("source") or "file"
    if source == "file":
        items = library_notes.read_wav_markers(Path(key))
    elif source == "audacity":
        items = library_notes.parse_audacity_labels(str(body.get("text") or "")[:2_000_000])
    else:
        raise HTTPException(status_code=400, detail="source must be file or audacity")
    added = _notes_guard(lambda: library_notes.import_markers(_owner(request), key, items,
                                                               replace=bool(body.get("replace"))))
    return {"added": added, "found": len(items)}


@router.get("/api/library/markers/export")
def markers_export(request: Request, path: str = Query(...), format: str = "csv") -> Response:  # noqa: A002
    key = _file_key(path)
    items = library_notes.markers(_owner(request), key)
    text, media, ext = _notes_guard(lambda: library_notes.export_markers(items, format, name=Path(key).name))
    return Response(text, media_type=media,
                    headers={"Content-Disposition": f'attachment; filename="{Path(key).stem[:80]} markers.{ext}"'})


# --------------------------------------------------------------------------- MIDI and preset libraries


@router.post("/api/midi-library/index")
async def midi_index(body: dict = Body(...)) -> dict[str, object]:
    return await asyncio.to_thread(midi_library.index, _path(body.get("root"), "folder"))


@router.get("/api/midi-library")
def midi_search(root: str = Query(...), q: str = "", kind: str = "", key: str = "",
                bpm_min: float | None = None, bpm_max: float | None = None, bars: float | None = None,
                limit: int = Query(500, ge=1, le=2000), offset: int = Query(0, ge=0)) -> dict[str, object]:
    return midi_library.search(_path(root, "folder"), text=q, kind=kind, key=key, bpm_min=bpm_min, bpm_max=bpm_max,
                               bars=bars, limit=limit, offset=offset)


@router.get("/api/midi-library/file")
def midi_file(path: str = Query(...)) -> dict[str, object]:
    target = _path(path, "file")
    try:
        return {**midi_library.describe(target), **midi_library.notes(target)}
    except midi_library.MidiError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/preset-library/index")
async def preset_index(body: dict = Body(...)) -> dict[str, object]:
    return await asyncio.to_thread(preset_library.index, _path(body.get("root"), "folder"))


@router.get("/api/preset-library")
def preset_browse(root: str = Query(...), plugin: str = "", q: str = "", format: str = "",  # noqa: A002
                  limit: int = Query(500, ge=1, le=2000), offset: int = Query(0, ge=0)) -> dict[str, object]:
    return preset_library.browse(_path(root, "folder"), plugin=plugin, text=q, fmt=format, limit=limit, offset=offset)


# --------------------------------------------------------------------------- UCS batch editor


@router.post("/api/ucs/read")
def ucs_read(body: dict = Body(...)) -> dict[str, object]:
    paths = [str(p) for p in security.assert_library_paths([str(p) for p in (body.get("paths") or [])][:2000],
                                                             must_exist=True, label="path")]
    rows = ucs_editor.read_rows(paths)
    if body.get("suggest"):
        root = security.assert_library_path(str(body["root"]), label="folder") if body.get("root") else None
        hints = ucs_editor.suggest(paths, root)
        for row in rows:
            row["suggestions"] = hints.get(row["path"], [])
    return {"rows": rows, "categories_loaded": len(ucs_editor.load_categories())}


@router.get("/api/ucs/categories")
def ucs_categories() -> dict[str, object]:
    return {"categories": ucs_editor.load_categories()}


@router.put("/api/ucs/categories")
def ucs_categories_import(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role()
    try:
        result = ucs_editor.import_categories(str(body.get("csv") or "")[:5_000_000])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("ucs_categories_import", categories=result["categories"])
    return result
