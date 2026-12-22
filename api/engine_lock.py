"""Track and reconcile audiotheca engine subprocesses across API restarts."""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from api.paths import engine_executable, engine_main_script, report_dir, workspace_root

logger = logging.getLogger("audiotheca.api")

LOCK_NAME = ".engine_active.json"


def lock_path() -> Path:
    return report_dir() / LOCK_NAME


_THREAD_LOCK = threading.RLock()
_HOLD = threading.local()


@contextmanager
def _serialized():
    """Serialize lock-file changes across threads and API processes sharing this appdata.

    Reentrant within a thread, so reserve() can reconcile and clear under the same hold.
    """
    with _THREAD_LOCK:
        depth = getattr(_HOLD, "depth", 0)
        if depth:
            _HOLD.depth = depth + 1
            try:
                yield
            finally:
                _HOLD.depth = depth
            return
        from audiotheca.local_storage import locked

        with locked(lock_path().with_name(LOCK_NAME + ".mutex")):
            _HOLD.depth = 1
            try:
                yield
            finally:
                _HOLD.depth = 0


def is_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)
        if handle:
            kernel32.CloseHandle(handle)
            return True
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def process_started_at(pid: int) -> float | None:
    """Creation time of ``pid`` (durable identity across PID reuse), or None when unknown."""
    try:
        import psutil  # type: ignore[import-untyped]

        return float(psutil.Process(pid).create_time())
    except Exception:  # noqa: BLE001 - psutil missing, access denied or process gone
        return None


def _same_process(pid: int, started: float | None) -> bool:
    if not is_pid_alive(pid):
        return False
    if started is None:
        return True
    actual = process_started_at(pid)
    return actual is None or abs(actual - float(started)) < 1.0


def lock_is_live(data: dict[str, Any]) -> bool:
    """A reservation lives while the API process that made it lives; an engine while its PID does."""
    if data.get("state") == "reserved":
        return _same_process(int(data.get("owner_pid") or 0), data.get("owner_started"))
    return _same_process(int(data.get("pid") or 0), data.get("pid_started"))


def read_lock() -> dict[str, Any] | None:
    path = lock_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict) or ("pid" not in data and data.get("state") != "reserved"):
        return None
    return data


def _write_atomic(payload: dict[str, Any], *, exclusive: bool) -> bool:
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f"{LOCK_NAME}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    temp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    try:
        if not exclusive:
            for attempt in range(20):
                try:
                    os.replace(temp, path)
                    return True
                except PermissionError:
                    # Windows refuses to replace a file another process has open for reading.
                    if attempt == 19:
                        raise
                    time.sleep(0.05)
        try:
            os.link(temp, path)  # fails if another process holds the lock
        except FileExistsError:
            return False
        except OSError:
            # Filesystems without hard links: create exclusively, then fill in.
            try:
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                return False
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(temp.read_text(encoding="utf-8"))
        return True
    finally:
        temp.unlink(missing_ok=True)


UNREADABLE_GRACE_S = 10.0


def _clear_unreadable_lock() -> None:
    """Remove a lock file that has not parsed for a while (a crash mid-write, or an old format).

    A fresh unreadable file may be another process writing it, so it is left alone.
    """
    path = lock_path()
    try:
        raw = path.read_bytes()
        age = time.time() - path.stat().st_mtime
    except OSError:
        return
    if read_lock() is not None or age < UNREADABLE_GRACE_S:
        return
    try:
        if path.read_bytes() == raw:
            path.unlink()
            logger.warning("Removed an unreadable engine lock (%d bytes, %.0fs old)", len(raw), age)
    except OSError:
        pass


def _reserve_unlocked(*, job_id: str, root: str = "", dry_run: bool = True) -> bool:
    """Atomically claim the engine for ``job_id`` before any slow start-up work.

    Returns False when another reservation or engine holds it. Shared by every API process
    that uses this appdata folder.
    """
    reconcile_lock()
    _clear_unreadable_lock()
    payload = {
        "job_id": job_id,
        "state": "reserved",
        "owner_pid": os.getpid(),
        "owner_started": process_started_at(os.getpid()),
        "root": root,
        "dry_run": dry_run,
        "reserved_at": time.time(),
        "workspace": str(workspace_root()),
    }
    return _write_atomic(payload, exclusive=True)


def _register_unlocked(*, job_id: str, pid: int, root: str, dry_run: bool) -> bool:
    """Record the launched engine on the reservation ``job_id`` owns. False if it is not ours."""
    data = read_lock()
    if not data or str(data.get("job_id")) != job_id:
        return False
    write_lock(job_id=job_id, pid=pid, root=root, dry_run=dry_run, reserved=data)
    return True


def write_lock(*, job_id: str, pid: int, root: str, dry_run: bool, reserved: dict[str, Any] | None = None) -> None:
    payload = {
        "job_id": job_id,
        "state": "running",
        "pid": pid,
        "pid_started": process_started_at(pid),
        "owner_pid": (reserved or {}).get("owner_pid", os.getpid()),
        "root": root,
        "dry_run": dry_run,
        "started_at": time.time(),
        "workspace": str(workspace_root()),
    }
    _write_atomic(payload, exclusive=False)


def _clear_lock_unlocked(*, job_id: str | None = None, expected: dict[str, Any] | None = None) -> bool:
    path = lock_path()
    if not path.is_file():
        return False
    if job_id or expected is not None:
        data = read_lock()
        if job_id and (not data or str(data.get("job_id")) != job_id):
            return False
        if expected is not None and data != expected:
            return False
    try:
        path.unlink()
        return True
    except OSError as exc:
        logger.warning("Could not remove engine lock %s: %s", path, exc)
        return False


def _reconcile_lock_unlocked() -> str | None:
    """Drop a stale lock: a reservation whose API process is gone, or an engine whose process is gone."""
    data = read_lock()
    if not data:
        return None
    if lock_is_live(data):
        return None
    clear_lock(expected=data)
    return str(data.get("job_id", ""))


def _norm_path(value: str | Path) -> str:
    try:
        return str(Path(value).resolve()).lower()
    except OSError:
        return str(value).lower()


def is_engine_command(cmdline: list[str]) -> bool:
    """True when a command line is this install's scan engine.

    The engine is the packaged engine binary when there is one, otherwise ``main.py`` from the
    code folder. The code folder is not the data folder in Docker (``/app`` and ``/data``).
    """
    parts = [str(part) for part in cmdline if part]
    if not parts:
        return False
    binary = engine_executable()
    if binary is not None and _norm_path(parts[0]) == _norm_path(binary):
        return True
    script = _norm_path(engine_main_script())
    return any(_norm_path(part) == script for part in parts[1:3])


def _other_workspace(proc: Any) -> bool:
    """An engine started for a different data folder belongs to another install."""
    try:
        home = proc.environ().get("AUDIOTHECA_HOME")
    except Exception:  # noqa: BLE001 - not permitted to read it, or the process is gone
        return False
    return bool(home) and _norm_path(home) != _norm_path(workspace_root())


def find_orphan_engines() -> list[dict[str, Any]]:
    """Return engine processes for this workspace not tracked by the lock file."""
    lock = read_lock()
    lock_pid = int(lock.get("pid") or 0) or None if lock else None
    orphans: list[dict[str, Any]] = []

    try:
        import psutil  # type: ignore[import-untyped]
    except ImportError:
        return orphans

    for proc in psutil.process_iter(["pid", "cmdline"]):
        try:
            pid = int(proc.info["pid"])
            cmdline = proc.info.get("cmdline") or []
        except (psutil.Error, TypeError, ValueError):
            continue
        if pid == os.getpid() or not is_engine_command(cmdline):
            continue
        if lock_pid is not None and pid == lock_pid:
            continue
        if _other_workspace(proc):
            continue
        orphans.append({"pid": pid, "cmdline": cmdline})
    return orphans


def terminate_orphan_engines() -> list[int]:
    """Stop untracked engine processes for this workspace."""
    stopped: list[int] = []
    try:
        import psutil  # type: ignore[import-untyped]
    except ImportError:
        return stopped

    for entry in find_orphan_engines():
        pid = int(entry["pid"])
        try:
            proc = psutil.Process(pid)
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except psutil.TimeoutExpired:
                proc.kill()
            stopped.append(pid)
            logger.warning("Terminated orphan engine pid=%s", pid)
        except psutil.Error as exc:
            logger.warning("Could not terminate orphan engine pid=%s: %s", pid, exc)
    return stopped


def active_engine() -> dict[str, Any] | None:
    """Return lock metadata while a reservation or a live engine holds the engine."""
    reconcile_lock()
    data = read_lock()
    if not data:
        return None
    if not lock_is_live(data):
        clear_lock(expected=data)
        return None
    data["pid"] = int(data.get("pid") or 0)
    return data


def assert_engine_available() -> None:
    """Refuse a new scan when a registered or orphan engine is already running."""
    reconcile_lock()
    active = active_engine()
    if active:
        what = "starting" if active.get("state") == "reserved" else f"pid={active.get('pid')}"
        raise RuntimeError(
            "A scan engine is already running "
            f"(job={active.get('job_id')}, {what}). "
            "Stop it before starting another scan."
        )

    orphans = find_orphan_engines()
    if orphans:
        pids = ", ".join(str(entry["pid"]) for entry in orphans[:5])
        extra = f" (+{len(orphans) - 5} more)" if len(orphans) > 5 else ""
        raise RuntimeError(
            "Untracked scan engine process(es) still running "
            f"(pids: {pids}{extra}). Restart the API to clean them up, "
            "or stop them manually before starting a new scan."
        )


def startup_reconcile(*, kill_orphans: bool = True) -> dict[str, Any]:
    """Reconcile lock/orphan state when the API boots."""
    stale_job = reconcile_lock()
    stopped: list[int] = []
    orphans = find_orphan_engines()
    held = read_lock()
    if held and held.get("state") == "reserved" and lock_is_live(held):
        # Another API process holds a live reservation: an engine without a registered PID
        # may be the one it is launching right now, not an orphan.
        kill_orphans = False
    if kill_orphans and orphans:
        stopped = terminate_orphan_engines()
        orphans = find_orphan_engines()
    active = active_engine()
    return {
        "stale_lock_job": stale_job,
        "orphan_pids": [int(entry["pid"]) for entry in orphans],
        "orphans_terminated": stopped,
        "active_engine": active,
    }


def reserve(**kwargs) -> bool:
    with _serialized():
        return _reserve_unlocked(**kwargs)


def register(**kwargs) -> bool:
    with _serialized():
        return _register_unlocked(**kwargs)


def clear_lock(**kwargs) -> bool:
    with _serialized():
        return _clear_lock_unlocked(**kwargs)


def reconcile_lock() -> str | None:
    with _serialized():
        return _reconcile_lock_unlocked()
