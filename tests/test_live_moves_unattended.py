"""Live moves started from the app: no console, network shares, long staging requests."""

from __future__ import annotations

import errno
import io
import sys
import time
from pathlib import Path
from threading import Event
from unittest.mock import Mock

import pytest

from audiotheca import cross_volume


def test_rename_falls_back_when_share_rejects_exclusive_flag(tmp_path, monkeypatch):
    # Select the simulated Linux share branch without changing the process-wide os.name.
    posix = Mock(wraps=cross_volume.os)
    posix.name = "posix"
    monkeypatch.setattr(cross_volume, "os", posix)

    class Libc:
        def renameat2(self, *_args):
            return -1

    monkeypatch.setattr(cross_volume.ctypes, "CDLL", lambda *_a, **_k: Libc())
    monkeypatch.setattr(cross_volume.ctypes, "get_errno", lambda: errno.EINVAL)
    monkeypatch.setattr(cross_volume.sys, "platform", "linux")
    src, dst = tmp_path / "pack", tmp_path / "moved"
    src.mkdir()
    (src / "a.wav").write_bytes(b"x")
    cross_volume.rename_exclusive(src, dst)
    assert (dst / "a.wav").read_bytes() == b"x" and not src.exists()
    posix.rename.assert_called_once_with(src, dst)

    taken = tmp_path / "taken"
    taken.write_text("keep")
    other = tmp_path / "other"
    other.write_text("new")
    with pytest.raises(FileExistsError):
        cross_volume.rename_exclusive(other, taken)
    assert taken.read_text() == "keep" and other.exists()
    posix.rename.assert_called_once_with(src, dst)


def test_rename_still_reports_real_failures(tmp_path, monkeypatch):
    class Libc:
        def renameat2(self, *_args):
            return -1

    monkeypatch.setattr(cross_volume.os, "name", "posix")
    monkeypatch.setattr(cross_volume.ctypes, "CDLL", lambda *_a, **_k: Libc())
    monkeypatch.setattr(cross_volume.ctypes, "get_errno", lambda: errno.EACCES)
    monkeypatch.setattr(cross_volume.sys, "platform", "linux")
    src = tmp_path / "pack"
    src.write_text("x")
    with pytest.raises(PermissionError):
        cross_volume.rename_exclusive(src, tmp_path / "moved")
    assert src.exists()


def test_app_started_engine_never_waits_for_console(tmp_path, monkeypatch):
    from audiotheca.engine import DeduplicationEngine

    def no_console(*_args):
        raise EOFError("EOF when reading a line")

    monkeypatch.setattr("builtins.input", no_console)
    monkeypatch.setenv("AUDIOTHECA_JOB_ID", "job-1")
    engine = DeduplicationEngine(tmp_path, dry_run=False, max_workers=1)
    assert engine.interactive is False
    assert engine._confirm("Proceed?") is True
    assert engine._prompt_choice("Approve section?", {"a": "approve", "s": "skip"}, default="s") == "s"


def test_console_engine_still_prompts(tmp_path, monkeypatch):
    from audiotheca.engine import DeduplicationEngine

    class Tty(io.StringIO):
        def isatty(self):
            return True

    monkeypatch.delenv("AUDIOTHECA_JOB_ID", raising=False)
    monkeypatch.setattr(sys, "stdin", Tty())
    answers = iter(["maybe", "n"])
    monkeypatch.setattr("builtins.input", lambda *_a: next(answers))
    engine = DeduplicationEngine(tmp_path, dry_run=False, max_workers=1)
    assert engine.interactive is True
    assert engine._confirm("Proceed?") is False


def test_engine_child_gets_no_stdin():
    source = (Path(__file__).resolve().parent.parent / "api" / "job_runner.py").read_text(encoding="utf-8")
    assert "stdin=subprocess.DEVNULL" in source


def test_staging_runs_as_a_polled_task(client, monkeypatch):
    from api import duplicate_execute

    calls = []

    def slow_stage(stamp, *, dry_run, root):
        calls.append((stamp, dry_run, root))
        time.sleep(0.2)
        return {"ok": True, "staged": 3, "failed": 0, "results": []}

    monkeypatch.setattr(duplicate_execute, "stage_approved_duplicates", slow_stage)
    started = client.post("/api/runs/20261201_1200/duplicates/execute",
                          json={"dry_run": True, "background": True}).json()
    assert started["pending"] is True
    task_id = started["task_id"]
    for _ in range(50):
        task = client.get(f"/api/execute-tasks/{task_id}").json()
        if task["status"] != "running":
            break
        time.sleep(0.05)
    assert task["status"] == "done" and task["result"]["staged"] == 3
    assert calls == [("20261201_1200", True, None)]
    assert client.get("/api/execute-tasks/0000000000000000").status_code == 404
    assert client.get("/api/execute-tasks/not-an-id").status_code == 400


def test_failed_task_reports_its_error(client, monkeypatch):
    from api import duplicate_execute

    def broken(*_a, **_k):
        raise OSError("share went away")

    monkeypatch.setattr(duplicate_execute, "stage_approved_duplicates", broken)
    task_id = client.post("/api/runs/20261201_1201/duplicates/execute",
                          json={"dry_run": True, "background": True}).json()["task_id"]
    for _ in range(50):
        task = client.get(f"/api/execute-tasks/{task_id}").json()
        if task["status"] != "running":
            break
        time.sleep(0.05)
    assert task["status"] == "failed" and "share went away" in task["error"]


def test_background_preview_does_not_accept_conflicting_execute_request(client, monkeypatch, tmp_path):
    from api import duplicate_execute

    started, release = Event(), Event()
    calls = []

    def stage(stamp, *, dry_run, root):
        calls.append((dry_run, root))
        started.set()
        assert release.wait(5)
        return {"ok": True, "dry_run": dry_run}

    monkeypatch.setattr(duplicate_execute, "stage_approved_duplicates", stage)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path))
    path = "/api/runs/20261201_1202/duplicates/execute"
    preview = {"dry_run": True, "background": True}
    try:
        first = client.post(path, json=preview)
        assert first.status_code == 200
        assert started.wait(5)
        retry = client.post(path, json=preview)
        assert retry.json()["task_id"] == first.json()["task_id"]
        other_root = client.post(path, json={**preview, "root": str(tmp_path)})
        assert other_root.status_code == 409
        live = client.post(path, json={**preview, "dry_run": False, "confirm_live": True})
        assert live.status_code == 409
        assert "already running" in live.json()["detail"]
        assert calls == [(True, None)]
    finally:
        release.set()


def test_app_started_live_run_stages_identical_copies(tmp_path, monkeypatch):
    """A live run with no console used to abort at the first keeper prompt."""
    import random

    from audiotheca import transaction_ledger as ledger
    from main import DeduplicationEngine

    def no_console(*_args):
        raise EOFError("EOF when reading a line")

    monkeypatch.setattr("builtins.input", no_console)
    monkeypatch.setenv("AUDIOTHECA_JOB_ID", "job-live")
    monkeypatch.setattr(ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    lib = tmp_path / "lib"
    section = lib / "x"
    for name in ("Xfer Serum Presets", "Xfer Serum Presets (1)"):
        pack = section / name
        pack.mkdir(parents=True)
        rnd = random.Random(9)
        for i in range(10):
            (pack / f"hit_{i:02d}.wav").write_bytes(rnd.randbytes(220_000 + i * 1000))

    engine = DeduplicationEngine(lib, dry_run=False, max_workers=1)
    assert engine.run() == "ok"
    assert [path.name for path in section.iterdir()] == ["Xfer Serum Presets"]
    assert [path.name for path in (lib / "_delete-canidates").iterdir()] == ["Xfer Serum Presets (1)"]
