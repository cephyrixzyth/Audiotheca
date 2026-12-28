"""DJ mode: cue points and grids from other DJ software, and library path mapping for imports."""

from __future__ import annotations

from fastapi import APIRouter, Body, HTTPException, Query

from api import security

router = APIRouter()

MAX_RESOLVE = 20_000


@router.get("/api/dj/track-markers")
def dj_track_markers(path: str = Query(..., description="Library audio file")) -> dict[str, object]:
    """Serato hot cues, saved loops and beat grid stored in the file's tags."""
    from audiotheca.dj_interop import read_serato_markers

    target = security.assert_library_path(path, must_exist=True, label="path")
    if not target.is_file():
        raise HTTPException(status_code=400, detail="path must be a file")
    return read_serato_markers(target)


@router.post("/api/dj/resolve-paths")
def dj_resolve_paths(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Maps track locations from a rekordbox, Traktor, Serato or playlist export onto library files."""
    from audiotheca.dj_interop import resolve_foreign_paths

    raw = body.get("paths")
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        raise HTTPException(status_code=400, detail="paths must be a list of strings")
    if len(raw) > MAX_RESOLVE:
        raise HTTPException(status_code=400, detail=f"paths limited to {MAX_RESOLVE}")
    paths = list(dict.fromkeys(item[:4096] for item in raw if item.strip()))
    roots = [root for root in security.library_roots() if root.is_dir()]
    result = resolve_foreign_paths(paths, roots)
    resolved = result["resolved"]
    for key, value in list(resolved.items()):
        if value is None:
            continue
        try:
            security.assert_library_path(value, must_exist=True, label="path")
        except HTTPException:
            resolved[key] = None
            result["how"].pop(key, None)
    result["found"] = sum(1 for value in resolved.values() if value)
    return result
