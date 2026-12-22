"""Noctiflux bridge: hand library files to an Noctiflux server for processing.

Audiotheca decides *what* to process and *whether* the result is safe to keep;
Noctiflux does the processing (lossless conversion, archive repacking,
loudness, tags, artwork, text extraction, ...) by running one of its blueprints
on each file.

How a job flows:

1. Audiotheca signs ``POST /api/files`` with the Noctiflux API token, naming
   the blueprint for the chosen use case and two job variables:
   ``audiotheca.job`` (the Audiotheca job id) and ``audiotheca.output`` (a
   folder of its own for this job, as the Noctiflux worker sees it).
2. The blueprint writes its result into that folder. Starter blueprints never
   replace, move or delete the original.
3. Audiotheca polls Noctiflux (or is nudged by the optional callback step),
   lists the output folder, and verifies the result itself (length, archive
   contents, size).
4. What happens next is the user's choice per use case, never hardcoded:
   ``review`` waits for an Approve or Discard in the UI, ``beside`` places the
   result next to the original, ``replace`` moves the original to
   ``_delete-canidates`` and puts the result in its place.

Requests are signed the way Noctiflux expects: HMAC-SHA256 with the API token
over ``METHOD:PATH:TIMESTAMP:NONCE:SHA256(body)``, sent as ``X-Timestamp``,
``X-Nonce`` and ``X-Signature``.
"""

from __future__ import annotations

import fnmatch
import hashlib
import hmac
import json
import os
import secrets
import shutil
import sqlite3
import ssl
import subprocess
import time
import uuid
import wave
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Callable, Iterator
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from api.paths import report_dir
from audiotheca.local_storage import locked, write_json

CONFIG_NAME = "noctiflux.json"
JOBS_NAME = "noctiflux_jobs.json"
JOBS_DB_NAME = "noctiflux_jobs.sqlite3"
BATCHES_NAME = "noctiflux_batches.json"
MAX_BATCHES = 500
MAX_JOBS = 5000
TIMEOUT_S = 20.0
JOB_VARIABLE = "audiotheca.job"
OUTPUT_VARIABLE = "audiotheca.output"
BLUEPRINT_FORMATS = ("noctiflux.blueprint", "hellfiles.blueprint")
OUTPUT_MODES = ("review", "beside", "replace")
DEFAULT_MODE = "review"
SCRATCH_DIR = ".unpack"
CALLBACK_PATH = "/api/integrations/noctiflux/callback"

ACTIVE_STATES = {"sent", "processing"}
FINAL_STATES = {"applied", "discarded", "failed", "no_output", "error", "rejected"}


class NoctifluxError(RuntimeError):
    """A request to Noctiflux failed, or the bridge is not set up for it."""

    def __init__(self, message: str, *, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def config_path() -> Path:
    return report_dir() / CONFIG_NAME


def batches_path() -> Path:
    return report_dir() / BATCHES_NAME


def jobs_path() -> Path:
    """The jobs file of earlier versions. It is read once, into the jobs table."""
    return report_dir() / JOBS_NAME


def jobs_db_path() -> Path:
    return report_dir() / JOBS_DB_NAME


# ── Use cases and their starter blueprints ───────────────────────────────────

AUDIO_EXTS = (".wav", ".aif", ".aiff", ".flac", ".mp3", ".ogg", ".m4a", ".wv", ".ape")
LOSSLESS_PCM = (".wav", ".aif", ".aiff")
ARCHIVE_EXTS = (".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz")
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".gif", ".webp")
VIDEO_EXTS = (".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v")


def _move(at: int) -> dict[str, Any]:
    return {"id": "out", "element": "file.move", "title": "Write to the Audiotheca output folder",
            "at": [96 + 264 * at, 96],
            "settings": {"destination_path": "{" + OUTPUT_VARIABLE + "}"}}


def _blueprint_wav_to_flac() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "audio.input", "at": [96, 96], "routes": {"Done": "conv"}},
        {"id": "conv", "element": "audio.to_flac", "title": "Lossless FLAC", "at": [360, 96],
         "settings": {"bit_depth": "", "skip_if_codec_matches": True}, "routes": {"Converted": "len"}},
        {"id": "len", "element": "audio.duration_changed", "title": "Same length?", "at": [624, 96],
         "settings": {"allowed_difference": "00:00:00.1"}, "routes": {"Within limit": "out"}},
        _move(3),
    ]


def _blueprint_flac_to_wav() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "audio.input", "at": [96, 96], "routes": {"Done": "conv"}},
        {"id": "conv", "element": "audio.to_wav", "title": "Back to WAV", "at": [360, 96],
         "settings": {"bit_depth": "", "skip_if_codec_matches": True}, "routes": {"Converted": "len"}},
        {"id": "len", "element": "audio.duration_changed", "title": "Same length?", "at": [624, 96],
         "settings": {"allowed_difference": "00:00:00.1"}, "routes": {"Within limit": "out"}},
        _move(3),
    ]


def _blueprint_repack() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "file.input", "at": [96, 96], "routes": {"Done": "unpack"}},
        {"id": "unpack", "element": "archive.unpack", "at": [360, 96],
         "settings": {"destination_path": "{" + OUTPUT_VARIABLE + "}/" + SCRATCH_DIR + "/{file.stem}"},
         "routes": {"Done": "pack"}},
        {"id": "pack", "element": "archive.seven_zip", "title": "Pack 7z (LZMA2, maximum)", "at": [624, 96],
         "settings": {"destination_path": "{" + OUTPUT_VARIABLE + "}", "destination_file": "{file.original.stem}.7z",
                      "compression_method": "lzma2", "compression_level": 8}},
    ]


def _blueprint_unpack() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "file.input", "at": [96, 96], "routes": {"Done": "unpack"}},
        {"id": "unpack", "element": "archive.unpack", "at": [360, 96],
         "settings": {"destination_path": "{" + OUTPUT_VARIABLE + "}/{file.stem}"}},
    ]


def _blueprint_loudness() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "audio.input", "at": [96, 96], "routes": {"Done": "level"}},
        {"id": "level", "element": "audio.normalize", "title": "Level to -16 LUFS", "at": [360, 96],
         "settings": {"target_loudness": -16.0, "loudness_range": 11.0, "true_peak": -1.0}, "routes": {"Done": "out"}},
        _move(2),
    ]


def _blueprint_tag_tidy() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "audio.input", "at": [96, 96], "routes": {"Done": "tags"}},
        {"id": "tags", "element": "audio.normalize_tags", "at": [360, 96],
         "settings": {"use_common": True}, "routes": {"Changed": "out"}},
        _move(2),
    ]


def _blueprint_mp3() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "audio.input", "at": [96, 96], "routes": {"Done": "conv"}},
        {"id": "conv", "element": "audio.to_mp3", "title": "MP3 320 kbps", "at": [360, 96],
         "settings": {"bitrate": 320}, "routes": {"Converted": "out", "Already matches": "out"}},
        _move(2),
    ]


def _blueprint_artwork() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "image.input", "at": [96, 96], "routes": {"Done": "conv"}},
        {"id": "conv", "element": "image.convert", "title": "WebP, quality 85", "at": [360, 96],
         "settings": {"format": "webp", "quality": 85}, "routes": {"Converted": "out", "Already matches": "out"}},
        _move(2),
    ]


def _blueprint_manual_text() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "file.input", "at": [96, 96], "routes": {"Done": "text"}},
        {"id": "text", "element": "pdf.to_text", "at": [360, 96], "routes": {"Extracted": "out"}},
        _move(2),
    ]


def _blueprint_video_audio() -> list[dict[str, Any]]:
    return [
        {"id": "src", "element": "video.input", "at": [96, 96], "routes": {"Done": "extract"}},
        {"id": "extract", "element": "video.extract_audio", "at": [360, 96],
         "settings": {"set_working_file": True}, "routes": {"Extracted": "out"}},
        _move(2),
    ]


USE_CASES: dict[str, dict[str, Any]] = {
    "lossless_flac": {
        "title": "Lossless compress to FLAC",
        "summary": "WAV/AIFF to FLAC at the same bit depth and rate. Decodes to identical audio, usually about half the size.",
        "extensions": LOSSLESS_PCM, "kind": "audio", "output_ext": ".flac", "ratio": 0.55,
        "build": _blueprint_wav_to_flac,
    },
    "back_to_wav": {
        "title": "Back to WAV",
        "summary": "FLAC to WAV for samplers and DAWs that only load WAV.",
        "extensions": (".flac",), "kind": "audio", "output_ext": ".wav", "ratio": 1.8,
        "build": _blueprint_flac_to_wav,
    },
    "archive_repack": {
        "title": "Repack archive as 7z",
        "summary": "Unpack ZIP/RAR/7z and pack again as 7z with LZMA2 at maximum. Contents are compared before anything is kept.",
        "extensions": ARCHIVE_EXTS, "kind": "archive", "output_ext": ".7z", "ratio": 0.85,
        "build": _blueprint_repack,
    },
    "archive_unpack": {
        "title": "Unpack archive",
        "summary": "Unpack into the output folder so Audiotheca can hash, identify and dedupe the contents.",
        "extensions": ARCHIVE_EXTS, "kind": "archive_unpack", "output_ext": "", "ratio": None,
        "build": _blueprint_unpack,
    },
    "loudness_copy": {
        "title": "Loudness-levelled copy",
        "summary": "A copy levelled to -16 LUFS with a -1 dBTP ceiling, for even previews. Edit the target in Noctiflux.",
        "extensions": AUDIO_EXTS, "kind": "audio_copy", "output_ext": "", "ratio": None,
        "build": _blueprint_loudness,
    },
    "tag_tidy": {
        "title": "Tidy tags",
        "summary": "Normalise common tags (artist, title, album, year) in one pass.",
        "extensions": AUDIO_EXTS, "kind": "audio_copy", "output_ext": "", "ratio": None,
        "build": _blueprint_tag_tidy,
    },
    "listening_mp3": {
        "title": "Listening copy (MP3 320)",
        "summary": "An MP3 copy for phones, cars and other devices. Usually kept beside, not as a replacement.",
        "extensions": AUDIO_EXTS, "kind": "audio_copy", "output_ext": ".mp3", "ratio": None,
        "build": _blueprint_mp3,
    },
    "artwork_webp": {
        "title": "Artwork to WebP",
        "summary": "Pack covers and screenshots as WebP at quality 85.",
        "extensions": IMAGE_EXTS, "kind": "image", "output_ext": ".webp", "ratio": 0.4,
        "build": _blueprint_artwork,
    },
    "manual_text": {
        "title": "Text from PDF manuals",
        "summary": "Extract the text of PDF manuals so vendor and product names can feed identification and search.",
        "extensions": (".pdf",), "kind": "text", "output_ext": ".txt", "ratio": None,
        "build": _blueprint_manual_text,
    },
    "video_audio": {
        "title": "Audio from demo videos",
        "summary": "Pull the audio track out of vendor demo and tutorial videos so it can be previewed.",
        "extensions": VIDEO_EXTS, "kind": "audio_copy", "output_ext": "", "ratio": None,
        "build": _blueprint_video_audio,
    },
}


def use_case_catalog() -> list[dict[str, Any]]:
    return [
        {"id": key, "title": spec["title"], "summary": spec["summary"], "extensions": list(spec["extensions"]),
         "kind": spec["kind"], "output_ext": spec["output_ext"], "estimated_ratio": spec["ratio"]}
        for key, spec in USE_CASES.items()
    ]


def _check_use_case(use_case: str) -> dict[str, Any]:
    spec = USE_CASES.get(use_case)
    if spec is None:
        raise ValueError(f"Unknown use case: {use_case}")
    return spec


def build_blueprint(use_case: str, *, fmt: str = BLUEPRINT_FORMATS[0], callback_url: str = "") -> dict[str, Any]:
    """The starter blueprint for a use case, in the Noctiflux blueprint file format."""
    spec = _check_use_case(use_case)
    steps = [dict(step) for step in spec["build"]()]
    if callback_url:
        last = steps[-1]
        last.setdefault("routes", {})
        outcomes = {"file.move": "Moved", "archive.seven_zip": "Done", "archive.unpack": "Done"}
        outcome = outcomes.get(last["element"], "Done")
        if outcome not in last["routes"]:
            last["routes"] = {**last["routes"], outcome: "notify"}
            x = last["at"][0] + 264
            steps.append({
                "id": "notify", "element": "web.request", "title": "Tell Audiotheca", "at": [x, 96],
                "settings": {"url": callback_url + "?job={" + JOB_VARIABLE + "}", "method": "POST"},
            })
    return {
        "format": fmt,
        "name": f"Audiotheca: {spec['title']}",
        "summary": spec["summary"] + " Installed by Audiotheca. It writes only to the Audiotheca output folder.",
        "kind": "process",
        "enabled": True,
        "tags": ["audiotheca"],
        "steps": steps,
    }


# ── Configuration ────────────────────────────────────────────────────────────


def _default_config() -> dict[str, Any]:
    return {
        "version": 1,
        "url": "",
        "token": "",
        "verify_tls": True,
        "output_dir": "",
        "mappings": [],
        "callback_url": "",
        "callback_secret": "",
        "blueprint_format": "",
        "blueprints": {},
        "modes": {},
        "routes": [],
        "auto_refresh": True,
        "notify_batches": True,
        "automation": _default_automation(),
    }


def _default_automation() -> dict[str, Any]:
    return {
        "enabled": False,
        "folders": [],
        "interval_minutes": 60,
        "window_start": "",
        "window_end": "",
        "settle_seconds": 120,
        "max_per_pass": 200,
        "last_run": None,
        "last_result": None,
    }


def _automation(config: dict[str, Any]) -> dict[str, Any]:
    merged = _default_automation()
    raw = config.get("automation")
    if isinstance(raw, dict):
        merged.update({k: v for k, v in raw.items() if k in merged})
    return merged


def load_config() -> dict[str, Any]:
    base = _default_config()
    path = config_path()
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        if isinstance(data, dict):
            base.update({k: v for k, v in data.items() if k in base})
    if env_url := os.environ.get("AUDIOTHECA_NOCTIFLUX_URL", "").strip():
        base["url"] = env_url
    if env_token := os.environ.get("AUDIOTHECA_NOCTIFLUX_TOKEN", "").strip():
        base["token"] = env_token
    if env_out := os.environ.get("AUDIOTHECA_NOCTIFLUX_OUTPUT", "").strip():
        base["output_dir"] = env_out
    return base


def _stored_config() -> dict[str, Any]:
    """The file as saved, without environment overrides (so they are never written back)."""
    base = _default_config()
    path = config_path()
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = {}
        if isinstance(data, dict):
            base.update({k: v for k, v in data.items() if k in base})
    return base


def _save(config: dict[str, Any]) -> None:
    write_json(config_path(), config)


def _lock() -> Any:
    return locked(config_path().with_suffix(".lock"))


def is_configured(config: dict[str, Any] | None = None) -> bool:
    config = config or load_config()
    return bool(config.get("url") and config.get("token"))


def public_config() -> dict[str, Any]:
    config = load_config()
    token = str(config.get("token") or "")
    return {
        "url": config["url"],
        "token_set": bool(token),
        "token_hint": f"…{token[-4:]}" if len(token) >= 8 else ("set" if token else ""),
        "verify_tls": bool(config.get("verify_tls", True)),
        "output_dir": config["output_dir"],
        "mappings": config["mappings"],
        "callback_url": config["callback_url"],
        "callback_enabled": bool(config["callback_url"]),
        "blueprint_format": config["blueprint_format"],
        "blueprints": config["blueprints"],
        "modes": {key: config["modes"].get(key, DEFAULT_MODE) for key in USE_CASES},
        "routes": config["routes"],
        "auto_refresh": bool(config.get("auto_refresh", True)),
        "notify_batches": bool(config.get("notify_batches", True)),
        "automation": _automation(config),
        "env_overrides": sorted(
            name for name in ("AUDIOTHECA_NOCTIFLUX_URL", "AUDIOTHECA_NOCTIFLUX_TOKEN", "AUDIOTHECA_NOCTIFLUX_OUTPUT")
            if os.environ.get(name, "").strip()
        ),
        "configured": is_configured(config),
        "use_cases": use_case_catalog(),
        "output_modes": list(OUTPUT_MODES),
    }


def _validate_url(url: str) -> str:
    url = (url or "").strip().rstrip("/")
    if not url:
        return ""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("The Noctiflux address must start with http:// or https:// and name a host")
    if parsed.username or parsed.password:
        raise ValueError("Put the API token in the token field, not in the address")
    if parsed.query or parsed.fragment:
        raise ValueError("The Noctiflux address cannot have a query or fragment")
    return url


def _validate_mappings(raw: Any) -> list[dict[str, str]]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ValueError("mappings must be a list of {local, remote}")
    result = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("Each mapping needs local and remote")
        local = str(item.get("local") or "").strip()
        remote = str(item.get("remote") or "").strip()
        if not local or not remote:
            raise ValueError("Each mapping needs both a local and a remote folder")
        result.append({"local": local, "remote": remote})
    return result


def update_settings(body: dict[str, Any]) -> dict[str, Any]:
    allowed = {"url", "token", "verify_tls", "output_dir", "mappings", "callback_url", "modes", "auto_refresh",
               "notify_batches"}
    unknown = set(body) - allowed
    if unknown:
        raise ValueError("Unknown setting: " + ", ".join(sorted(unknown)))
    with _lock():
        config = _stored_config()
        if "url" in body:
            config["url"] = _validate_url(str(body["url"] or ""))
        if "token" in body:
            token = str(body["token"] or "").strip()
            if token and (len(token) < 8 or any(ch.isspace() for ch in token)):
                raise ValueError("The API token looks wrong: it needs at least 8 characters and no spaces")
            config["token"] = token
        if "verify_tls" in body:
            config["verify_tls"] = bool(body["verify_tls"])
        if "auto_refresh" in body:
            config["auto_refresh"] = bool(body["auto_refresh"])
        if "notify_batches" in body:
            config["notify_batches"] = bool(body["notify_batches"])
        if "output_dir" in body:
            config["output_dir"] = str(body["output_dir"] or "").strip()
        if "mappings" in body:
            config["mappings"] = _validate_mappings(body["mappings"])
        if "callback_url" in body:
            config["callback_url"] = _validate_url(str(body["callback_url"] or ""))
            if config["callback_url"] and not config["callback_secret"]:
                config["callback_secret"] = secrets.token_urlsafe(24)
        if "modes" in body:
            modes = body["modes"]
            if not isinstance(modes, dict):
                raise ValueError("modes must map a use case to review, beside or replace")
            for key, value in modes.items():
                _check_use_case(key)
                if value not in OUTPUT_MODES:
                    raise ValueError(f"Output mode must be one of {', '.join(OUTPUT_MODES)}")
                config["modes"][key] = value
        _save(config)
    return public_config()


def mode_for(use_case: str, override: str | None = None, config: dict[str, Any] | None = None) -> str:
    if override:
        if override not in OUTPUT_MODES:
            raise ValueError(f"Output mode must be one of {', '.join(OUTPUT_MODES)}")
        return override
    config = config or load_config()
    return str(config.get("modes", {}).get(use_case) or DEFAULT_MODE)


# ── Path mapping ─────────────────────────────────────────────────────────────


def _is_windows_path(text: str) -> bool:
    return len(text) >= 2 and (text[1] == ":" or text.startswith("\\\\"))


def _norm(text: str) -> str:
    text = text.replace("\\", "/").rstrip("/")
    return text.lower() if _is_windows_path(text) or text[1:2] == ":" else text


def _swap_prefix(path: str, src: str, dst: str) -> str | None:
    if not src:
        return None
    p, s = _norm(path), _norm(src)
    if p != s and not p.startswith(s + "/"):
        return None
    rest = path.replace("\\", "/")[len(src.replace("\\", "/").rstrip("/")):].lstrip("/")
    if _is_windows_path(dst):
        base = dst.rstrip("\\/")
        return str(PureWindowsPath(base, *rest.split("/"))) if rest else base
    base = dst.rstrip("/") or "/"
    return str(PurePosixPath(base, *rest.split("/"))) if rest else base


def to_remote(path: str, mappings: list[dict[str, str]]) -> str:
    """Translate an Audiotheca path to the path Noctiflux sees (longest local prefix wins)."""
    for item in sorted(mappings, key=lambda m: len(m["local"]), reverse=True):
        swapped = _swap_prefix(path, item["local"], item["remote"])
        if swapped is not None:
            return swapped
    return path


def to_local(path: str, mappings: list[dict[str, str]]) -> str:
    """Translate an Noctiflux path back to the path Audiotheca sees."""
    for item in sorted(mappings, key=lambda m: len(m["remote"]), reverse=True):
        swapped = _swap_prefix(path, item["remote"], item["local"])
        if swapped is not None:
            return swapped
    return path


# ── Signed client ────────────────────────────────────────────────────────────


def sign(method: str, path: str, body: bytes, token: str, *, timestamp: int | None = None,
         nonce: str | None = None) -> dict[str, str]:
    """Headers that authenticate one request to the Noctiflux signed API."""
    stamp = str(int(time.time()) if timestamp is None else timestamp)
    nonce = nonce or uuid.uuid4().hex
    body_hash = hashlib.sha256(body).hexdigest() if body else ""
    message = ":".join([method.upper(), path, stamp, nonce, body_hash]).encode()
    signature = hmac.new(token.encode(), message, hashlib.sha256).hexdigest()
    return {"X-Timestamp": stamp, "X-Nonce": nonce, "X-Signature": signature}


Transport = Callable[[str, str, dict[str, str], bytes, bool], tuple[int, bytes]]


def _urllib_transport(method: str, url: str, headers: dict[str, str], body: bytes, verify_tls: bool) -> tuple[int, bytes]:
    context = None
    if url.startswith("https://"):
        context = ssl.create_default_context()
        if not verify_tls:
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
    request = Request(url, data=body if body else None, method=method, headers=headers)
    try:
        with urlopen(request, timeout=TIMEOUT_S, context=context) as response:  # noqa: S310 - user-configured server
            return response.status, response.read()
    except HTTPError as exc:
        return exc.code, exc.read() or b""


_transport: Transport = _urllib_transport


def set_transport(transport: Transport | None) -> None:
    """Swap the HTTP transport (tests use an in-process fake server)."""
    global _transport
    _transport = transport or _urllib_transport


def _air_gapped() -> bool:
    try:
        from runtime_policy import is_air_gap
    except ImportError:
        return False
    return bool(is_air_gap())


def call(method: str, path: str, payload: Any = None, *, config: dict[str, Any] | None = None) -> Any:
    """One signed request. Returns the decoded JSON, or None for an empty reply."""
    if _air_gapped():
        raise NoctifluxError("Air-gap mode is on, so Audiotheca does not contact Noctiflux.")
    config = config or load_config()
    if not is_configured(config):
        raise NoctifluxError("Set the Noctiflux address and API token first.")
    body = b"" if payload is None else json.dumps(payload, separators=(",", ":")).encode()
    headers = sign(method, path, body, str(config["token"]))
    headers["Accept"] = "application/json"
    if body:
        headers["Content-Type"] = "application/json"
    url = str(config["url"]).rstrip("/") + path
    try:
        status, raw = _transport(method.upper(), url, headers, body, bool(config.get("verify_tls", True)))
    except (URLError, OSError, ssl.SSLError) as exc:
        reason = getattr(exc, "reason", exc)
        raise NoctifluxError(f"Could not reach Noctiflux at {config['url']}: {reason}") from exc
    text = raw.decode("utf-8", errors="replace") if raw else ""
    data: Any = None
    if text:
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = text
    if status >= 400:
        message = data.get("error") if isinstance(data, dict) else (text[:200] or f"HTTP {status}")
        if status == 401:
            message = f"Noctiflux refused the signature: {message}. Check the API token and that both clocks are right."
        raise NoctifluxError(str(message), status=status)
    return data


def test_connection() -> dict[str, Any]:
    started = time.monotonic()
    status = call("GET", "/api/status")
    elapsed = round((time.monotonic() - started) * 1000)
    return {"ok": True, "latency_ms": elapsed, "status": status}


# ── Starter blueprints ───────────────────────────────────────────────────────


def _callback_full_url(config: dict[str, Any]) -> str:
    if not config.get("callback_url") or not config.get("callback_secret"):
        return ""
    return f"{config['callback_url']}{CALLBACK_PATH}/{config['callback_secret']}"


def blueprint_status() -> dict[str, Any]:
    """Which starter blueprints are installed on the server, by id."""
    config = load_config()
    remote = call("GET", "/api/blueprints", config=config)
    items = remote if isinstance(remote, list) else (remote or {}).get("blueprints", []) if isinstance(remote, dict) else []
    by_id = {str(item.get("id")): item for item in items if isinstance(item, dict)}
    result = []
    for key, spec in USE_CASES.items():
        uid = str(config["blueprints"].get(key) or "")
        found = by_id.get(uid) if uid else None
        result.append({"use_case": key, "title": spec["title"], "id": uid or None,
                       "installed": found is not None, "enabled": bool(found.get("enabled", True)) if found else False,
                       "name": found.get("name") if found else None})
    return {"blueprints": result}


def _save_blueprint(blueprint: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
    formats = [config["blueprint_format"]] if config.get("blueprint_format") else list(BLUEPRINT_FORMATS)
    last_error: NoctifluxError | None = None
    for fmt in formats:
        candidate = {**blueprint, "format": fmt}
        try:
            saved = call("PUT", "/api/blueprints", candidate, config=config)
        except NoctifluxError as exc:
            last_error = exc
            if exc.status == 400 and "blueprint" in str(exc).lower() and "not a" in str(exc).lower():
                continue
            raise
        if config.get("blueprint_format") != fmt:
            with _lock():
                stored = _stored_config()
                stored["blueprint_format"] = fmt
                _save(stored)
            config["blueprint_format"] = fmt
        return saved if isinstance(saved, dict) else {}
    raise last_error or NoctifluxError("Noctiflux did not accept the blueprint")


def install_blueprints(use_cases: list[str] | None = None) -> dict[str, Any]:
    """Create or update the starter blueprints. Existing ones become a new revision."""
    config = load_config()
    keys = use_cases or list(USE_CASES)
    results = []
    for key in keys:
        _check_use_case(key)
        blueprint = build_blueprint(key, callback_url=_callback_full_url(config))
        if existing := config["blueprints"].get(key):
            blueprint["id"] = existing
        try:
            saved = _save_blueprint(blueprint, config)
        except NoctifluxError as exc:
            if exc.status == 404 and blueprint.get("id"):
                blueprint.pop("id")
                try:
                    saved = _save_blueprint(blueprint, config)
                except NoctifluxError as again:
                    results.append({"use_case": key, "ok": False, "error": str(again)})
                    continue
            else:
                results.append({"use_case": key, "ok": False, "error": str(exc)})
                continue
        uid = str(saved.get("id") or blueprint.get("id") or "")
        if not uid:
            results.append({"use_case": key, "ok": False, "error": "Noctiflux did not return a blueprint id"})
            continue
        with _lock():
            stored = _stored_config()
            stored["blueprints"][key] = uid
            _save(stored)
        config["blueprints"][key] = uid
        results.append({"use_case": key, "ok": True, "id": uid, "revision": saved.get("revision")})
    return {"results": results, "installed": sum(1 for r in results if r["ok"])}


def set_blueprint(use_case: str, blueprint_id: str | None) -> dict[str, Any]:
    """Point a use case at a blueprint of the user's own instead of the starter."""
    _check_use_case(use_case)
    with _lock():
        stored = _stored_config()
        if blueprint_id:
            stored["blueprints"][use_case] = str(uuid.UUID(str(blueprint_id)))
        else:
            stored["blueprints"].pop(use_case, None)
        _save(stored)
    return public_config()


# ── Routing rules ────────────────────────────────────────────────────────────


def _validate_route(raw: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("A route is an object")
    name = str(raw.get("name") or "").strip()
    if not name:
        raise ValueError("A route needs a name")
    use_cases = raw.get("use_cases") or ([raw["use_case"]] if raw.get("use_case") else [])
    if not isinstance(use_cases, list) or not use_cases:
        raise ValueError("A route needs at least one use case")
    for key in use_cases:
        _check_use_case(str(key))
    match = raw.get("match") or {}
    if not isinstance(match, dict):
        raise ValueError("match must be an object")
    exts = [("." + str(e).strip().lower().lstrip(".")) for e in (match.get("extensions") or []) if str(e).strip()]
    patterns = [str(p).strip() for p in (match.get("patterns") or []) if str(p).strip()]
    under = [str(p).strip() for p in (match.get("under") or []) if str(p).strip()]

    def _mb(value: Any, label: str) -> float | None:
        if value in (None, ""):
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            raise ValueError(f"{label} must be a number of megabytes") from None
        if number < 0:
            raise ValueError(f"{label} cannot be negative")
        return number

    mode = raw.get("mode") or None
    if mode is not None and mode not in OUTPUT_MODES:
        raise ValueError(f"Output mode must be one of {', '.join(OUTPUT_MODES)}")
    worker = raw.get("worker") or None
    if worker is not None:
        worker = str(uuid.UUID(str(worker)))
    return {
        "id": str(raw.get("id") or uuid.uuid4().hex[:10]),
        "name": name,
        "enabled": bool(raw.get("enabled", True)),
        "use_cases": [str(k) for k in use_cases],
        "match": {"extensions": exts, "patterns": patterns, "under": under,
                  "min_mb": _mb(match.get("min_mb"), "min_mb"), "max_mb": _mb(match.get("max_mb"), "max_mb")},
        "mode": mode,
        "worker": worker,
        "stop": bool(raw.get("stop", True)),
        "auto": bool(raw.get("auto", False)),
    }


def save_routes(routes: list[dict[str, Any]]) -> dict[str, Any]:
    if not isinstance(routes, list):
        raise ValueError("routes must be a list")
    clean = [_validate_route(route) for route in routes]
    ids = [r["id"] for r in clean]
    if len(ids) != len(set(ids)):
        raise ValueError("Two routes share an id")
    with _lock():
        stored = _stored_config()
        stored["routes"] = clean
        _save(stored)
    return public_config()


def _size_mb(path: str) -> float | None:
    try:
        return os.path.getsize(path) / (1024 * 1024)
    except OSError:
        return None


def route_matches(route: dict[str, Any], path: str, size_mb: float | None) -> bool:
    match = route.get("match") or {}
    name = path.replace("\\", "/").rsplit("/", 1)[-1]
    exts = match.get("extensions") or []
    if exts and not any(name.lower().endswith(ext) for ext in exts):
        return False
    patterns = match.get("patterns") or []
    if patterns and not any(fnmatch.fnmatch(name.lower(), p.lower()) for p in patterns):
        return False
    under = match.get("under") or []
    if under:
        p = _norm(path)
        if not any(p == _norm(u) or p.startswith(_norm(u) + "/") for u in under):
            return False
    if match.get("min_mb") is not None and (size_mb is None or size_mb < match["min_mb"]):
        return False
    if match.get("max_mb") is not None and (size_mb is None or size_mb > match["max_mb"]):
        return False
    return True


def plan_routes(paths: list[str], *, routes: list[dict[str, Any]] | None = None,
                auto_only: bool = False) -> dict[str, Any]:
    """Which use cases each path would be sent to. A route can fan out to several use cases;
    a route with ``stop`` off lets later routes add more."""
    config = load_config()
    routes = config["routes"] if routes is None else [_validate_route(r) for r in routes]
    planned: list[dict[str, Any]] = []
    unmatched: list[str] = []
    for path in paths:
        size = _size_mb(path)
        sends: list[dict[str, Any]] = []
        for route in routes:
            if not route.get("enabled", True) or (auto_only and not route.get("auto")):
                continue
            if not route_matches(route, path, size):
                continue
            for key in route["use_cases"]:
                if any(s["use_case"] == key for s in sends):
                    continue
                if not any(path.lower().endswith(ext) for ext in USE_CASES[key]["extensions"]):
                    continue
                sends.append({"use_case": key, "mode": mode_for(key, route.get("mode"), config),
                              "worker": route.get("worker"), "route": route["name"]})
            if route.get("stop", True) and sends:
                break
        if sends:
            planned.append({"path": path, "size_mb": None if size is None else round(size, 2), "sends": sends})
        else:
            unmatched.append(path)
    return {"planned": planned, "unmatched": unmatched,
            "sends": sum(len(p["sends"]) for p in planned)}


# ── Jobs ledger ──────────────────────────────────────────────────────────────


_JOBS_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""
_jobs_ready: set[str] = set()


@contextmanager
def _jobs_db(*, write: bool = False) -> Iterator[sqlite3.Connection]:
    """The jobs table. A job changes many times in its life and a send adds hundreds at once,
    so each change touches one row instead of rewriting one file that holds them all."""
    path = jobs_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0, isolation_level=None)
    try:
        if str(path) not in _jobs_ready or not conn.execute(
                "SELECT 1 FROM sqlite_master WHERE name = 'jobs'").fetchone():
            conn.executescript(_JOBS_SCHEMA)
            _import_json_jobs(conn)
            _jobs_ready.add(str(path))
        if write:
            # Take the write lock before reading, so a check-then-change is one step even
            # with another API process on the same data folder.
            conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            if write:
                conn.execute("ROLLBACK")
            raise
        if write:
            conn.execute("COMMIT")
    finally:
        conn.close()


def _import_json_jobs(conn: sqlite3.Connection) -> None:
    """Bring in the jobs file that earlier versions kept, once."""
    if conn.execute("SELECT 1 FROM meta WHERE key = 'json_imported'").fetchone():
        return
    legacy = jobs_path()
    rows: list[dict[str, Any]] = []
    if legacy.is_file():
        try:
            data = json.loads(legacy.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            data = []
        rows = [row for row in data if isinstance(row, dict) and row.get("id")] if isinstance(data, list) else []
    conn.execute("BEGIN IMMEDIATE")
    try:
        if not conn.execute("SELECT 1 FROM meta WHERE key = 'json_imported'").fetchone():
            conn.executemany("INSERT OR IGNORE INTO jobs (id, state, data) VALUES (?, ?, ?)",
                             [(str(row["id"]), str(row.get("state") or ""), json.dumps(row)) for row in rows])
            conn.execute("INSERT INTO meta (key, value) VALUES ('json_imported', ?)", (_now_iso(),))
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def _load_jobs(states: set[str] | None = None) -> list[dict[str, Any]]:
    """Jobs, oldest first. With ``states``, only jobs in those states."""
    with _jobs_db() as conn:
        if states:
            marks = ",".join("?" * len(states))
            found = conn.execute(f"SELECT data FROM jobs WHERE state IN ({marks}) ORDER BY seq", sorted(states))
        else:
            found = conn.execute("SELECT data FROM jobs ORDER BY seq")
        return [json.loads(row[0]) for row in found]


def _add_jobs(jobs: list[dict[str, Any]]) -> None:
    with _jobs_db(write=True) as conn:
        conn.executemany("INSERT INTO jobs (id, state, data) VALUES (?, ?, ?)",
                         [(job["id"], job["state"], json.dumps(job)) for job in jobs])
        extra = conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] - MAX_JOBS
        if extra > 0:
            # Drop the oldest finished jobs; one still in progress is never dropped.
            marks = ",".join("?" * len(FINAL_STATES))
            conn.execute(
                f"DELETE FROM jobs WHERE seq IN (SELECT seq FROM jobs WHERE state IN ({marks}) ORDER BY seq LIMIT ?)",
                [*sorted(FINAL_STATES), extra])


def list_jobs(*, state: str | None = None, limit: int = 200) -> dict[str, Any]:
    everything = _load_jobs()
    jobs = everything
    if state:
        wanted = set(state.split(","))
        jobs = [j for j in jobs if j.get("state") in wanted]
    jobs = sorted(jobs, key=lambda j: j.get("created", ""), reverse=True)
    counts: dict[str, int] = {}
    saved = 0
    for job in everything:
        counts[job.get("state", "?")] = counts.get(job.get("state", "?"), 0) + 1
        if job.get("state") == "applied" and job.get("mode") == "replace":
            saved += max(0, int(job.get("original_bytes") or 0) - int(job.get("final_bytes") or 0))
    return {"jobs": jobs[: max(1, min(limit, 2000))], "counts": counts, "bytes_saved": saved}


def get_job(job_id: str) -> dict[str, Any] | None:
    with _jobs_db() as conn:
        row = conn.execute("SELECT data FROM jobs WHERE id = ?", (job_id,)).fetchone()
    return json.loads(row[0]) if row else None


def _update_job(job_id: str, *, expect: set[str] | None = None, **changes: Any) -> dict[str, Any] | None:
    """Change a job. With ``expect`` the change is made only while the job is in one of those
    states, so a slow status check cannot write over a newer decision. Returns None otherwise."""
    with _jobs_db(write=True) as conn:
        row = conn.execute("SELECT data FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            return None
        job = json.loads(row[0])
        if expect is not None and job.get("state") not in expect:
            return None
        job.update(changes)
        job["updated"] = _now_iso()
        conn.execute("UPDATE jobs SET state = ?, data = ? WHERE id = ?",
                     (str(job.get("state") or ""), json.dumps(job), job_id))
        return job


def _settle_lock() -> Any:
    """Held while a result is verified, applied or discarded. Status checks run from the page,
    the background loop and the callback at once; without this two of them act on one job."""
    return locked(report_dir() / "noctiflux_settle.lock")


def _job_output_dir(config: dict[str, Any], job_id: str) -> Path:
    return Path(config["output_dir"]) / job_id


def _estimate(use_case: str, size_bytes: int | None) -> int | None:
    ratio = USE_CASES[use_case]["ratio"]
    if ratio is None or size_bytes is None:
        return None
    return int(size_bytes * ratio)


def send(items: list[dict[str, Any]], *, dry_run: bool = True, source: str = "manual") -> dict[str, Any]:
    """Queue files on Noctiflux. Each item is {path, use_case, mode?, worker?, route?}.

    A dry run contacts nothing and returns what would be sent with estimated sizes."""
    config = load_config()
    if not config.get("output_dir"):
        raise ValueError("Choose an output folder for Noctiflux results first.")
    planned = []
    for item in items:
        path = str(item.get("path") or "")
        use_case = str(item.get("use_case") or "")
        spec = _check_use_case(use_case)
        if not any(path.lower().endswith(ext) for ext in spec["extensions"]):
            raise ValueError(f"{spec['title']} does not take {Path(path).suffix or 'files without an extension'}: {path}")
        mode = mode_for(use_case, item.get("mode"), config)
        worker = item.get("worker") or None
        if worker:
            worker = str(uuid.UUID(str(worker)))
        try:
            stat = os.stat(path)
            size, mtime = stat.st_size, stat.st_mtime
        except OSError:
            size, mtime = None, None
        planned.append({"source_mtime": mtime, "path": path, "remote_path": to_remote(path, config["mappings"]), "use_case": use_case,
                        "mode": mode, "worker": worker, "route": item.get("route"), "original_bytes": size,
                        "estimated_bytes": _estimate(use_case, size)})
    if dry_run:
        total = sum(p["original_bytes"] or 0 for p in planned)
        est = [p for p in planned if p["estimated_bytes"] is not None]
        return {"dry_run": True, "planned": planned, "files": len(planned), "original_bytes": total,
                "estimated_saving": sum((p["original_bytes"] or 0) - p["estimated_bytes"] for p in est)}
    missing = sorted({p["use_case"] for p in planned if not config["blueprints"].get(p["use_case"])})
    if missing:
        raise ValueError("Install or choose a blueprint first for: " + ", ".join(USE_CASES[m]["title"] for m in missing))
    results = []
    batch_id = uuid.uuid4().hex[:10]
    for p in planned:
        job_id = uuid.uuid4().hex[:12]
        out_dir = _job_output_dir(config, job_id)
        job = {"id": job_id, "created": _now_iso(), "updated": _now_iso(), "state": "sending",
               "use_case": p["use_case"], "mode": p["mode"], "route": p["route"], "worker": p["worker"],
               "local_path": p["path"], "remote_path": p["remote_path"], "output_dir": str(out_dir),
               "remote_output": to_remote(str(out_dir), config["mappings"]),
               "blueprint": config["blueprints"][p["use_case"]], "remote_id": None, "remote_status": None,
               "failure": None, "original_bytes": p["original_bytes"], "final_bytes": None, "outputs": [],
               "verify": None, "applied": None, "batch": batch_id, "source": source,
               "source_mtime": p["source_mtime"]}
        _add_jobs([job])
        payload: dict[str, Any] = {"paths": [p["remote_path"]], "blueprint": job["blueprint"],
                                   "variables": {JOB_VARIABLE: job_id, OUTPUT_VARIABLE: job["remote_output"]}}
        if p["worker"]:
            payload["worker"] = p["worker"]
        try:
            call("POST", "/api/files", payload, config=config)
        except NoctifluxError as exc:
            _update_job(job_id, expect={"sending"}, state="error", failure=str(exc))
            results.append({"id": job_id, "path": p["path"], "ok": False, "error": str(exc)})
            continue
        _update_job(job_id, expect={"sending"}, state="sent")
        results.append({"id": job_id, "path": p["path"], "ok": True})
    _record_batch(batch_id, source, [r["id"] for r in results])
    check_batches()
    return {"dry_run": False, "batch": batch_id, "results": results, "sent": sum(1 for r in results if r["ok"])}


_REMOTE_STATE = {"queued": "processing", "processing": "processing", "on_hold": "processing",
                 "out_of_schedule": "processing", "disabled": "processing", "done": "done", "failed": "failed"}


def _find_remote(job: dict[str, Any], config: dict[str, Any]) -> dict[str, Any] | None:
    found = call("POST", "/api/files/search",
                 {"path": job["remote_path"], "order": "newest", "limit": 50}, config=config)
    for record in found or []:
        variables = record.get("variables") or {}
        if str(variables.get(JOB_VARIABLE, "")) == job["id"]:
            return record
    return None


def _list_outputs(out_dir: Path) -> list[str]:
    if not out_dir.is_dir():
        return []
    outputs = []
    for child in sorted(out_dir.iterdir()):
        if child.name == SCRATCH_DIR:
            continue
        outputs.append(str(child))
    return outputs


def _tree_bytes(path: Path) -> int:
    if path.is_file():
        return path.stat().st_size
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += (Path(root) / name).stat().st_size
            except OSError:
                pass
    return total


def refresh(job_ids: list[str] | None = None) -> dict[str, Any]:
    """Ask Noctiflux how the active jobs are doing, then verify and settle finished ones."""
    config = load_config()
    jobs = _load_jobs(ACTIVE_STATES)
    if job_ids:
        wanted = set(job_ids)
        jobs = [j for j in jobs if j["id"] in wanted]
    if not jobs:
        return {"checked": 0, "changed": []}
    for job in jobs:
        if not job.get("remote_id"):
            record = _find_remote(job, config)
            if record:
                job["remote_id"] = record.get("id")
                _update_job(job["id"], remote_id=job["remote_id"])
    known = [j for j in jobs if j.get("remote_id")]
    records: dict[str, dict[str, Any]] = {}
    for start in range(0, len(known), 100):
        chunk = [j["remote_id"] for j in known[start:start + 100]]
        for record in call("POST", "/api/files/lookup", {"ids": chunk}, config=config) or []:
            records[str(record.get("id"))] = record
    changed = []
    for job in known:
        record = records.get(str(job["remote_id"]))
        if not record:
            continue
        remote_status = str(record.get("status") or "queued")
        state = _REMOTE_STATE.get(remote_status, "processing")
        changes: dict[str, Any] = {"remote_status": remote_status}
        if state == "failed":
            changes.update(state="failed", failure=record.get("failure") or "Noctiflux reported a failure")
        elif state == "done":
            outputs = _list_outputs(Path(job["output_dir"]))
            if not outputs:
                changes.update(state="no_output",
                               failure="Noctiflux finished without writing a result (for example, already in that format).")
            else:
                final = sum(_tree_bytes(Path(o)) for o in outputs)
                changes.update(state="done", outputs=outputs, final_bytes=final)
        else:
            changes["state"] = "processing"
        if changes.get("state") != job.get("state") or remote_status != job.get("remote_status"):
            updated = _update_job(job["id"], expect=ACTIVE_STATES, **changes)
            if updated:
                changed.append(updated["id"])
                if updated["state"] == "done":
                    settle(updated["id"])
    check_batches()
    return {"checked": len(jobs), "changed": changed}


def nudge(job_id: str) -> dict[str, Any]:
    """Called when Noctiflux's callback step reports a job; only triggers a refresh."""
    job = get_job(job_id)
    if job is None or job.get("state") not in ACTIVE_STATES:
        return {"ok": True, "refreshed": False}
    return {"ok": True, "refreshed": True, **refresh([job_id])}


# ── Verification ─────────────────────────────────────────────────────────────


def _duration_seconds(path: Path) -> float | None:
    try:
        from mutagen import File as MutagenFile  # type: ignore[import-untyped]

        info = getattr(MutagenFile(str(path)), "info", None)
        if info is not None and getattr(info, "length", 0):
            return float(info.length)
    except Exception:  # noqa: BLE001 - optional dependency, any failure falls through
        pass
    try:
        with wave.open(str(path), "rb") as handle:
            rate = handle.getframerate()
            if rate:
                return handle.getnframes() / float(rate)
    except (OSError, EOFError, wave.Error):
        pass
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    try:
        out = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
            capture_output=True, text=True, timeout=30, check=False,
        )
        return float(out.stdout.strip()) if out.stdout.strip() else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _archive_files(path: Path) -> set[str] | None:
    try:
        import archive_peek
    except ImportError:
        return None
    try:
        names, error = archive_peek.peek_archive(path, archive_peek.find_7z(), limit=100000)
    except Exception:  # noqa: BLE001 - listing tools vary by platform
        return None
    if error:
        return None
    return {n.replace("\\", "/").strip("/").lower() for n in names if n and not n.endswith(("/", "\\"))}


def verify(job: dict[str, Any]) -> dict[str, Any]:
    """Audiotheca's own checks on an Noctiflux result, independent of what Noctiflux reported."""
    spec = USE_CASES[job["use_case"]]
    checks: list[dict[str, Any]] = []
    outputs = [Path(o) for o in job.get("outputs") or []]
    source = Path(job["local_path"])

    def add(name: str, ok: bool | None, detail: str) -> None:
        checks.append({"check": name, "ok": ok, "detail": detail})

    add("output", bool(outputs) and all(o.exists() for o in outputs),
        f"{len(outputs)} item(s) in the output folder" if outputs else "nothing in the output folder")
    files = [o for o in outputs if o.is_file()]
    if files:
        add("not_empty", all(o.stat().st_size > 0 for o in files), "every output file has data")
    kind = spec["kind"]
    if kind in {"audio", "audio_copy"} and len(files) == 1 and source.is_file():
        a, b = _duration_seconds(source), _duration_seconds(files[0])
        if a is None or b is None:
            add("length", None, "length could not be read (install mutagen or ffprobe)")
        else:
            tolerance = 0.1 if kind == "audio" else 0.5
            add("length", abs(a - b) <= tolerance, f"{a:.2f} s before, {b:.2f} s after")
    if kind == "audio" and len(files) != 1:
        add("single_output", False, "expected exactly one converted file")
    if kind == "archive":
        packed = [o for o in files if o.suffix.lower() == ".7z"]
        if len(packed) != 1:
            add("single_output", False, "expected exactly one .7z archive")
        elif source.is_file():
            before, after = _archive_files(source), _archive_files(packed[0])
            if before is None or after is None:
                add("contents", None, "archive contents could not be listed (install 7-Zip)")
            else:
                add("contents", before == after, f"{len(after)} of {len(before)} files present after repacking")
    if spec["ratio"] is not None and spec["ratio"] < 1 and job.get("original_bytes") and job.get("final_bytes") is not None:
        smaller = int(job["final_bytes"]) < int(job["original_bytes"])
        add("smaller", smaller, f"{job['final_bytes']} bytes after, {job['original_bytes']} before")
    if source.exists() is False:
        add("original", False, "the original is no longer at its path")
    failed = [c for c in checks if c["ok"] is False]
    unknown = [c for c in checks if c["ok"] is None]
    return {"ok": not failed, "complete": not unknown, "checks": checks, "checked_at": _now_iso()}


def settle(job_id: str) -> dict[str, Any] | None:
    """Verify a finished job, then follow its output mode."""
    with _settle_lock():
        job = get_job(job_id)
        if job is None or job.get("state") != "done":
            return job
        result = verify(job)
        if not result["ok"]:
            return _update_job(job_id, expect={"done"}, state="rejected", verify=result,
                               failure="Audiotheca's checks did not pass; nothing was changed.") or get_job(job_id)
        job = _update_job(job_id, expect={"done"}, state="verified", verify=result)
        if job is None:
            return get_job(job_id)
        if job["mode"] in {"beside", "replace"} and result["complete"]:
            try:
                return _apply_locked(job_id, mode=None, decided_by="mode")
            except ValueError as exc:
                return _update_job(job_id, expect={"verified"}, failure=str(exc)) or get_job(job_id)
        return job


# ── Applying results ─────────────────────────────────────────────────────────


def _free_name(target: Path) -> Path:
    if not target.exists():
        return target
    stem, suffix = target.stem, target.suffix
    n = 1
    while True:
        candidate = target.with_name(f"{stem} ({n}){suffix}")
        if not candidate.exists():
            return candidate
        n += 1


def _library_root_for(path: Path) -> Path | None:
    try:
        from api.security import library_roots
    except ImportError:
        return None
    best: Path | None = None
    for root in library_roots():
        try:
            path.resolve().relative_to(Path(root).resolve())
        except (ValueError, OSError):
            continue
        if best is None or len(str(root)) > len(str(best)):
            best = Path(root)
    return best


def apply(job_id: str, *, mode: str | None = None, decided_by: str = "user") -> dict[str, Any]:
    """Put a verified result where the chosen mode says. ``replace`` stages the original in
    ``_delete-canidates`` through the transaction ledger, so it can be recovered."""
    with _settle_lock():
        result = _apply_locked(job_id, mode=mode, decided_by=decided_by)
    if decided_by == "user":
        check_batches()
    return result


def _undo_partial(batch_id: str) -> bool:
    """Put back what an apply that failed part way already moved."""
    from audiotheca.transaction_ledger import rollback_batch

    try:
        return bool(rollback_batch(batch_id).get("ok"))
    except (OSError, ValueError):
        return False


def _apply_locked(job_id: str, *, mode: str | None, decided_by: str) -> dict[str, Any]:
    from audiotheca.transaction_ledger import guarded_move

    job = get_job(job_id)
    if job is None:
        raise KeyError(job_id)
    if job.get("state") != "verified":
        raise ValueError("Only a verified result can be applied")
    mode = mode or job["mode"]
    if mode not in {"beside", "replace"}:
        raise ValueError("Choose beside or replace to apply a result")
    source = Path(job["local_path"])
    outputs = [Path(o) for o in job.get("outputs") or []]
    if not outputs:
        raise ValueError("The result has no files")
    batch_id = f"noctiflux-{job_id}"
    placed: list[str] = []
    staged = None
    if mode == "replace":
        if len(outputs) != 1 or not outputs[0].is_file():
            raise ValueError("Replace needs exactly one result file")
        root = _library_root_for(source)
        if root is None:
            raise ValueError("The original is not under a library root, so it cannot be staged")
        delete_dir = root / "_delete-canidates"
        delete_dir.mkdir(parents=True, exist_ok=True)
        dst = _free_name(delete_dir / source.name)
        ok, error = guarded_move(source, dst, batch_id=batch_id, op="noctiflux_replace_stage",
                                 meta={"job": job_id, "use_case": job["use_case"]})
        if not ok:
            raise ValueError(f"Could not stage the original: {error}")
        staged = str(dst)
        target = _free_name(source.with_suffix(outputs[0].suffix or source.suffix))
        ok, error = guarded_move(outputs[0], target, batch_id=batch_id, op="noctiflux_replace_place",
                                 meta={"job": job_id})
        if not ok:
            if _undo_partial(batch_id):
                raise ValueError(f"The result could not be placed, so the original was put back: {error}")
            raise ValueError(f"The original is in {staged}, but the result could not be placed: {error}")
        placed.append(str(target))
    else:
        for out in outputs:
            target = _free_name(source.parent / out.name)
            ok, error = guarded_move(out, target, batch_id=batch_id, op="noctiflux_place_beside",
                                     meta={"job": job_id})
            if not ok:
                if placed:
                    _undo_partial(batch_id)
                raise ValueError(f"Could not place {out.name}: {error}")
            placed.append(str(target))
    _cleanup_output(Path(job["output_dir"]))
    return _update_job(job_id, state="applied", mode=mode,
                       applied={"mode": mode, "placed": placed, "staged_original": staged, "batch_id": batch_id,
                                "decided_by": decided_by, "at": _now_iso()}) or {}


def _cleanup_output(out_dir: Path) -> None:
    config = load_config()
    base = Path(config.get("output_dir") or "")
    try:
        if base and out_dir.resolve().is_relative_to(base.resolve()) and out_dir.resolve() != base.resolve():
            shutil.rmtree(out_dir, ignore_errors=True)
    except OSError:
        pass


def discard(job_id: str) -> dict[str, Any]:
    """Drop a result. Only the job's own output folder is removed; the original is untouched."""
    job = get_job(job_id)
    if job is None:
        raise KeyError(job_id)
    if job.get("state") in ACTIVE_STATES:
        try:
            if job.get("remote_id"):
                call("POST", "/api/files/cancel", {"ids": [job["remote_id"]]})
        except NoctifluxError:
            pass
    with _settle_lock():
        job = get_job(job_id) or job
        if job.get("state") == "applied":
            raise ValueError("This result was already applied; undo it from the transaction ledger instead")
        _cleanup_output(Path(job["output_dir"]))
        result = _update_job(job_id, state="discarded") or {}
    check_batches()
    return result


def retry(job_id: str) -> dict[str, Any]:
    job = get_job(job_id)
    if job is None:
        raise KeyError(job_id)
    if job.get("state") not in {"failed", "error", "rejected", "no_output", "discarded"}:
        raise ValueError("Only a failed or discarded job can be sent again")
    result = send([{"path": job["local_path"], "use_case": job["use_case"], "mode": job["mode"],
                    "worker": job.get("worker"), "route": job.get("route")}], dry_run=False, source="retry")
    return result


def check_callback_secret(secret: str) -> bool:
    expected = str(load_config().get("callback_secret") or "")
    return bool(expected) and hmac.compare_digest(expected.encode(), (secret or "").encode())


# ── Batches and notifications ────────────────────────────────────────────────

SETTLED_STATES = FINAL_STATES | {"verified"}


def _load_batches() -> list[dict[str, Any]]:
    path = batches_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return data if isinstance(data, list) else []


def _batches_lock() -> Any:
    return locked(batches_path().with_suffix(".lock"))


def _record_batch(batch_id: str, source: str, job_ids: list[str]) -> None:
    if not job_ids:
        return
    with _batches_lock():
        batches = _load_batches()
        batches.append({"id": batch_id, "created": _now_iso(), "source": source, "jobs": job_ids,
                        "finished": None, "summary": None})
        write_json(batches_path(), batches[-MAX_BATCHES:])


def list_batches(limit: int = 50) -> list[dict[str, Any]]:
    return sorted(_load_batches(), key=lambda b: b.get("created", ""), reverse=True)[: max(1, min(limit, MAX_BATCHES))]


def _summarize(jobs: list[dict[str, Any]]) -> dict[str, Any]:
    counts: dict[str, int] = {}
    saved = 0
    for job in jobs:
        counts[job.get("state", "?")] = counts.get(job.get("state", "?"), 0) + 1
        if job.get("state") == "applied" and job.get("mode") == "replace":
            saved += max(0, int(job.get("original_bytes") or 0) - int(job.get("final_bytes") or 0))
    return {"files": len(jobs), "counts": counts, "bytes_saved": saved}


_SOURCE_LABEL = {"manual": "Send", "auto": "Automatic send", "retry": "Retry"}


def compose_batch_message(batch: dict[str, Any], summary: dict[str, Any]) -> tuple[str, str]:
    counts = summary["counts"]
    files = summary["files"]
    title = f"Noctiflux finished {files} file{'s' if files != 1 else ''}"
    lines = [f"{_SOURCE_LABEL.get(batch.get('source', ''), 'Send')} from {batch.get('created', '')[:16].replace('T', ' ')} UTC"]
    labels = [("applied", "applied"), ("verified", "waiting for your review"), ("rejected", "rejected by Audiotheca's checks"),
              ("failed", "failed in Noctiflux"), ("error", "could not be sent"), ("no_output", "had nothing to do"),
              ("discarded", "discarded")]
    for key, label in labels:
        if counts.get(key):
            lines.append(f"- {counts[key]} {label}")
    if summary["bytes_saved"]:
        lines.append(f"Saved {summary['bytes_saved'] / (1024 * 1024):.1f} MB")
    return title, "\n".join(lines)


def check_batches() -> list[str]:
    """Mark batches whose jobs have all settled, and send one notification for each."""
    jobs = {j.get("id"): j for j in _load_jobs()}
    finished: list[tuple[dict[str, Any], dict[str, Any]]] = []
    with _batches_lock():
        batches = _load_batches()
        changed = False
        for batch in batches:
            if batch.get("finished"):
                continue
            members = [jobs[i] for i in batch.get("jobs", []) if i in jobs]
            if members and any(m.get("state") not in SETTLED_STATES for m in members):
                continue
            summary = _summarize(members)
            batch["finished"] = _now_iso()
            batch["summary"] = summary
            finished.append((batch, summary))
            changed = True
        if changed:
            write_json(batches_path(), batches)
    if finished and load_config().get("notify_batches", True):
        try:
            from audiotheca import notify

            for batch, summary in finished:
                if summary["files"]:
                    title, body = compose_batch_message(batch, summary)
                    notify.send(title, body)
        except Exception:  # noqa: BLE001 - a notifier outage must not break the bridge
            pass
    return [b["id"] for b, _ in finished]


# ── Automatic sends (watch folders) ──────────────────────────────────────────

_SKIP_DIRS = {"_delete-canidates", SCRATCH_DIR, ".git", "@eaDir", "#recycle", "$RECYCLE.BIN"}


def _hhmm(value: Any, label: str) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    try:
        hours, minutes = (int(part) for part in text.split(":", 1))
    except ValueError:
        raise ValueError(f"{label} must look like 01:30") from None
    if not (0 <= hours < 24 and 0 <= minutes < 60):
        raise ValueError(f"{label} must be a time of day")
    return f"{hours:02d}:{minutes:02d}"


def update_automation(body: dict[str, Any]) -> dict[str, Any]:
    """Save watch-folder settings. Folder paths must already be checked by the caller."""
    allowed = {"enabled", "folders", "interval_minutes", "window_start", "window_end", "settle_seconds", "max_per_pass"}
    unknown = set(body) - allowed
    if unknown:
        raise ValueError("Unknown automation setting: " + ", ".join(sorted(unknown)))

    def _int(key: str, low: int, high: int) -> int:
        try:
            number = int(body[key])
        except (TypeError, ValueError):
            raise ValueError(f"{key} must be a whole number") from None
        if not low <= number <= high:
            raise ValueError(f"{key} must be between {low} and {high}")
        return number

    with _lock():
        stored = _stored_config()
        auto = _automation(stored)
        if "enabled" in body:
            auto["enabled"] = bool(body["enabled"])
        if "folders" in body:
            folders = body["folders"] or []
            if not isinstance(folders, list):
                raise ValueError("folders must be a list")
            auto["folders"] = list(dict.fromkeys(str(f).strip() for f in folders if str(f).strip()))
        if "interval_minutes" in body:
            auto["interval_minutes"] = _int("interval_minutes", 5, 7 * 24 * 60)
        if "settle_seconds" in body:
            auto["settle_seconds"] = _int("settle_seconds", 0, 24 * 3600)
        if "max_per_pass" in body:
            auto["max_per_pass"] = _int("max_per_pass", 1, 5000)
        if "window_start" in body:
            auto["window_start"] = _hhmm(body["window_start"], "Start time")
        if "window_end" in body:
            auto["window_end"] = _hhmm(body["window_end"], "End time")
        if bool(auto["window_start"]) != bool(auto["window_end"]):
            raise ValueError("Set both a start and an end time, or neither")
        if auto["enabled"] and not auto["folders"]:
            raise ValueError("Add at least one watch folder before turning automatic sends on")
        stored["automation"] = auto
        _save(stored)
    return public_config()


def in_window(auto: dict[str, Any], now: datetime) -> bool:
    start, end = auto.get("window_start") or "", auto.get("window_end") or ""
    if not start or not end:
        return True
    current = now.strftime("%H:%M")
    if start <= end:
        return start <= current < end
    return current >= start or current < end


def automation_due(now: datetime | None = None) -> bool:
    config = load_config()
    auto = _automation(config)
    if not auto["enabled"] or not auto["folders"] or not is_configured(config):
        return False
    now = now or datetime.now()
    if not in_window(auto, now):
        return False
    last = auto.get("last_run")
    if not last:
        return True
    try:
        previous = datetime.fromisoformat(str(last))
    except ValueError:
        return True
    elapsed = (datetime.now(timezone.utc) - previous).total_seconds()
    return elapsed >= int(auto["interval_minutes"]) * 60


def _already_sent(jobs: list[dict[str, Any]]) -> tuple[set[tuple[str, str, float | None]], set[str]]:
    seen: set[tuple[str, str, float | None]] = set()
    produced: set[str] = set()
    for job in jobs:
        if job.get("state") != "error":
            seen.add((_norm(str(job.get("local_path") or "")), str(job.get("use_case") or ""),
                      job.get("source_mtime")))
        for placed in (job.get("applied") or {}).get("placed") or []:
            produced.add(_norm(str(placed)))
    return seen, produced


def _watch_candidates(folders: list[str], *, settle_seconds: int, skip: set[str], output_dir: str) -> list[str]:
    cutoff = time.time() - settle_seconds
    out_norm = _norm(output_dir) if output_dir else ""
    found: list[str] = []
    for folder in folders:
        for root, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs if d not in _SKIP_DIRS and not d.startswith(".")]
            if out_norm and (_norm(root) == out_norm or _norm(root).startswith(out_norm + "/")):
                dirs[:] = []
                continue
            for name in files:
                if name.startswith(".") or name.endswith((".part", ".crdownload", ".tmp", ".!qB")):
                    continue
                path = os.path.join(root, name)
                if _norm(path) in skip:
                    continue
                try:
                    if os.path.getmtime(path) > cutoff:
                        continue
                except OSError:
                    continue
                found.append(path)
    return sorted(found)


def auto_pass(*, dry_run: bool = False, force: bool = False) -> dict[str, Any]:
    """Send files in the watch folders that an automatic route matches and that were not sent before."""
    config = load_config()
    auto = _automation(config)
    if not force and not automation_due():
        return {"skipped": "not due"}
    if not auto["folders"]:
        return {"skipped": "no watch folders"}
    jobs = _load_jobs()
    seen, produced = _already_sent(jobs)
    candidates = _watch_candidates(auto["folders"], settle_seconds=int(auto["settle_seconds"]), skip=produced,
                                   output_dir=str(config.get("output_dir") or ""))
    plan = plan_routes(candidates, auto_only=True)
    items: list[dict[str, Any]] = []
    for entry in plan["planned"]:
        try:
            mtime = os.path.getmtime(entry["path"])
        except OSError:
            continue
        for send_spec in entry["sends"]:
            if (_norm(entry["path"]), send_spec["use_case"], mtime) in seen:
                continue
            items.append({"path": entry["path"], **send_spec})
    limit = int(auto["max_per_pass"])
    held = max(0, len(items) - limit)
    items = items[:limit]
    result: dict[str, Any] = {"at": _now_iso(), "scanned": len(candidates), "matched": len(items) + held,
                              "held_for_next_pass": held, "dry_run": dry_run}
    if items:
        try:
            sent = send(items, dry_run=dry_run, source="auto")
        except (ValueError, NoctifluxError) as exc:
            result["error"] = str(exc)
        else:
            result["sent"] = sent.get("sent", 0) if not dry_run else 0
            result["planned"] = [{"path": i["path"], "use_case": i["use_case"], "route": i.get("route")}
                                 for i in items[:50]]
            if not dry_run:
                result["batch"] = sent.get("batch")
    else:
        result["sent"] = 0
    if not dry_run:
        with _lock():
            stored = _stored_config()
            stored_auto = _automation(stored)
            stored_auto["last_run"] = result["at"]
            stored_auto["last_result"] = {k: v for k, v in result.items() if k != "planned"}
            stored["automation"] = stored_auto
            _save(stored)
    return result
