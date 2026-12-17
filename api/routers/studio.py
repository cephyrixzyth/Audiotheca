"""Studio: save bounced mixes and stems into the library.

The browser renders and encodes the bounce, then posts the file bytes here.
The file is written as a new file inside a library root and never replaces an
existing one: a name that is taken gets a " (2)", " (3)" … suffix.
"""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query, Request

from api import security

router = APIRouter()

BOUNCE_FOLDER = "Studio Bounces"
BOUNCE_EXTENSIONS = frozenset({".wav", ".flac", ".zip", ".mid"})
MAX_BOUNCE_BYTES = 2 * 1024 * 1024 * 1024
_UNSAFE = re.compile(r'[\x00-\x1f<>:"/\\|?*]')


def _clean_name(raw: str) -> str:
    name = _UNSAFE.sub("_", raw.strip()).strip(" .")
    if not name or name in {".", ".."}:
        raise HTTPException(status_code=400, detail="A file name is required")
    stem, dot, ext = name.rpartition(".")
    if not dot or "." + ext.lower() not in BOUNCE_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Only WAV, FLAC, MIDI or ZIP bounces can be saved")
    return stem[:150].rstrip(" .") + "." + ext.lower()


def _free_path(folder: Path, name: str) -> Path:
    stem, ext = name.rsplit(".", 1)
    candidate = folder / name
    n = 2
    while candidate.exists() or candidate.is_symlink():
        candidate = folder / f"{stem} ({n}).{ext}"
        n += 1
        if n > 10000:
            raise HTTPException(status_code=409, detail="Too many files with this name")
    return candidate


@router.post("/api/studio/bounces")
async def save_bounce(
    request: Request,
    name: str = Query(..., max_length=255),
    folder: str = Query(default="", max_length=4096),
) -> dict[str, object]:
    """Writes the request body as a new file in a library folder."""
    clean = _clean_name(name)
    if folder.strip():
        target_dir = security.assert_library_path(folder, label="folder")
    else:
        roots = security.library_roots()
        if not roots:
            raise HTTPException(status_code=400, detail="No library root is configured")
        target_dir = security.assert_library_path(str(roots[0] / BOUNCE_FOLDER), label="folder")
    existing = target_dir
    while not existing.exists() and existing.parent != existing:
        existing = existing.parent
    if security.path_is_read_only(existing):
        raise HTTPException(
            status_code=409,
            detail=f"The library folder {existing} is read-only, so the bounce cannot be saved there. "
            + security.READ_ONLY_LIBRARY_HINT,
        )
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_BOUNCE_BYTES:
        raise HTTPException(status_code=413, detail="Bounce is larger than 2 GB")
    if target_dir.exists() and not target_dir.is_dir():
        raise HTTPException(status_code=400, detail="folder is not a directory")
    try:
        target_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Could not create the folder: {exc}") from exc
    # Re-check after creation so a symlinked parent cannot move the write outside a root.
    target_dir = security.assert_library_path(str(target_dir), must_exist=True, label="folder")
    target = _free_path(target_dir, clean)
    size = 0
    try:
        handle = await asyncio.to_thread(open, target, "xb")
    except FileExistsError as exc:
        raise HTTPException(status_code=409, detail="A file with this name appeared while saving") from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Could not save the bounce: {exc}") from exc
    try:
        try:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_BOUNCE_BYTES:
                    raise HTTPException(status_code=413, detail="Bounce is larger than 2 GB")
                # Disk writes run off the event loop so a large bounce does not stall other requests.
                await asyncio.to_thread(handle.write, chunk)
        finally:
            await asyncio.to_thread(handle.close)
    except OSError as exc:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Could not save the bounce: {exc}") from exc
    except BaseException:
        # Size limit, a dropped connection or a cancelled request: never leave half a file behind.
        target.unlink(missing_ok=True)
        raise
    if size == 0:
        target.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="The bounce is empty")
    security.audit("studio_bounce_saved", path=str(target), bytes=size)
    return {"ok": True, "path": str(target), "name": target.name, "bytes": size}


# --------------------------------------------------------------------------- stem separation


@router.get("/api/stems/status")
def stems_status() -> dict[str, object]:
    from audiotheca import stems

    return stems.status()


@router.post("/api/stems/separate")
def stems_separate(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Start separating a library song into stems under <first root>/Stems/<song>/."""
    from audiotheca import stems

    raw = body.get("path")
    if not raw:
        raise HTTPException(status_code=400, detail="path required")
    source = security.assert_library_path(str(raw), must_exist=True, label="path")
    if not source.is_file():
        raise HTTPException(status_code=400, detail="path must be an audio file")
    try:
        out_dir = stems.output_dir(source, security.library_roots())
    except stems.StemError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    out_dir = security.assert_library_path(str(out_dir), label="folder")
    existing = out_dir
    while not existing.exists() and existing.parent != existing:
        existing = existing.parent
    if security.path_is_read_only(existing):
        raise HTTPException(
            status_code=409,
            detail=f"The library folder {existing} is read-only, so stems cannot be saved there. "
            + security.READ_ONLY_LIBRARY_HINT,
        )
    try:
        return stems.start(source, out_dir, str(body.get("mode") or "four"))
    except stems.StemError as exc:
        raise HTTPException(status_code=409 if "already running" in str(exc) else 400, detail=str(exc)) from exc


@router.get("/api/stems/existing")
def stems_existing(path: str = Query(...)) -> dict[str, object]:
    """Stems already separated for a library song, so a deck can play them."""
    from audiotheca import stems

    source = security.assert_library_path(path, must_exist=True, label="path")
    found = stems.existing(source, security.library_roots())
    return {"path": str(source), "stems": [{"name": p.stem.replace("_", " "), "path": str(p)} for p in found]}


@router.get("/api/stems/jobs/{job_id}")
def stems_job(job_id: str) -> dict[str, object]:
    from audiotheca import stems

    job = stems.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That separation is no longer known.")
    return job
