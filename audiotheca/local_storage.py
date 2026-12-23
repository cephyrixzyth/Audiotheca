"""Small JSON stores: read with defaults, serialize updates across threads and processes, publish atomically."""

from __future__ import annotations

import copy
import json
import os
import tempfile
from contextlib import contextmanager
from functools import wraps
from pathlib import Path


@contextmanager
def locked(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def serialized_store(path_getter):
    def decorate(func):
        @wraps(func)
        def update(*args, **kwargs):
            with locked(path_getter().with_suffix(".lock")):
                return func(*args, **kwargs)
        return update
    return decorate


def read_json(path: Path, defaults: dict | None = None, *, known_only: bool = False) -> dict:
    """The JSON object stored at *path*, with *defaults* filled in for missing keys.

    A missing, unreadable or malformed file (or one that is not an object) gives the
    defaults alone, so callers never handle those cases themselves. With *known_only*
    keys that are not in *defaults* are dropped, which suits settings files.
    """
    data: dict = {}
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        loaded = None
    if isinstance(loaded, dict):
        data = loaded
    defaults = defaults or {}
    if known_only:
        data = {key: value for key, value in data.items() if key in defaults}
    for key, value in defaults.items():
        data.setdefault(key, copy.deepcopy(value))
    return data


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
        try:
            json.dump(value, handle, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
