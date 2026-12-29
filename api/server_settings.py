"""Settings an admin sets once for the whole server, such as the default language."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

from api import accounts

# The languages the web UI ships, by BCP 47 tag. Keep in step with ui/src/i18n/languages.ts.
LANGUAGES: tuple[str, ...] = (
    "en-US", "en-GB",
    "es-ES", "es-MX",
    "fr-FR", "fr-CA",
    "de-DE",
    "it-IT",
    "pt-BR", "pt-PT",
    "nl-NL",
    "pl-PL",
    "sv-SE",
    "ja-JP",
    "ko-KR",
    "zh-CN", "zh-TW",
)
FALLBACK_LANGUAGE = "en-US"

_lock = threading.Lock()


def _path() -> Path:
    return accounts.accounts_dir() / "server-settings.json"


def _read() -> dict[str, object]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def normalize_language(value: object) -> str | None:
    """Match a tag such as "es-mx" or "es_MX" to a shipped language; None when it isn't one."""
    raw = str(value or "").strip().replace("_", "-")
    if not raw:
        return None
    for code in LANGUAGES:
        if code.lower() == raw.lower():
            return code
    return None


def default_language() -> str:
    """The admin's choice, else AUDIOTHECA_DEFAULT_LANGUAGE, else American English."""
    stored = normalize_language(_read().get("default_language"))
    if stored:
        return stored
    return normalize_language(os.environ.get("AUDIOTHECA_DEFAULT_LANGUAGE")) or FALLBACK_LANGUAGE


def set_default_language(value: object) -> str:
    code = normalize_language(value)
    if code is None:
        raise ValueError("That language isn't available.")
    with _lock:
        data = _read()
        data["default_language"] = code
        path = _path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    return code
