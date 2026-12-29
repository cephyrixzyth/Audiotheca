"""Studio: save bounced mixes and stems into the library.

The browser renders and encodes the bounce, then posts the file bytes here.
The file is written as a new file inside a library root and never replaces an
existing one: a name that is taken gets a " (2)", " (3)" … suffix.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Body, HTTPException, Query, Request, Response

from api import security

router = APIRouter()

BOUNCE_FOLDER = "Studio Bounces"
BOUNCE_EXTENSIONS = frozenset({".wav", ".flac", ".zip", ".mid", ".mp3", ".m4a", ".opus", ".ogg", ".wv"})
MAX_BOUNCE_BYTES = 2 * 1024 * 1024 * 1024
_UNSAFE = re.compile(r'[\x00-\x1f<>:"/\\|?*]')


def _clean_name(raw: str) -> str:
    name = _UNSAFE.sub("_", raw.strip()).strip(" .")
    if not name or name in {".", ".."}:
        raise HTTPException(status_code=400, detail="A file name is required")
    stem, dot, ext = name.rpartition(".")
    if not dot or "." + ext.lower() not in BOUNCE_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Only WAV, FLAC, MP3, M4A, Opus, Ogg, MIDI or ZIP bounces can be saved")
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


# --------------------------------------------------------------------------- lossy encoding

MAX_TRANSCODE_BYTES = 1024 * 1024 * 1024
TRANSCODE_FORMATS = {
    "mp3": (["-c:a", "libmp3lame"], ".mp3", "audio/mpeg"),
    "aac": (["-c:a", "aac", "-movflags", "+faststart"], ".m4a", "audio/mp4"),
    "opus": (["-c:a", "libopus", "-ar", "48000"], ".opus", "audio/ogg"),
    "vorbis": (["-c:a", "libvorbis"], ".ogg", "audio/ogg"),
}
TAG_KEYS = {
    "title": "title", "artist": "artist", "album": "album", "albumArtist": "album_artist", "year": "date",
    "genre": "genre", "track": "track", "composer": "composer", "comment": "comment", "copyright": "copyright",
    "isrc": "isrc", "replaygain_track_gain": "REPLAYGAIN_TRACK_GAIN", "replaygain_track_peak": "REPLAYGAIN_TRACK_PEAK",
}


def transcode_command(ffmpeg: str, src: str, dst: str, fmt: str, bitrate: int, tags: dict[str, str]) -> list[str]:
    codec, _, _ = TRANSCODE_FORMATS[fmt]
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", src, "-map", "0:a:0", *codec, "-b:a", f"{bitrate}k"]
    for key, value in tags.items():
        name = TAG_KEYS.get(key)
        if name and isinstance(value, str) and value.strip():
            cmd += ["-metadata", f"{name}={value.strip()[:500]}"]
    cmd.append(dst)
    return cmd


@router.get("/api/studio/transcode/status")
def transcode_status() -> dict[str, object]:
    from audiotheca import convert

    return {"available": convert._ffmpeg() is not None, "formats": sorted(TRANSCODE_FORMATS)}


@router.post("/api/studio/transcode")
async def transcode(
    request: Request,
    format: str = Query(..., max_length=10),
    bitrate: int = Query(default=192, ge=32, le=512),
    tags: str = Query(default="{}", max_length=8000),
) -> Response:
    """Encodes a posted WAV bounce to MP3, AAC, Opus or Vorbis with ffmpeg and returns the file."""
    from audiotheca import convert

    if format not in TRANSCODE_FORMATS:
        raise HTTPException(status_code=400, detail="Choose mp3, aac, opus or vorbis")
    ffmpeg = convert._ffmpeg()
    if not ffmpeg:
        raise HTTPException(status_code=501, detail="ffmpeg is not installed on the server")
    try:
        meta = json.loads(tags)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="tags must be JSON") from exc
    if not isinstance(meta, dict):
        raise HTTPException(status_code=400, detail="tags must be an object")
    _, ext, mime = TRANSCODE_FORMATS[format]
    with tempfile.TemporaryDirectory(prefix="audiotheca-transcode-") as tmp:
        src = os.path.join(tmp, "in.wav")
        dst = os.path.join(tmp, "out" + ext)
        size = 0
        with open(src, "wb") as handle:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_TRANSCODE_BYTES:
                    raise HTTPException(status_code=413, detail="The bounce is larger than 1 GB")
                await asyncio.to_thread(handle.write, chunk)
        if size < 44:
            raise HTTPException(status_code=400, detail="The bounce is empty")
        cmd = transcode_command(ffmpeg, src, dst, format, bitrate, {k: v for k, v in meta.items() if isinstance(v, str)})
        proc = await asyncio.to_thread(subprocess.run, cmd, capture_output=True, text=True, timeout=600)
        if proc.returncode != 0 or not os.path.exists(dst):
            raise HTTPException(status_code=500, detail="ffmpeg could not encode the bounce: " + (proc.stderr or "").strip()[-300:])
        data = await asyncio.to_thread(Path(dst).read_bytes)
    return Response(content=data, media_type=mime)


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


# --------------------------------------------------------------------------- generated sounds

MAX_VOICE_BYTES = 512 * 1024 * 1024


def _generated_target(kind: str, label: str) -> Path:
    from audiotheca import generate

    try:
        target = generate.output_path(security.library_roots(), kind, label)
    except generate.GenerateError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    folder = security.assert_library_path(str(target.parent), label="folder")
    existing = folder
    while not existing.exists() and existing.parent != existing:
        existing = existing.parent
    if security.path_is_read_only(existing):
        raise HTTPException(
            status_code=409,
            detail=f"The library folder {existing} is read-only, so generated sounds cannot be saved there. "
            + security.READ_ONLY_LIBRARY_HINT,
        )
    return folder / target.name


def _generate_error(exc: Exception) -> HTTPException:
    return HTTPException(status_code=409 if "already running" in str(exc) else 400, detail=str(exc))


@router.get("/api/generate/status")
def generate_status() -> dict[str, object]:
    from audiotheca import generate

    return generate.status()


@router.post("/api/generate/start")
def generate_start(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Generate music or a sound effect from a description, through an extension."""
    from audiotheca import generate

    kind = str(body.get("kind") or "sfx")
    if kind not in {"music", "sfx"}:
        raise HTTPException(status_code=400, detail="kind must be music or sfx")
    prompt = str(body.get("prompt") or "")
    try:
        seconds = float(body.get("seconds") or 8)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="seconds must be a number") from exc
    target = _generated_target(kind, prompt)
    try:
        job = generate.start(kind, target, prompt=prompt, seconds=seconds)
    except generate.GenerateError as exc:
        raise _generate_error(exc) from exc
    security.audit("studio_generate", kind=kind, path=str(target))
    return job


@router.post("/api/generate/voice")
async def generate_voice(request: Request, voice: str = Query(..., max_length=80),
                         name: str = Query("voice", max_length=120)) -> dict[str, object]:
    """Convert a posted WAV recording to another voice, through an extension."""
    from audiotheca import generate

    if not generate.status()["voice"]:
        raise HTTPException(status_code=400, detail="No extension provides voice conversion. See docs/EXTENSIONS.md.")
    target = _generated_target("voice", f"{name} {voice}")
    target.parent.mkdir(parents=True, exist_ok=True)
    source = target.parent / f".voice-in-{uuid4().hex}.wav"
    size = 0
    with source.open("xb") as handle:
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_VOICE_BYTES:
                handle.close()
                source.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail="The recording is larger than 512 MB")
            await asyncio.to_thread(handle.write, chunk)
    if size == 0:
        source.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="The recording is empty")
    try:
        job = generate.start("voice", target, source=source, voice=voice)
    except generate.GenerateError as exc:
        source.unlink(missing_ok=True)
        raise _generate_error(exc) from exc
    security.audit("studio_voice_convert", voice=voice, path=str(target))
    return job


@router.get("/api/generate/jobs/{job_id}")
def generate_job(job_id: str) -> dict[str, object]:
    from audiotheca import generate

    job = generate.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That job is no longer known.")
    return job


# --------------------------------------------------------------------------- network tempo sync


@router.get("/api/studio/link")
def studio_link_status() -> dict[str, object]:
    """The shared network tempo and beat, read on the server (browsers cannot join the multicast session)."""
    from audiotheca import tempo_link

    try:
        return tempo_link.status()
    except tempo_link.LinkError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/api/studio/link")
def studio_link_configure(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Join or leave network tempo sync, or push the Studio's tempo, beats per bar or play state."""
    from audiotheca import tempo_link

    def num(key: str) -> float | None:
        value = body.get(key)
        if value is None:
            return None
        try:
            return float(value)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=f"{key} must be a number") from exc

    enabled = body.get("enabled")
    playing = body.get("playing")
    try:
        result = tempo_link.configure(
            enabled=None if enabled is None else bool(enabled),
            tempo=num("tempo"),
            quantum=num("quantum"),
            playing=None if playing is None else bool(playing),
        )
    except tempo_link.LinkError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if enabled is not None:
        security.audit("studio_link", enabled=bool(enabled))
    return result
