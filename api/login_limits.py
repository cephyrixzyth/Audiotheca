"""Sign-in pauses after repeated failed passwords.

Failed sign-ins are counted per account, from any address, so one person's
typos never pause anyone else. A second, looser guard counts failures per
address (five times the per-account limit) to stop one machine guessing
across many accounts. A successful sign-in clears the account's count.

The limits are in memory: one API process serves an Audiotheca install, and a
restart simply forgets old failures.

* ``AUDIOTHECA_LOGIN_ATTEMPTS``: failed tries before sign-in pauses (default 10).
* ``AUDIOTHECA_LOGIN_LOCKOUT_SECONDS``: how far back failures count, which is
  also the longest a pause lasts (default 300).
* ``AUDIOTHECA_LOGIN_LOCKOUT=0`` turns the pauses off.
"""

from __future__ import annotations

import math
import os
import threading
import time
from collections import deque

# An address may fail this many times the per-account limit before every
# sign-in from it pauses.
ADDRESS_GUARD_SCALE = 5
_MAX_KEYS = 50_000

_lock = threading.Lock()
_failures: dict[str, deque[float]] = {}


def enabled() -> bool:
    return os.environ.get("AUDIOTHECA_LOGIN_LOCKOUT", "1").strip().lower() not in {"0", "false", "no", "off"}


def _env_number(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def max_attempts() -> int:
    return int(max(1, min(_env_number("AUDIOTHECA_LOGIN_ATTEMPTS", 10), 100)))


def window_seconds() -> float:
    return max(30.0, min(_env_number("AUDIOTHECA_LOGIN_LOCKOUT_SECONDS", 300), 3600.0))


def account_key(username: str | None) -> str:
    return "account:" + ((username or "").strip().casefold()[:64] or "-")


def address_key(address: str | None) -> str:
    return "address:" + (address or "unknown")


def _prune(bucket: deque[float], now: float, window: float) -> None:
    while bucket and now - bucket[0] > window:
        bucket.popleft()


def _limit(scale: int) -> int:
    return max_attempts() * max(1, scale)


def retry_after(key: str, *, scale: int = 1, now: float | None = None) -> int:
    """Seconds until ``key`` may try again; 0 when it is not paused."""
    if not enabled():
        return 0
    limit, window = _limit(scale), window_seconds()
    stamp = time.monotonic() if now is None else now
    with _lock:
        bucket = _failures.get(key)
        if not bucket:
            return 0
        _prune(bucket, stamp, window)
        if len(bucket) < limit:
            if not bucket:
                _failures.pop(key, None)
            return 0
        # Unlocks once enough of the oldest failures age out of the window.
        unlock_at = bucket[len(bucket) - limit] + window
    return max(1, math.ceil(unlock_at - stamp))


def record_failure(key: str, *, scale: int = 1, now: float | None = None) -> None:
    if not enabled():
        return
    limit, window = _limit(scale), window_seconds()
    stamp = time.monotonic() if now is None else now
    with _lock:
        bucket = _failures.get(key)
        if bucket is None:
            if len(_failures) >= _MAX_KEYS:
                for old_key, old in list(_failures.items()):
                    _prune(old, stamp, window)
                    if not old:
                        _failures.pop(old_key, None)
                while len(_failures) >= _MAX_KEYS:
                    _failures.pop(next(iter(_failures)))
            bucket = _failures[key] = deque()
        _prune(bucket, stamp, window)
        bucket.append(stamp)
        while len(bucket) > limit + 5:
            bucket.popleft()


def attempts_left(key: str, *, now: float | None = None) -> int | None:
    """Failed tries left before ``key`` pauses; None when pauses are off."""
    if not enabled():
        return None
    window = window_seconds()
    stamp = time.monotonic() if now is None else now
    with _lock:
        bucket = _failures.get(key)
        if bucket is not None:
            _prune(bucket, stamp, window)
        used = len(bucket) if bucket else 0
    return max(0, max_attempts() - used)


def clear(key: str) -> None:
    with _lock:
        _failures.pop(key, None)


def reset() -> None:
    with _lock:
        _failures.clear()


def describe_wait(seconds: float) -> str:
    """"45 seconds", "1 minute", "5 minutes"."""
    seconds = max(1, int(math.ceil(seconds)))
    if seconds < 60:
        return f"{seconds} second{'s' if seconds != 1 else ''}"
    minutes = math.ceil(seconds / 60)
    return f"{minutes} minute{'s' if minutes != 1 else ''}"


def paused_message(wait_seconds: int) -> str:
    return (
        "Too many failed sign-in attempts. Sign-in is paused; "
        f"try again in {describe_wait(wait_seconds or window_seconds())}."
    )


def check(username: str, address: str) -> int:
    """Seconds to wait before this sign-in may be tried, or 0."""
    return max(
        retry_after(account_key(username)),
        retry_after(address_key(address), scale=ADDRESS_GUARD_SCALE),
    )


def failed(username: str, address: str) -> str:
    """Count a failed sign-in and return the message to show for it."""
    key = account_key(username)
    record_failure(key)
    record_failure(address_key(address), scale=ADDRESS_GUARD_SCALE)
    message = "That username and password don't match an account."
    left = attempts_left(key)
    if left is None:
        return message
    if left == 0:
        return f"{message} {paused_message(retry_after(key))}"
    if left <= 3:
        tries = "try" if left == 1 else "tries"
        return f"{message} {left} more failed {tries} will pause sign-in for {describe_wait(window_seconds())}."
    return message


def succeeded(username: str) -> None:
    clear(account_key(username))
