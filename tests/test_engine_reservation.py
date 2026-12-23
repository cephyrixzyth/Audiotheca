"""The scan engine is reserved before the cooldown, so two starts cannot both launch."""

from __future__ import annotations

import asyncio
import json
import os
import threading
from pathlib import Path

import pytest

from api import engine_lock, job_runner, report_loader


class FakeProc:
    def __init__(self, pid: int) -> None:
        self.pid = pid


@pytest.fixture
def harness(tmp_path, monkeypatch):
    """Two JobManagers sharing one appdata folder, a controllable cooldown and a fake launcher."""
    reports = tmp_path / "reports"
    reports.mkdir()
    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(engine_lock, "report_dir", lambda: reports)
    monkeypatch.setattr(engine_lock, "workspace_root", lambda: tmp_path)
    monkeypatch.setattr(engine_lock, "find_orphan_engines", lambda: [])
    monkeypatch.setattr(report_loader, "REPORT_DIR", reports)
    monkeypatch.setattr(job_runner, "ensure_library_path", lambda raw, **_: Path(raw))
    monkeypatch.setenv("AUDIOTHECA_SCAN_COOLDOWN_S", "5")

    gate = threading.Event()
    entered = threading.Event()

    def cooldown(**_kwargs):
        entered.set()
        assert gate.wait(10), "cooldown never released"

    from audiotheca import drv_cooldwn
    monkeypatch.setattr(drv_cooldwn, "apply_cooldown_before_scan", cooldown)
    launches: list[list[str]] = []
    pids = iter(range(70001, 70100))
    live: set[int] = {os.getpid()}

    def popen(cmd, **_kwargs):
        launches.append(cmd)
        pid = next(pids)
        live.add(pid)
        return FakeProc(pid)

    monkeypatch.setattr(job_runner.subprocess, "Popen", popen)
    monkeypatch.setattr(engine_lock, "is_pid_alive", lambda pid: pid in live)

    async def no_watch(self, job, proc, *args):
        return None

    monkeypatch.setattr(job_runner.JobManager, "_watch", no_watch)
    return {"library": str(library), "gate": gate, "entered": entered, "launches": launches,
            "live": live, "reports": reports}


async def _start(manager, h, **kw):
    return await manager.start(dry_run=True, root=h["library"], **kw)


def test_concurrent_starts_reserve_one_engine(harness):
    h = harness

    async def scenario():
        first_manager, second_manager = job_runner.JobManager(), job_runner.JobManager()
        first = asyncio.create_task(_start(first_manager, h))
        await asyncio.to_thread(h["entered"].wait, 5)
        # During the cooldown the engine is reserved: a second API process and a schedule both see busy.
        lock = engine_lock.read_lock()
        assert lock and lock["state"] == "reserved"
        assert engine_lock.active_engine() is not None
        with pytest.raises(RuntimeError, match="already running"):
            await _start(second_manager, h)
        from api import schedule_runner

        monkey_schedule = {"id": "s1", "name": "nightly", "root": None}
        original = job_runner.job_manager
        job_runner.job_manager = second_manager
        try:
            outcome = await schedule_runner.run_schedule(monkey_schedule)
        finally:
            job_runner.job_manager = original
        assert outcome["outcome"] == "skipped" and "already running" in outcome["detail"]
        h["gate"].set()
        job = await first
        return job

    job = asyncio.run(scenario())
    assert len(h["launches"]) == 1
    lock = engine_lock.read_lock()
    assert lock["state"] == "running" and lock["job_id"] == job.job_id and lock["pid"] == 70001


def test_cancelled_or_failed_start_releases_reservation(harness, monkeypatch):
    h = harness

    async def cancelled():
        manager = job_runner.JobManager()
        task = asyncio.create_task(_start(manager, h))
        await asyncio.to_thread(h["entered"].wait, 5)
        task.cancel()
        h["gate"].set()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(cancelled())
    assert engine_lock.read_lock() is None

    def broken_popen(cmd, **_kwargs):
        raise OSError("engine binary missing")

    with monkeypatch.context() as m:
        m.setattr(job_runner.subprocess, "Popen", broken_popen)
        # Reported as a readable "could not be started" conflict instead of a server error.
        with pytest.raises(RuntimeError, match="could not be started"):
            asyncio.run(_start(job_runner.JobManager(), h))
    assert engine_lock.read_lock() is None
    # A later start is permitted and launches once.
    asyncio.run(_start(job_runner.JobManager(), h))
    assert len(h["launches"]) == 1


def test_stale_reservation_after_restart_is_cleared(harness):
    h = harness
    h["gate"].set()
    path = h["reports"] / engine_lock.LOCK_NAME
    # An API process died while holding a reservation (owner gone, no engine registered).
    path.write_text(json.dumps({"job_id": "dead", "state": "reserved", "owner_pid": 424242,
                                "owner_started": 1.0}), encoding="utf-8")
    assert engine_lock.active_engine() is None
    asyncio.run(_start(job_runner.JobManager(), h))
    assert len(h["launches"]) == 1

    # A registered engine whose PID was reused by another process is stale too.
    engine_lock.clear_lock()
    path.write_text(json.dumps({"job_id": "old", "state": "running", "pid": 70001, "pid_started": 1.0}),
                    encoding="utf-8")
    original = engine_lock.process_started_at
    engine_lock.process_started_at = lambda pid: 999.0 if pid == 70001 else original(pid)
    try:
        assert engine_lock.active_engine() is None
    finally:
        engine_lock.process_started_at = original


def test_reservation_is_only_cleared_by_its_owner(harness):
    assert engine_lock.reserve(job_id="mine")
    assert engine_lock.clear_lock(job_id="someone-else") is False
    assert engine_lock.read_lock()["job_id"] == "mine"
    assert engine_lock.register(job_id="someone-else", pid=70050, root="/x", dry_run=True) is False
    assert engine_lock.register(job_id="mine", pid=70050, root="/x", dry_run=True) is True
    assert engine_lock.clear_lock(job_id="mine") is True


def test_unreadable_old_lock_does_not_block_scans_forever(harness):
    h = harness
    h["gate"].set()
    path = h["reports"] / engine_lock.LOCK_NAME
    path.write_text("", encoding="utf-8")  # crash between create and write
    old = path.stat().st_mtime - 60
    os.utime(path, (old, old))
    asyncio.run(_start(job_runner.JobManager(), h))
    assert len(h["launches"]) == 1


def test_fresh_unreadable_lock_is_respected(harness):
    path = harness["reports"] / engine_lock.LOCK_NAME
    path.write_text("", encoding="utf-8")  # another process is writing it right now
    assert engine_lock.reserve(job_id="mine") is False


class KillableProc(FakeProc):
    def __init__(self, pid):
        super().__init__(pid)
        self.terminated = False

    def terminate(self):
        self.terminated = True

    def wait(self, timeout=None):
        return 0


def test_engine_launched_after_losing_the_reservation_is_stopped(harness, monkeypatch):
    h = harness
    procs = []

    def popen(cmd, **_kwargs):
        proc = KillableProc(70500 + len(procs))
        procs.append(proc)
        h["live"].add(proc.pid)
        # A forced shutdown cleared our reservation and another job now holds the engine.
        engine_lock.clear_lock()
        engine_lock.write_lock(job_id="other", pid=os.getpid(), root="/x", dry_run=True)
        return proc

    monkeypatch.setattr(job_runner.subprocess, "Popen", popen)
    h["gate"].set()
    with pytest.raises(RuntimeError, match="another"):
        asyncio.run(_start(job_runner.JobManager(), h))
    assert procs[0].terminated
    assert engine_lock.read_lock()["job_id"] == "other"


def test_failure_after_launch_stops_the_engine(harness, monkeypatch):
    h = harness
    procs = []

    def popen(cmd, **_kwargs):
        proc = KillableProc(70600)
        procs.append(proc)
        return proc

    def broken_register(**_kwargs):
        raise PermissionError("lock file busy")

    monkeypatch.setattr(job_runner.subprocess, "Popen", popen)
    monkeypatch.setattr(engine_lock, "register", broken_register)
    h["gate"].set()
    with pytest.raises(PermissionError):
        asyncio.run(_start(job_runner.JobManager(), h))
    assert procs[0].terminated and engine_lock.read_lock() is None


def test_booting_api_does_not_kill_an_engine_another_api_is_launching(harness, monkeypatch):
    killed = []
    monkeypatch.setattr(engine_lock, "find_orphan_engines", lambda: [{"pid": 70777, "cmdline": ["main.py"]}])
    monkeypatch.setattr(engine_lock, "terminate_orphan_engines", lambda: killed.append(70777) or [70777])
    assert engine_lock.reserve(job_id="launching")
    engine_lock.startup_reconcile(kill_orphans=True)
    assert killed == []
    engine_lock.clear_lock(job_id="launching")
    engine_lock.startup_reconcile(kill_orphans=True)
    assert killed == [70777]


def test_lock_changes_are_serialized_and_reentrant(harness):
    import threading

    results = []

    def contend(n):
        results.append(engine_lock.reserve(job_id=f"job{n}"))

    threads = [threading.Thread(target=contend, args=(n,)) for n in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results.count(True) == 1
    holder = engine_lock.read_lock()["job_id"]
    assert engine_lock.clear_lock(job_id=holder)
