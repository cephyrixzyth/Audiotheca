"""One-time setup code for creating the first admin account.

Until the first account exists, whoever opens the web UI first could create
the admin. A server reachable from the network (an Unraid port, a public
domain) would hand that to a stranger. So creating the first admin through the
web UI asks for a short code that only someone who can read the container log
knows:

    docker logs audiotheca 2>&1 | grep -i "setup code"

* The code is made the first time it is needed, kept in the accounts folder
  (so it survives a restart and every worker shows the same one) and printed
  to the log at start-up.
* ``AUDIOTHECA_SETUP_CODE`` sets it yourself (a template field, an automated
  install). ``AUDIOTHECA_SETUP_CODE_REQUIRED=0`` turns the check off.
* The desktop app and other direct localhost use never need it.
* The code is deleted as soon as the first admin exists.
"""

from __future__ import annotations

import hmac
import logging
import os
import secrets
from pathlib import Path

from api import accounts

logger = logging.getLogger("audiotheca.setup")

# No 0/O or 1/I/L: the code is read from a terminal and typed by hand.
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_LENGTH = 10
_FILE_NAME = "setup-code"


def required() -> bool:
    raw = os.environ.get("AUDIOTHECA_SETUP_CODE_REQUIRED", "").strip().lower()
    return raw not in {"0", "false", "no", "off"}


def normalize(value: object) -> str:
    return "".join(ch for ch in str(value or "").upper() if ch.isalnum())


def display(code: str) -> str:
    """``ABCDE-FGHJK``: easier to read aloud and to type."""
    return f"{code[:5]}-{code[5:]}" if len(code) == _LENGTH else code


def _path() -> Path:
    return accounts.accounts_dir() / _FILE_NAME


def _read_file() -> str:
    try:
        return normalize(_path().read_text(encoding="utf-8"))
    except OSError:
        return ""


def _write_file(code: str) -> bool:
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(code + "\n")
    return True


def current(*, announce: bool = False) -> str | None:
    """The code, making and printing one if none exists yet.

    None when the check is off or the first admin already exists.
    """
    if not required() or accounts.accounts_enabled():
        return None
    env = normalize(os.environ.get("AUDIOTHECA_SETUP_CODE"))
    if env:
        return env
    code = _read_file()
    created = False
    if not code:
        fresh = "".join(secrets.choice(_ALPHABET) for _ in range(_LENGTH))
        created = _write_file(fresh)
        code = fresh if created else _read_file()
    if code and (created or announce):
        line = f"Audiotheca setup code: {display(code)}"
        # Print as well as log: people grep `docker logs`, and logging may be
        # configured above WARNING.
        print(f"[SETUP] {line} (enter it when creating the first admin account)", flush=True)
        logger.warning(line)
    return code or None


def check(submitted: object) -> bool:
    """True when ``submitted`` matches, or when no code is needed."""
    expected = current()
    if expected is None:
        return True
    given = normalize(submitted)
    return bool(given) and hmac.compare_digest(given, expected)


def forget() -> None:
    """Drop the stored code once the first admin exists."""
    try:
        _path().unlink()
    except OSError:
        pass
