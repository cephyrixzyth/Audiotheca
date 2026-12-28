"""Stream any library audio file as PCM blocks for whole-file checks.

Three decoders, tried in order:

* ``soundfile`` (libsndfile) for WAV, AIFF, FLAC, Ogg Vorbis, Opus and MP3. No
  extra program needed; it ships with the Docker image.
* ``ffmpeg`` for everything else (M4A/AAC/ALAC, WavPack, APE, ...) and as a
  second opinion when soundfile is missing.
* Python's ``wave`` module, for plain PCM WAV when neither is installed.

Lossless sources are read as left-aligned 32-bit integers, so callers can
check the real bit depth and the FLAC MD5 signature. Lossy sources are read as
32-bit floats. Every block is shaped ``(frames, channels)``.

Problems while reading are collected in ``Decoded.errors`` instead of raised,
so a health check can report a damaged file and move on.
"""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import threading
import wave
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

LOSSLESS_EXTS = frozenset({".wav", ".wave", ".aif", ".aiff", ".aifc", ".flac", ".wv", ".ape", ".tta", ".w64", ".rf64",
                           ".caf"})
LOSSY_EXTS = frozenset({".mp3", ".ogg", ".oga", ".opus", ".m4a", ".aac", ".mp2", ".wma", ".mpc"})
AUDIO_CHECK_EXTS = LOSSLESS_EXTS | LOSSY_EXTS | {".alac", ".mka", ".webm"}
_SOUNDFILE_EXTS = frozenset({".wav", ".wave", ".aif", ".aiff", ".aifc", ".flac", ".ogg", ".oga", ".opus", ".mp3",
                             ".w64", ".rf64", ".caf"})
_LOSSLESS_CODECS = ("pcm_", "flac", "alac", "wavpack", "ape", "tta", "mlp", "truehd")
BLOCK_SECONDS = 1.0
FFMPEG_TIMEOUT_S = 30 * 60


@dataclass
class Decoded:
    path: Path
    decoder: str = ""
    sample_rate: int = 0
    channels: int = 0
    declared_frames: int | None = None
    declared_seconds: float | None = None
    codec: str = ""
    lossless: bool = False
    bits_per_sample: int | None = None
    bitrate: int | None = None
    integer: bool = False
    errors: list[str] = field(default_factory=list)
    frames_read: int = 0
    blocks: Iterator[Any] | None = None

    @property
    def seconds(self) -> float | None:
        """Length the container declares, from seconds or frames, before decoding."""
        if self.declared_seconds:
            return self.declared_seconds
        if self.declared_frames and self.sample_rate:
            return self.declared_frames / self.sample_rate
        return None

    def summary(self) -> dict[str, Any]:
        return {
            "decoder": self.decoder,
            "sample_rate": self.sample_rate,
            "channels": self.channels,
            "codec": self.codec,
            "lossless": self.lossless,
            "bits_per_sample": self.bits_per_sample,
            "bitrate": self.bitrate,
            "declared_seconds": self.declared_seconds,
            "decoded_seconds": round(self.frames_read / self.sample_rate, 3) if self.sample_rate else None,
        }


def ffmpeg_path() -> str | None:
    return os.environ.get("AUDIOTHECA_FFMPEG") or shutil.which("ffmpeg")


def ffprobe_path() -> str | None:
    explicit = os.environ.get("AUDIOTHECA_FFPROBE")
    if explicit:
        return explicit
    ffmpeg = ffmpeg_path()
    if ffmpeg:
        sibling = Path(ffmpeg).with_name("ffprobe" + Path(ffmpeg).suffix)
        if sibling.is_file():
            return str(sibling)
    return shutil.which("ffprobe")


def _soundfile():
    if os.environ.get("AUDIOTHECA_DECODER") in {"ffmpeg", "wave"}:
        return None
    try:
        import soundfile  # type: ignore[import-untyped]
    except (ImportError, OSError):
        return None
    return soundfile


def decoders() -> dict[str, bool]:
    return {"soundfile": _soundfile() is not None, "ffmpeg": ffmpeg_path() is not None, "wave": True}


def can_decode(path: Path) -> bool:
    ext = path.suffix.lower()
    if ext in {".wav", ".wave"}:
        return True
    if ext in _SOUNDFILE_EXTS and _soundfile() is not None:
        return True
    return ext in AUDIO_CHECK_EXTS and ffmpeg_path() is not None


def _bits_from_subtype(subtype: str) -> int | None:
    for bits in (8, 16, 24, 32):
        if subtype.endswith(f"_{bits}") or subtype == f"PCM_S{bits}":
            return bits
    return None


def _to_int32(raw: bytes, width: int) -> Any:
    import numpy as np

    if width == 1:
        return (np.frombuffer(raw, dtype=np.uint8).astype(np.int32) - 128) << 24
    if width == 2:
        return np.frombuffer(raw, dtype="<i2").astype(np.int32) << 16
    if width == 3:
        usable = len(raw) - len(raw) % 3
        b = np.frombuffer(raw[:usable], dtype=np.uint8).reshape(-1, 3).astype(np.uint32)
        return ((b[:, 0] << 8) | (b[:, 1] << 16) | (b[:, 2] << 24)).view(np.int32)
    return np.frombuffer(raw, dtype="<i4").copy()


def _open_soundfile(sf: Any, info: Decoded) -> None:
    meta = sf.info(str(info.path))
    info.decoder = "soundfile"
    info.sample_rate = int(meta.samplerate)
    info.channels = int(meta.channels)
    info.declared_frames = int(meta.frames) if meta.frames and meta.frames > 0 else None
    info.codec = str(meta.subtype or meta.format)
    subtype = str(meta.subtype or "")
    info.lossless = subtype.startswith(("PCM", "FLOAT", "DOUBLE", "ALAC")) or meta.format in {"FLAC"}
    info.bits_per_sample = _bits_from_subtype(subtype)
    info.integer = subtype.startswith(("PCM", "ALAC")) and info.bits_per_sample is not None
    dtype = "int32" if info.integer else "float32"
    block = max(1024, int(info.sample_rate * BLOCK_SECONDS))

    def gen() -> Iterator[Any]:
        try:
            for chunk in sf.blocks(str(info.path), blocksize=block, dtype=dtype, always_2d=True):
                info.frames_read += int(chunk.shape[0])
                yield chunk
        except Exception as exc:  # noqa: BLE001 - libsndfile raises several types
            info.errors.append(f"Decoding stopped at {info.frames_read / max(1, info.sample_rate):.1f}s: {exc}")

    info.blocks = gen()


def probe(path: Path) -> dict[str, Any] | None:
    ffprobe = ffprobe_path()
    if not ffprobe:
        return None
    try:
        proc = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "stream=codec_name,sample_rate,channels,bits_per_raw_sample,bits_per_sample,bit_rate,duration:"
             "format=duration,bit_rate,format_name", "-of", "json", str(path)],
            capture_output=True, text=True, errors="replace", timeout=60, check=False,
        )
        data = json.loads(proc.stdout or "{}")
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    streams = data.get("streams") or []
    if not streams:
        return None
    return {"stream": streams[0], "format": data.get("format") or {}}


def _num(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _open_ffmpeg(info: Decoded) -> None:
    ffmpeg = ffmpeg_path()
    meta = probe(info.path)
    if not ffmpeg or not meta:
        raise RuntimeError("ffmpeg could not read this file")
    stream, fmt = meta["stream"], meta["format"]
    info.decoder = "ffmpeg"
    info.codec = str(stream.get("codec_name") or "")
    info.sample_rate = int(_num(stream.get("sample_rate")) or 0)
    info.channels = int(_num(stream.get("channels")) or 0)
    if not info.sample_rate or not info.channels:
        raise RuntimeError("No audio stream found")
    duration = _num(stream.get("duration")) or _num(fmt.get("duration"))
    info.declared_seconds = duration
    info.lossless = info.codec.startswith(_LOSSLESS_CODECS)
    bits = int(_num(stream.get("bits_per_raw_sample")) or _num(stream.get("bits_per_sample")) or 0)
    info.bits_per_sample = bits or None
    info.integer = info.lossless and info.codec != "pcm_f32le" and not info.codec.startswith(("pcm_f", "pcm_d"))
    rate = _num(stream.get("bit_rate")) or _num(fmt.get("bit_rate"))
    info.bitrate = int(rate) if rate else None
    out_fmt = "s32le" if info.integer else "f32le"
    cmd = [ffmpeg, "-v", "error", "-nostdin", "-i", str(info.path), "-map", "0:a:0", "-f", out_fmt,
           "-acodec", "pcm_" + out_fmt, "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    stderr_lines: list[str] = []

    def drain() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            text = line.decode("utf-8", "replace").strip()
            if text and len(stderr_lines) < 50:
                stderr_lines.append(text)

    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    frame_bytes = 4 * info.channels
    block_bytes = max(1024, int(info.sample_rate * BLOCK_SECONDS)) * frame_bytes

    def gen() -> Iterator[Any]:
        import numpy as np

        assert proc.stdout is not None
        try:
            pending = b""
            while True:
                data = proc.stdout.read(block_bytes)
                if not data:
                    break
                data = pending + data
                usable = len(data) - len(data) % frame_bytes
                pending = data[usable:]
                if not usable:
                    continue
                dtype = "<i4" if info.integer else "<f4"
                chunk = np.frombuffer(data[:usable], dtype=dtype).reshape(-1, info.channels)
                info.frames_read += int(chunk.shape[0])
                yield chunk
        finally:
            if proc.poll() is None:
                proc.kill()
            try:
                proc.wait(timeout=FFMPEG_TIMEOUT_S)
            except subprocess.TimeoutExpired:
                proc.kill()
            reader.join(timeout=5)
            for line in stderr_lines[:10]:
                info.errors.append(line)
            if proc.returncode not in (0, None, -9) and not stderr_lines:
                info.errors.append(f"ffmpeg stopped with code {proc.returncode}")

    info.blocks = gen()


def _open_wave(info: Decoded) -> None:
    handle = wave.open(str(info.path), "rb")
    info.decoder = "wave"
    info.sample_rate = handle.getframerate()
    info.channels = handle.getnchannels()
    width = handle.getsampwidth()
    info.declared_frames = handle.getnframes()
    info.codec = f"pcm_{width * 8}"
    info.lossless = True
    info.integer = True
    info.bits_per_sample = width * 8
    block = max(1024, int(info.sample_rate * BLOCK_SECONDS))

    def gen() -> Iterator[Any]:
        try:
            while True:
                raw = handle.readframes(block)
                if not raw:
                    break
                ints = _to_int32(raw, width)
                usable = (len(ints) // info.channels) * info.channels
                chunk = ints[:usable].reshape(-1, info.channels)
                info.frames_read += int(chunk.shape[0])
                yield chunk
        except (wave.Error, OSError, EOFError) as exc:
            info.errors.append(f"Reading stopped: {exc}")
        finally:
            handle.close()

    info.blocks = gen()


def open_audio(path: str | Path) -> Decoded:
    """Open ``path`` for streaming. ``errors`` is filled if it cannot be opened at all."""
    target = Path(path)
    info = Decoded(path=target)
    ext = target.suffix.lower()
    attempts: list[str] = []
    sf = _soundfile()
    forced = os.environ.get("AUDIOTHECA_DECODER")
    if sf is not None and ext in _SOUNDFILE_EXTS:
        try:
            _open_soundfile(sf, info)
            return info
        except Exception as exc:  # noqa: BLE001
            attempts.append(f"soundfile: {exc}")
    if forced != "wave" and ffmpeg_path():
        try:
            _open_ffmpeg(info)
            return info
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            attempts.append(f"ffmpeg: {exc}")
    if ext in {".wav", ".wave"}:
        try:
            _open_wave(info)
            return info
        except (wave.Error, OSError, EOFError) as exc:
            attempts.append(f"wave: {exc}")
    if not attempts:
        attempts.append("No decoder for this format here. Install ffmpeg to check it.")
        info.decoder = "none"
    info.errors.extend(attempts)
    return info


# --------------------------------------------------------------------------- container checks


def riff_truncation(path: Path) -> str | None:
    """Say so when a WAV or AIFF header promises more audio than the file holds."""
    ext = path.suffix.lower()
    try:
        size = path.stat().st_size
        with path.open("rb") as stream:
            head = stream.read(12)
            if ext in {".wav", ".wave"} and head[:4] == b"RIFF" and head[8:12] == b"WAVE":
                little = True
                offset = 12
            elif ext in {".aif", ".aiff", ".aifc"} and head[:4] == b"FORM" and head[8:12] in {b"AIFF", b"AIFC"}:
                little = False
                offset = 12
            else:
                return None
            while offset + 8 <= size:
                stream.seek(offset)
                chunk = stream.read(8)
                if len(chunk) < 8:
                    break
                cid = chunk[:4]
                (length,) = struct.unpack("<I" if little else ">I", chunk[4:8])
                if cid in {b"data", b"SSND"}:
                    if length == 0xFFFFFFFF:
                        return None  # RF64 / streaming header: size lives elsewhere
                    missing = offset + 8 + length - size
                    if missing > 0:
                        return f"The header promises {missing:,} more bytes of audio than the file holds"
                    return None
                offset += 8 + length + (length & 1)
            return "No audio data chunk found"
    except OSError as exc:
        return str(exc)
