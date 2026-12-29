"""Speech transcripts for library files and Studio clips, and search across them."""

from __future__ import annotations

import tempfile
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse

from api import security

router = APIRouter()

MAX_CLIP_BYTES = 1024 * 1024 * 1024


def _error(exc: Exception) -> HTTPException:
    text = str(exc)
    return HTTPException(status_code=409 if "already running" in text else 400, detail=text)


@router.get("/api/transcripts/status")
def transcripts_status() -> dict[str, object]:
    from audiotheca import transcripts

    return transcripts.status()


@router.post("/api/transcripts/start")
def transcripts_start(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Transcribe library files or every audio file under a library folder, in the background."""
    from audiotheca import transcripts
    from audiotheca.audio_formats import AUDIO_LIBRARY_EXTS

    raw = body.get("paths") or ([body["path"]] if body.get("path") else [])
    if not isinstance(raw, list) or not raw:
        raise HTTPException(status_code=400, detail="paths required")
    if len(raw) > transcripts.MAX_FILES_PER_JOB:
        raise HTTPException(status_code=400, detail=f"At most {transcripts.MAX_FILES_PER_JOB} files at a time")
    files: list[Path] = []
    for p in security.assert_library_paths([str(x) for x in raw], must_exist=True):
        if p.is_dir():
            files.extend(transcripts.audio_files(p, AUDIO_LIBRARY_EXTS, transcripts.MAX_FILES_PER_JOB - len(files)))
        elif p.is_file():
            files.append(p)
        if len(files) >= transcripts.MAX_FILES_PER_JOB:
            break
    try:
        return transcripts.start(files, language=str(body.get("language") or "") or None, redo=bool(body.get("redo")))
    except transcripts.TranscriptError as exc:
        raise _error(exc) from exc


@router.post("/api/transcripts/audio")
async def transcripts_audio(request: Request, language: str = Query(default="", max_length=12)) -> dict[str, object]:
    """Transcribe audio sent from Studio (a clip that is not a library file). The upload is deleted afterwards."""
    from audiotheca import transcripts

    if not transcripts.engine():
        raise HTTPException(status_code=400, detail="No speech recogniser is installed.")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_CLIP_BYTES:
        raise HTTPException(status_code=413, detail="This audio is larger than 1 GB")
    handle = tempfile.NamedTemporaryFile(prefix="audiotheca-clip-", suffix=".wav", delete=False)
    tmp = Path(handle.name)
    size = 0
    try:
        with handle:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_CLIP_BYTES:
                    raise HTTPException(status_code=413, detail="This audio is larger than 1 GB")
                handle.write(chunk)
        if not size:
            raise HTTPException(status_code=400, detail="The audio is empty")
        return transcripts.start([tmp], language=language or None, keep=False, cleanup=[tmp])
    except transcripts.TranscriptError as exc:
        tmp.unlink(missing_ok=True)
        raise _error(exc) from exc
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


@router.get("/api/transcripts/jobs/{job_id}")
def transcripts_job(job_id: str) -> dict[str, object]:
    from audiotheca import transcripts

    job = transcripts.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That transcription is no longer known.")
    return job


@router.post("/api/transcripts/jobs/{job_id}/cancel")
def transcripts_cancel(job_id: str) -> dict[str, object]:
    from audiotheca import transcripts

    return {"ok": transcripts.cancel(job_id)}


@router.get("/api/transcripts/file")
def transcripts_file(path: str = Query(...)) -> dict[str, object]:
    """The stored transcript of a library file, if it is still current."""
    from audiotheca import transcripts

    source = security.assert_library_path(path, must_exist=True, label="path")
    record = transcripts.load(source)
    if not record:
        raise HTTPException(status_code=404, detail="This file has no transcript yet.")
    return record


@router.get("/api/transcripts/file.srt")
def transcripts_srt(path: str = Query(...)) -> PlainTextResponse:
    from audiotheca import transcripts

    source = security.assert_library_path(path, must_exist=True, label="path")
    record = transcripts.load(source)
    if not record:
        raise HTTPException(status_code=404, detail="This file has no transcript yet.")
    name = source.stem.replace('"', "") + ".srt"
    return PlainTextResponse(transcripts.to_srt(record["words"]), media_type="application/x-subrip",
                             headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.delete("/api/transcripts/file")
def transcripts_forget(path: str = Query(...)) -> dict[str, object]:
    from audiotheca import transcripts

    source = security.assert_library_path(path, label="path")
    return {"ok": transcripts.forget(source)}


@router.get("/api/transcripts/search")
def transcripts_search(q: str = Query(..., min_length=2, max_length=200), limit: int = Query(default=200, ge=1, le=1000)) -> dict[str, object]:
    """Words or phrases spoken anywhere in the transcribed library."""
    from audiotheca import transcripts

    return transcripts.search(q, roots=security.library_roots(), limit=limit)
