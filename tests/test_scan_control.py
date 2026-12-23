from __future__ import annotations

import json
from pathlib import Path

import pytest

from audiotheca import job_control as jc
from audiotheca.scan_options import ScanOptions, apply_staging_paths


def test_phase_checkpoint_pauses_and_continues(tmp_path, monkeypatch):
    control = tmp_path / "control.json"
    monkeypatch.setenv("AUDIOTHECA_CONTROL_FILE", str(control))
    control.write_text(json.dumps({"command": "pause"}), encoding="utf-8")

    import threading
    import time

    def _continue_later() -> None:
        time.sleep(0.2)
        control.write_text(json.dumps({"command": "continue"}), encoding="utf-8")

    threading.Thread(target=_continue_later, daemon=True).start()
    jc.phase_checkpoint("test_phase", "Test phase", pause_between_phases=False)


def test_phase_stop_raises(tmp_path, monkeypatch):
    control = tmp_path / "control.json"
    monkeypatch.setenv("AUDIOTHECA_CONTROL_FILE", str(control))
    control.write_text(json.dumps({"command": "stop"}), encoding="utf-8")
    with pytest.raises(jc.PhaseStopRequested):
        jc.phase_checkpoint("test_phase", "Test phase", pause_between_phases=False)


def test_cooperative_pause_mid_phase(tmp_path, monkeypatch):
    control = tmp_path / "control.json"
    monkeypatch.setenv("AUDIOTHECA_CONTROL_FILE", str(control))
    control.write_text(json.dumps({"command": "pause"}), encoding="utf-8")

    import threading
    import time

    def _continue_later() -> None:
        time.sleep(0.2)
        control.write_text(json.dumps({"command": "continue"}), encoding="utf-8")

    threading.Thread(target=_continue_later, daemon=True).start()
    jc.cooperative_checkpoint("parallel_scan", "Phase 1b - Parallel scan")


def test_pause_between_phases_steps(tmp_path, monkeypatch):
    control = tmp_path / "control.json"
    monkeypatch.setenv("AUDIOTHECA_CONTROL_FILE", str(control))
    control.write_text(json.dumps({"command": "run"}), encoding="utf-8")

    import threading
    import time

    def _continue_later() -> None:
        time.sleep(0.2)
        control.write_text(json.dumps({"command": "continue"}), encoding="utf-8")

    threading.Thread(target=_continue_later, daemon=True).start()
    jc.phase_checkpoint("phase_a", "Phase A", pause_between_phases=True)


def test_scan_options_skip_and_staging(tmp_path):
    opts = ScanOptions.from_dict(
        {
            "pause_between_phases": True,
            "skip_phases": ["archive_peek", "scene_peek"],
            "staging_root": str(tmp_path / "staging"),
            "extra_scan_roots": [r"Z:\other"],
        }
    )
    assert opts.skip("archive_peek")
    assert not opts.skip("duplicates")

    class FakeEngine:
        delete_candidates_dir = Path("x")
        quarantine_dir = Path("y")
        logger = __import__("logging").getLogger("test")

    engine = FakeEngine()
    apply_staging_paths(engine, opts)
    assert engine.delete_candidates_dir == tmp_path / "staging" / "_delete-canidates"

def test_skipped_phase_records_skip_without_waiting(monkeypatch):
    events = []
    monkeypatch.setattr(jc, "read_control_command", lambda: "run")
    monkeypatch.setattr(jc, "_emit_progress_event", events.append)
    monkeypatch.setattr(jc, "_wait_for_continue", lambda **_: pytest.fail("Skipped phase paused"))
    jc.phase_checkpoint("malware_scan", "Malware heuristics", pause_between_phases=True, skipped=True)
    assert [event["type"] for event in events] == ["phase_skipped"]


def test_runtime_budget_excludes_acknowledged_pause():
    from api.job_runner import JobState

    job = JobState("test", "running", True, "", 0)
    job.update_runtime("phase_paused", now=job._active_since + 4)
    pause_start = job._paused_since
    assert job.runtime(now=pause_start + 60) == pytest.approx((4, 60))
    job.update_runtime("phase_resumed", now=pause_start + 60)
    assert job.runtime(now=pause_start + 62) == pytest.approx((6, 60))
    job.update_runtime("job_failed", now=pause_start + 63)
    assert job.runtime(now=pause_start + 100) == pytest.approx((7, 60))


def test_stop_from_pause_restarts_watchdog_for_report_finalization():
    from api.job_runner import JobState

    job = JobState("test", "running", True, "", 0)
    started = job._active_since
    job.update_runtime("phase_paused", now=started + 5)
    job.update_runtime("phase_stopped", now=started + 65)
    assert job.runtime(now=started + 68) == pytest.approx((8, 60))


def test_stop_wins_when_it_arrives_during_continue(monkeypatch):
    states = iter([{"command": "continue", "updated": 1}, {"command": "stop", "updated": 2}])
    monkeypatch.setattr(jc, "_read_control", lambda: next(states))
    monkeypatch.setattr(jc, "_consumed_continue", None)
    monkeypatch.setattr(jc, "clear_control", lambda: pytest.fail("Worker overwrote a newer command"))
    monkeypatch.setattr(jc, "_emit_progress_event", lambda _: None)
    with pytest.raises(jc.PhaseStopRequested):
        jc.phase_checkpoint("approval", "Approval", pause_between_phases=True)


def test_stop_pending_survives_buffered_acknowledgments(tmp_path, monkeypatch):
    import asyncio
    from api import job_runner

    monkeypatch.setattr(job_runner.process_control, "append_session_event", lambda *_: None)
    manager = job_runner.JobManager()
    job = job_runner.JobState("test", "stop_pending", True, str(tmp_path), 0)
    job._control_path = tmp_path / "control.json"
    job._control_path.write_text('{"command":"stop"}')
    manager._jobs[job.job_id] = job

    async def verify():
        for event_type in ("phase_paused", "phase_resumed"):
            await manager._broadcast(job, {"type": event_type})
        assert job.status == "stop_pending"
        for action in ("continue", "pause"):
            with pytest.raises(RuntimeError, match="stop is already pending"):
                await manager.control(job.job_id, action)

    asyncio.run(verify())
    assert json.loads(job._control_path.read_text())["command"] == "stop"


def test_live_scan_stops_at_approval_before_file_actions(tmp_path, monkeypatch):
    import io
    import csv
    from audiotheca import engine as engine_module

    monkeypatch.setenv("AUDIOTHECA_JOB_ID", "test-gated-live")
    monkeypatch.setenv("AUDIOTHECA_SCAN_OPTIONS", json.dumps({
        "approve_live_actions": True,
        "skip_phases": [
            "malware_scan", "scene_peek", "archive_peek", "ai_lookup",
            "deep_identify", "verification", "purge",
        ],
    }))
    pack = tmp_path / "x" / "Xfer Serum Presets"
    pack.mkdir(parents=True)
    (pack / "tone.wav").write_bytes(b"\0" * 220_000)
    engine = engine_module.DeduplicationEngine(tmp_path, dry_run=False, max_workers=1)
    reached = []

    def checkpoint(phase_id, _label, **options):
        if phase_id == "approve_live_actions":
            reached.append(options["pause_between_phases"])
            raise jc.PhaseStopRequested(phase_id)

    monkeypatch.setattr(engine_module, "phase_checkpoint", checkpoint)
    monkeypatch.setattr(engine, "_stage_duplicate_candidates", lambda *_: pytest.fail("Staging started before approval"))
    monkeypatch.setattr(engine, "_execute_restructure", lambda *_: pytest.fail("Moves started before approval"))
    monkeypatch.setattr("audiotheca.malware_scanner.scan_tree", lambda *_args, **_kwargs: pytest.fail("Skipped malware scanner ran"))
    with pytest.raises(jc.PhaseStopRequested):
        engine._run_phases(csv.writer(io.StringIO()), None)
    assert reached == [True]


def test_scan_history_preserves_terminal_reason_and_runtime(tmp_path, monkeypatch):
    from audiotheca import job_store

    monkeypatch.setattr(job_store, "DB_PATH", tmp_path / "jobs.sqlite3")
    job_store.upsert_job({"job_id": "timeout", "status": "failed", "dry_run": False,
                          "started_at": 1, "error": "Engine exceeded active runtime",
                          "active_seconds": 12, "paused_seconds": 30,
                          "live_actions": "awaiting_approval"}, finished=True)
    job, = job_store.list_jobs()
    assert job["error"] == "Engine exceeded active runtime"
    assert job["active_seconds"] == 12 and job["paused_seconds"] == 30
    assert job["live_actions"] == "awaiting_approval"


def test_watchdog_keeps_timeout_reason_after_reaping_child(tmp_path, monkeypatch):
    import asyncio
    from api import job_runner

    class Process:
        returncode = None
        killed = False

        def poll(self):
            return self.returncode

        def kill(self):
            self.killed = True

        def wait(self, timeout):
            assert self.killed
            self.returncode = -9
            return self.returncode

    monkeypatch.setattr(job_runner, "ENGINE_MAX_RUNTIME_S", 0)
    monkeypatch.setattr(job_runner.process_control, "append_session_event", lambda *_: None)
    monkeypatch.setattr(job_runner.engine_lock, "clear_lock", lambda **_: None)
    manager = job_runner.JobManager()
    monkeypatch.setattr(manager, "_persist_job", lambda *_, **__: None)
    monkeypatch.setattr(manager, "_notify_finished", lambda *_: None)
    proc = Process()
    job = job_runner.JobState("timeout", "running", True, str(tmp_path), 0)
    progress = tmp_path / "progress.jsonl"
    progress.write_text('{"type":"phase_start","phase":"Vendor reconciliation"}\n', encoding="utf-8")
    stderr = tmp_path / "stderr.log"
    stdout = tmp_path / "stdout.log"
    with stderr.open("w", encoding="utf-8") as err, stdout.open("w", encoding="utf-8") as out:
        err.write("No such file or directory")
        err.flush()
        asyncio.run(manager._watch(job, proc, progress, tmp_path / "control", str(tmp_path),
                                   stderr, err, stdout, out))
    assert job.status == "failed" and job.exit_code == -9
    assert job.error == "Engine exceeded active runtime limit (0s) during Vendor reconciliation"
    assert [event["type"] for event in job.events] == ["phase_start", "job_failed"]

