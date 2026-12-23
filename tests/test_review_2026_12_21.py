"""Settling results once, undoing a failed placement, live permission on every writing route,
collision names, restructure results, scene names, engine detection, OSC settings and the
jobs and ledger stores."""

from __future__ import annotations

import json
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from audiotheca import noctiflux, osc_out, transaction_ledger
from tests.test_noctiflux_bridge import FakeNoctiflux, _configure, _wav

ADMIN = {"X-Audiotheca-Admin": "s3cret"}


@pytest.fixture
def setup(monkeypatch, tmp_path):
    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    for name in ("AUDIOTHECA_NOCTIFLUX_URL", "AUDIOTHECA_NOCTIFLUX_TOKEN", "AUDIOTHECA_NOCTIFLUX_OUTPUT"):
        monkeypatch.delenv(name, raising=False)
    fake = FakeNoctiflux()
    noctiflux.set_transport(fake)
    yield {"library": library, "output": tmp_path / "noctiflux-out", "fake": fake, "tmp": tmp_path}
    noctiflux.set_transport(None)


def _done_job(setup, name: str, *, mode: str = "replace", state: str = "done", result_name: str | None = None) -> dict:
    """A job whose result is already in the output folder."""
    source = _wav(setup["library"] / "pack" / name)
    out_dir = setup["output"] / f"job-{Path(name).stem}"
    result = _wav(out_dir / (result_name or name), seconds=0.4)
    job = {"id": f"job-{Path(name).stem}", "created": noctiflux._now_iso(), "state": state, "use_case": "tag_tidy",
           "mode": mode, "local_path": str(source), "output_dir": str(out_dir), "outputs": [str(result)],
           "original_bytes": source.stat().st_size, "final_bytes": result.stat().st_size, "batch": "b1"}
    noctiflux._add_jobs([job])
    return job


def _held_originals(setup) -> list[Path]:
    return [p for p in setup["library"].rglob("*.wav") if "_delete-canidates" in p.parts]


# ── Noctiflux: one settle, guarded state changes, undo ───────────────────────


def test_two_settles_at_once_place_the_result_once(client, setup):
    _configure(client, setup)
    for index in range(8):
        job = _done_job(setup, f"loop{index}.wav")
        gate = threading.Barrier(2)

        def go(job_id=job["id"], gate=gate):
            gate.wait()
            noctiflux.settle(job_id)

        threads = [threading.Thread(target=go) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        assert Path(job["local_path"]).is_file(), "the original path must never be left empty"
        assert noctiflux.get_job(job["id"])["state"] == "applied"
    assert len(_held_originals(setup)) == 8


def test_a_guarded_change_leaves_a_newer_decision_alone(client, setup):
    _configure(client, setup)
    job = _done_job(setup, "pad.wav", state="processing")
    assert noctiflux._update_job(job["id"], state="discarded") is not None
    # A status check that started before the discard must not bring the job back.
    assert noctiflux._update_job(job["id"], expect=noctiflux.ACTIVE_STATES, state="done") is None
    assert noctiflux.get_job(job["id"])["state"] == "discarded"
    assert noctiflux._update_job("no-such-job", state="done") is None


def test_a_failed_placement_puts_the_original_back(client, setup, monkeypatch):
    _configure(client, setup)
    job = _done_job(setup, "kick.wav", state="verified")
    original = Path(job["local_path"]).read_bytes()
    real = transaction_ledger.guarded_move
    calls = []

    def flaky(src, dest, **kwargs):
        calls.append(kwargs.get("op"))
        if len(calls) == 2:
            return False, "disk full"
        return real(src, dest, **kwargs)

    monkeypatch.setattr(transaction_ledger, "guarded_move", flaky)
    with pytest.raises(ValueError) as failure:
        noctiflux.apply(job["id"])
    assert "original was put back" in str(failure.value)
    assert Path(job["local_path"]).read_bytes() == original
    assert _held_originals(setup) == []
    assert noctiflux.get_job(job["id"])["state"] == "verified"


def test_jobs_file_of_earlier_versions_is_brought_in_once(setup):
    old = [{"id": "a", "state": "applied", "created": "2026-12-01T00:00:00"},
           {"id": "b", "state": "sent", "created": "2026-12-02T00:00:00"}, "junk", {"state": "done"}]
    noctiflux.jobs_path().parent.mkdir(parents=True, exist_ok=True)
    noctiflux.jobs_path().write_text(json.dumps(old), encoding="utf-8")
    assert [j["id"] for j in noctiflux._load_jobs()] == ["a", "b"]
    assert [j["id"] for j in noctiflux._load_jobs(noctiflux.ACTIVE_STATES)] == ["b"]
    noctiflux._update_job("b", state="done")
    noctiflux.jobs_path().write_text(json.dumps(old), encoding="utf-8")
    assert noctiflux.get_job("b")["state"] == "done"
    assert noctiflux.list_jobs()["counts"] == {"applied": 1, "done": 1}


def test_old_finished_jobs_are_dropped_and_active_ones_kept(setup, monkeypatch):
    monkeypatch.setattr(noctiflux, "MAX_JOBS", 4)
    noctiflux._add_jobs([{"id": "live", "state": "sent"}])
    noctiflux._add_jobs([{"id": f"old{n}", "state": "applied"} for n in range(6)])
    assert [j["id"] for j in noctiflux._load_jobs()] == ["live", "old3", "old4", "old5"]


# ── Live permission ──────────────────────────────────────────────────────────


@pytest.fixture
def admin_required(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_REQUIRE_ADMIN", "1")
    monkeypatch.setenv("AUDIOTHECA_ADMIN_TOKEN", "s3cret")


def test_noctiflux_writes_need_the_live_permission(client, setup, admin_required):
    _configure(client, setup)
    job = _done_job(setup, "snare.wav", mode="review", state="verified")
    source = _wav(setup["library"] / "send" / "tone.wav")
    send = {"items": [{"path": str(source), "use_case": "tag_tidy"}]}
    assert client.post("/api/integrations/noctiflux/send", json={**send, "dry_run": True}).status_code == 200
    denied = client.post("/api/integrations/noctiflux/send", json={**send, "dry_run": False, "confirm_live": True})
    assert denied.status_code == 403 and "admin token" in denied.json()["detail"]
    for action in ("apply", "retry"):
        res = client.post(f"/api/integrations/noctiflux/jobs/{job['id']}/{action}", json={"confirm_live": True})
        assert res.status_code == 403, (action, res.text)
    assert noctiflux.get_job(job["id"])["state"] == "verified"
    allowed = client.post(f"/api/integrations/noctiflux/jobs/{job['id']}/apply",
                          json={"confirm_live": True, "mode": "replace"}, headers=ADMIN)
    assert allowed.status_code == 200, allowed.text


def test_tag_writes_need_the_live_permission(client, setup, admin_required):
    wav = _wav(setup["library"] / "tags" / "a.wav")
    body = {"paths": [str(wav)], "tags": {"genre": "x"}}
    assert client.post("/api/tools/tag-propagate", json=body).status_code == 200
    live = {**body, "dry_run": False, "confirm_live": True}
    assert client.post("/api/tools/tag-propagate", json=live).status_code == 403
    restore = {"items": [{"path": str(wav), "tags": {}}], "confirm_live": True}
    assert client.post("/api/tools/tag-restore", json=restore).status_code == 403


def test_malformed_routes_and_items_are_refused(client, setup):
    _configure(client, setup)
    for routes in ("x", ["x"], [{"match": "all"}]):
        res = client.put("/api/integrations/noctiflux/routes", json={"routes": routes})
        assert res.status_code == 400, (routes, res.text)
    assert client.post("/api/integrations/noctiflux/send", json={"items": ["x"]}).status_code == 400


# ── Collision names ──────────────────────────────────────────────────────────


def test_a_name_collision_keeps_the_file_extension(tmp_path, monkeypatch):
    from audiotheca.engine import DeduplicationEngine

    library = tmp_path / "lib"
    (library / "in").mkdir(parents=True)
    (library / "out").mkdir()
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    (library / "out" / "kick.wav").write_bytes(b"first")
    source = library / "in" / "kick.wav"
    source.write_bytes(b"second")
    engine = DeduplicationEngine(root_dir=library, dry_run=False, max_workers=1)
    assert engine.safe_move(source, library / "out" / "kick.wav") is True
    assert (library / "out" / "kick_1.wav").read_bytes() == b"second"
    assert (library / "out" / "kick.wav").read_bytes() == b"first"
    assert library / "in" in engine._moved_from


# ── Restructure ──────────────────────────────────────────────────────────────


def _restructure(monkeypatch, tmp_path, rows):
    from api import restructure_execute

    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path / "lib"))
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    monkeypatch.setattr(restructure_execute.rst_fb, "get_section_approvals", lambda stamp: {"drums"})
    monkeypatch.setattr(restructure_execute.rst_fb, "load_store", lambda: None)
    monkeypatch.setattr(restructure_execute.rst_fb, "apply_override_to_paths",
                        lambda root, current, dest, rel, store: (dest, rel))
    monkeypatch.setattr(restructure_execute.report_loader, "load_restructure",
                        lambda stamp, limit=None, offset=0: (rows, len(rows)))
    return restructure_execute.execute_approved_sections("20261221_000000", dry_run=False, root=str(tmp_path / "lib"))


def _row(src: Path, dest: Path):
    return SimpleNamespace(section="drums", status="READY", current_path=str(src), planned_destination=str(dest))


def test_restructure_reports_a_partial_run(tmp_path, monkeypatch):
    library = tmp_path / "lib"
    for name in ("a", "b", "taken", "stay"):
        (library / "in" / name).mkdir(parents=True)
    (library / "sorted" / "taken").mkdir(parents=True)
    rows = [_row(library / "in" / "a", library / "sorted" / "a"),
            _row(library / "in" / "taken", library / "sorted" / "taken"),
            _row(library / "in" / "stay", library / "in" / "stay")]
    result = _restructure(monkeypatch, tmp_path, rows)
    assert result["ok"] is False and result["partial"] is True and result["failed"] == 1
    assert (library / "sorted" / "a").is_dir() and (library / "in" / "taken").is_dir()
    assert [r.get("already_in_place") for r in result["results"]] == [None, None, True]

    clean = _restructure(monkeypatch, tmp_path, [_row(library / "in" / "b", library / "sorted" / "b")])
    assert clean["ok"] is True and clean["partial"] is False and clean["failed"] == 0


# ── Scene names ──────────────────────────────────────────────────────────────


def test_scene_names_cannot_carry_a_folder(tmp_path, monkeypatch):
    from audiotheca import scene_feedback
    for good in ("Artist-Album-2026-GRP", "a.b"):
        assert scene_feedback.is_plain_name(good)
    for bad in ("", ".", "..", "a/b", "a\\b", "..\\x", "x\0y"):
        assert not scene_feedback.is_plain_name(bad)
    with pytest.raises(ValueError):
        scene_feedback.override_name(source_path=str(tmp_path / "rel"), proposed_name="../elsewhere")


# ── Engine detection ─────────────────────────────────────────────────────────


def test_engine_is_recognised_by_code_folder_or_packaged_binary(tmp_path, monkeypatch):
    from api import engine_lock

    code = tmp_path / "app"
    code.mkdir()
    script = code / "main.py"
    script.write_text("", encoding="utf-8")
    monkeypatch.setattr(engine_lock, "engine_main_script", lambda: script)
    monkeypatch.setattr(engine_lock, "engine_executable", lambda: None)
    assert engine_lock.is_engine_command(["python3", str(script), "--root", "/library"])
    assert engine_lock.is_engine_command(["python3", "-u", str(script)])
    assert not engine_lock.is_engine_command(["python3", str(tmp_path / "data" / "main.py")])
    assert not engine_lock.is_engine_command(["python3", "tool.py", "--config", str(script)])
    assert not engine_lock.is_engine_command([])

    binary = tmp_path / "audiotheca-engine"
    binary.write_text("", encoding="utf-8")
    monkeypatch.setattr(engine_lock, "engine_executable", lambda: binary)
    assert engine_lock.is_engine_command([str(binary), "--root", "/library"])


# ── OSC settings ─────────────────────────────────────────────────────────────


def test_osc_env_override_is_not_saved(monkeypatch, tmp_path):
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    monkeypatch.delenv("AUDIOTHECA_OSC_PORT", raising=False)
    monkeypatch.setenv("AUDIOTHECA_OSC_HOST", "127.0.0.1")
    osc_out.update_settings({"host": "localhost", "port": 9001})
    shown = osc_out.update_settings({"enabled": True})
    assert shown["host"] == "127.0.0.1"
    saved = json.loads(osc_out.config_path().read_text(encoding="utf-8"))
    assert saved["host"] == "localhost" and saved["port"] == 9001 and saved["enabled"] is True


def test_osc_lookup_is_reused_and_survives_a_scoped_address(monkeypatch):
    calls = []

    def lookup(host, port, *args, **kwargs):
        calls.append(host)
        return [(osc_out.socket.AF_INET6, osc_out.socket.SOCK_DGRAM, 17, "", ("fe80::1%eth0", port, 0, 2)),
                (osc_out.socket.AF_INET, osc_out.socket.SOCK_DGRAM, 17, "", ("127.0.0.1", port))]

    monkeypatch.setattr(osc_out.socket, "getaddrinfo", lookup)
    osc_out._resolved.clear()
    first = osc_out._resolve("mixer.local", 9000, local_only=False)
    assert osc_out._resolve("mixer.local", 9000, local_only=False) == first
    assert calls == ["mixer.local"]
    osc_out._resolved.clear()


# ── Ledger ───────────────────────────────────────────────────────────────────


def test_ledger_reads_only_new_lines_and_notices_a_replaced_file(tmp_path, monkeypatch):
    path = tmp_path / "ledger.jsonl"
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", path)

    def line(entry_id: str, status: str, **more) -> str:
        return json.dumps({"id": entry_id, "status": status, "batch": "b", **more}) + "\n"

    path.write_text(line("1", "pending", src="a") + line("1", "committed"), encoding="utf-8")
    first = transaction_ledger._load_entries()
    assert [(e["id"], e["status"]) for e in first] == [("1", "committed")]
    first[0]["status"] = "changed by the caller"

    with open(path, "a", encoding="utf-8") as handle:
        handle.write(line("2", "pending", src="b"))
        handle.write('{"id": "3", "status": "pend')  # a line another process is still writing
    assert [(e["id"], e["status"]) for e in transaction_ledger._load_entries()] == [("1", "committed"), ("2", "pending")]
    with open(path, "a", encoding="utf-8") as handle:
        handle.write('ing"}\n')
    assert [e["id"] for e in transaction_ledger._load_entries()] == ["1", "2", "3"]

    path.write_text(line("9", "pending", src="z"), encoding="utf-8")
    assert [e["id"] for e in transaction_ledger._load_entries()] == ["9"]
    path.unlink()
    assert transaction_ledger._load_entries() == []
