"""Sending songs and covers to players: the original file, or a transcode.

A player gets the file itself unless it asks for a format or a lower bitrate
(a phone on mobile data), in which case ffmpeg encodes on the fly. Covers can
be scaled down; scaled covers are cached in ``<listen>/covers``.
"""

from __future__ import annotations

import hashlib
import mimetypes
import shutil
import subprocess
from pathlib import Path
from typing import Iterator

from fastapi import HTTPException
from fastapi.responses import FileResponse, Response, StreamingResponse

from api import security
from audiotheca import music_index

# Output format -> (ffmpeg muxer, codec, mime, suffix)
TRANSCODE_FORMATS: dict[str, tuple[str, str, str, str]] = {
    "mp3": ("mp3", "libmp3lame", "audio/mpeg", "mp3"),
    "opus": ("ogg", "libopus", "audio/ogg", "opus"),
    "ogg": ("ogg", "libopus", "audio/ogg", "opus"),
    "aac": ("adts", "aac", "audio/aac", "aac"),
    "m4a": ("adts", "aac", "audio/aac", "aac"),
    "flac": ("flac", "flac", "audio/flac", "flac"),
    "wav": ("wav", "pcm_s16le", "audio/wav", "wav"),
}
DEFAULT_TRANSCODE = "mp3"
ALLOWED_BITRATES = (32, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)


def ffmpeg_path() -> str | None:
    import os

    return os.environ.get("AUDIOTHECA_FFMPEG") or shutil.which("ffmpeg")


def track_file(track: dict) -> Path:
    """The track's file, checked against the library roots again (the index could be stale).

    Podcast episodes live in the app's own podcast folder instead.
    """
    if str(track.get("id", "")).startswith("pe-"):
        from audiotheca import podcasts

        path = Path(track["path"]).resolve()
        if path.parent != podcasts.podcast_dir().resolve() or not path.is_file():
            raise HTTPException(status_code=404, detail="That episode has not been downloaded.")
        return path
    path = security.assert_library_path(track["path"], must_exist=True, label="path")
    if not path.is_file():
        raise HTTPException(status_code=404, detail="That song's file is gone. Rescan the listening library.")
    return path


def pick_bitrate(requested: int) -> int:
    if requested <= 0:
        return 192
    return min(ALLOWED_BITRATES, key=lambda value: abs(value - requested))


def needs_transcode(track: dict, fmt: str | None, max_bitrate: int) -> str | None:
    """The format to transcode to, or None to send the file as it is."""
    fmt = (fmt or "").lower().strip()
    if fmt == "raw":
        return None
    suffix = str(track.get("suffix") or "").lower()
    if fmt and fmt in TRANSCODE_FORMATS:
        if fmt == suffix and (max_bitrate <= 0 or int(track.get("bitrate") or 0) <= max_bitrate):
            return None
        return fmt
    if max_bitrate > 0 and int(track.get("bitrate") or 0) > max_bitrate:
        return DEFAULT_TRANSCODE
    return None


def transcode_command(src: Path, fmt: str, bitrate: int, time_offset: float = 0.0) -> list[str]:
    ffmpeg = ffmpeg_path()
    if not ffmpeg:
        raise HTTPException(status_code=501, detail="Transcoding needs ffmpeg on the server.")
    muxer, codec, _mime, _suffix = TRANSCODE_FORMATS[fmt]
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
    if time_offset > 0:
        cmd += ["-ss", f"{time_offset:.3f}"]
    cmd += ["-i", str(src), "-map", "0:a:0", "-vn", "-map_metadata", "-1", "-c:a", codec]
    if codec in {"libmp3lame", "libopus", "aac"}:
        cmd += ["-b:a", f"{bitrate}k"]
    if codec == "libopus":
        cmd += ["-ar", "48000"]
    cmd += ["-f", muxer, "pipe:1"]
    return cmd


def _pipe(cmd: list[str]) -> Iterator[bytes]:
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(64 * 1024)
            if not chunk:
                break
            yield chunk
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)


def stream_response(
    track: dict,
    *,
    fmt: str | None = None,
    max_bitrate: int = 0,
    time_offset: float = 0.0,
    download: bool = False,
    allow_transcoding: bool = True,
    estimate_length: bool = False,
) -> Response:
    path = track_file(track)
    target = needs_transcode(track, fmt, max_bitrate) if allow_transcoding else None
    if target is None:
        mime = music_index.LISTEN_MIME_BY_SUFFIX.get(path.suffix.lower(), "application/octet-stream")
        headers = {"Accept-Ranges": "bytes"}
        if download:
            return FileResponse(path, media_type=mime, filename=path.name, headers=headers)
        return FileResponse(path, media_type=mime, headers=headers, content_disposition_type="inline", filename=path.name)
    bitrate = pick_bitrate(max_bitrate)
    _muxer, _codec, mime, suffix = TRANSCODE_FORMATS[target]
    headers = {"X-Content-Duration": f"{float(track.get('duration') or 0):.2f}", "Cache-Control": "no-store"}
    if estimate_length and track.get("duration"):
        headers["Content-Length"] = str(int(float(track["duration"]) * bitrate * 1000 / 8))
    cmd = transcode_command(path, target, bitrate, time_offset)
    name = Path(path.name).with_suffix("." + suffix).name
    headers["Content-Disposition"] = f'{"attachment" if download else "inline"}; filename="{_ascii(name)}"'
    return StreamingResponse(_pipe(cmd), media_type=mime, headers=headers)


def _ascii(name: str) -> str:
    return "".join(ch if 32 <= ord(ch) < 127 and ch not in '"\\' else "_" for ch in name)


# --------------------------------------------------------------------------- covers


def _cover_cache_dir() -> Path:
    return music_index.listen_dir() / "covers"


def cover_bytes(ref: str) -> tuple[bytes, str] | None:
    if not ref:
        return None
    if ref.startswith("embedded:"):
        path = Path(ref[len("embedded:"):])
        try:
            security.assert_library_path(str(path), must_exist=True)
        except HTTPException:
            return None
        return music_index.embedded_cover(path)
    path = Path(ref)
    try:
        security.assert_library_path(str(path), must_exist=True)
    except HTTPException:
        return None
    if not path.is_file() or path.stat().st_size > 30 * 1024 * 1024:
        return None
    mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
    return path.read_bytes(), mime


def _resize(data: bytes, size: int) -> tuple[bytes, str] | None:
    try:
        import io

        from PIL import Image  # type: ignore[import-untyped]

        with Image.open(io.BytesIO(data)) as image:
            image = image.convert("RGB")
            image.thumbnail((size, size))
            out = io.BytesIO()
            image.save(out, format="JPEG", quality=86)
            return out.getvalue(), "image/jpeg"
    except Exception:  # noqa: BLE001 — fall back to ffmpeg
        pass
    ffmpeg = ffmpeg_path()
    if not ffmpeg:
        return None
    try:
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", "pipe:0", "-vf",
             f"scale='min({size},iw)':'min({size},ih)':force_original_aspect_ratio=decrease", "-frames:v", "1",
             "-f", "image2", "-c:v", "mjpeg", "-q:v", "3", "pipe:1"],
            input=data, capture_output=True, timeout=20,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0 or not proc.stdout:
        return None
    return proc.stdout, "image/jpeg"


def cover_response(ref: str, size: int = 0) -> Response:
    found = cover_bytes(ref)
    if found is None:
        raise HTTPException(status_code=404, detail="No cover art")
    data, mime = found
    headers = {"Cache-Control": "private, max-age=86400"}
    if size and 16 <= size <= 2048:
        key = hashlib.sha1(f"{ref}|{size}|{len(data)}".encode("utf-8", "surrogatepass")).hexdigest()
        cached = _cover_cache_dir() / f"{key}.jpg"
        if cached.is_file():
            return Response(cached.read_bytes(), media_type="image/jpeg", headers=headers)
        resized = _resize(data, size)
        if resized is not None:
            cached.parent.mkdir(parents=True, exist_ok=True)
            try:
                cached.write_bytes(resized[0])
            except OSError:
                pass
            return Response(resized[0], media_type=resized[1], headers=headers)
    return Response(data, media_type=mime, headers=headers)


def forward_play(owner: str, track_id: str, *, now_playing: bool, played: float | None = None,
                 at: float | None = None) -> None:
    """Pass a play (or a now-playing update) to the shared play counts and scrobble services.

    Runs in the background: scrobble services can be slow or unreachable, and a
    player should never wait on them. Podcast episodes are not scrobbled.
    """
    import threading

    track = music_index.get_track(track_id)
    if track is None or str(track_id).startswith("pe-"):
        return
    path = str(track.get("path") or "")
    if not path:
        return
    duration = float(track.get("duration") or 0) or None
    meta = {"artist": track.get("artist") or "", "title": track.get("title") or "", "album": track.get("album") or "",
            "albumartist": track.get("album_artist") or "", "tracknumber": str(track.get("track_no") or "")}

    def send() -> None:
        try:
            from api import scrobble

            if now_playing:
                scrobble.now_playing(owner, path, duration=duration, meta=meta)
            else:
                scrobble.record_play(owner, path, played=float(played if played is not None else duration or 0),
                                     duration=duration, started_at=at, meta=meta)
        except Exception:  # noqa: BLE001 - play counts and scrobbles are best effort
            pass

    threading.Thread(target=send, name="audiotheca-scrobble", daemon=True).start()
