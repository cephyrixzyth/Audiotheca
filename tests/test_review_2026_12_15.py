"""Regression tests for the December 2026 whole-app review."""

from __future__ import annotations

import asyncio
import ipaddress
import os
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from api import engine_lock, job_runner, report_loader, security
from api.server import app


# --------------------------------------------------------------- outbound URL guard


@pytest.mark.parametrize(
    "address",
    [
        "::ffff:127.0.0.1",  # IPv4-mapped loopback
        "::ffff:169.254.169.254",  # IPv4-mapped cloud metadata
        "::ffff:192.168.1.10",
        "64:ff9b::7f00:1",  # NAT64 loopback
        "2002:7f00:1::1",  # 6to4 loopback
        "::",
        "100.64.1.1",
        "fd00::1",
    ],
)
def test_non_public_addresses_are_blocked(address):
    assert security._address_blocked(ipaddress.ip_address(address))


@pytest.mark.parametrize("address", ["93.184.216.34", "::ffff:93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"])
def test_public_addresses_are_allowed(address):
    assert not security._address_blocked(ipaddress.ip_address(address))


@pytest.mark.parametrize("url", ["https://[::ffff:127.0.0.1]/feed", "https://[::ffff:169.254.169.254]/latest", "https://[::]/"])
def test_ipv6_spellings_of_private_hosts_are_refused(url):
    with pytest.raises(HTTPException) as err:
        security.validate_harvest_url(url)
    assert err.value.status_code == 400


def test_redirect_to_a_private_host_is_refused(monkeypatch):
    monkeypatch.setattr(security, "validate_harvest_url", _only_public)
    handler = security._CheckedRedirects()
    request = Request("https://vendor.example/list")
    with pytest.raises(URLError, match="Redirect refused"):
        handler.redirect_request(request, None, 302, "Found", {}, "https://internal.example/admin")
    follow = handler.redirect_request(request, None, 302, "Found", {}, "https://vendor.example/moved")
    assert follow is not None and follow.full_url == "https://vendor.example/moved"


def _only_public(url: str) -> str:
    if "internal" in url:
        raise HTTPException(status_code=400, detail="URL host resolves to blocked network: internal.example")
    return url


# --------------------------------------------------------------- symlinked folders


@pytest.mark.skipif(sys.platform == "win32", reason="needs POSIX symlinks")
def test_tools_read_the_checked_path_not_the_raw_one(api_token, monkeypatch, tmp_path):
    """library/link/../secret.txt collapses to library/secret.txt; the OS would follow the link out."""
    library = tmp_path / "library"
    outside = tmp_path / "outside"
    (outside / "dir").mkdir(parents=True)
    library.mkdir()
    (outside / "secret.txt").write_text("TOPSECRET https://leak.example/a\n", encoding="utf-8")
    (library / "link").symlink_to(outside / "dir")
    monkeypatch.setattr(security, "library_roots", lambda: [library])
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})

    raw = f"{library}/link/../secret.txt"
    carved = client.post("/api/tools/carve/strings", json={"path": raw})
    assert carved.status_code == 200
    assert "TOPSECRET" not in carved.text and "leak.example" not in carved.text

    found = client.post("/api/tools/phonetic-search", json={"path": raw, "query": "TOPSECRET", "phonetic": False})
    assert found.status_code == 200 and found.json()["token_hits"] == []


def test_phonetic_search_reads_a_library_file(api_token, monkeypatch, tmp_path):
    """Searching a file by path used to fail with a server error."""
    library = tmp_path / "library"
    library.mkdir()
    (library / "notes.txt").write_text("The drummer hits the kick drum", encoding="utf-8")
    monkeypatch.setattr(security, "library_roots", lambda: [library])
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})
    found = client.post("/api/tools/phonetic-search", json={"path": str(library / "notes.txt"), "query": "kick"})
    assert found.status_code == 200
    assert found.json()["match_ratio"] > 0


# --------------------------------------------------------------- Studio bounces


def test_dropped_upload_leaves_no_partial_bounce(api_token, monkeypatch, tmp_path):
    from api.routers import studio

    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(security, "library_roots", lambda: [library])

    class DroppedRequest:
        headers: dict[str, str] = {}

        async def stream(self):
            yield b"RIFF" + b"\0" * 64
            raise RuntimeError("client disconnected")

    with pytest.raises(RuntimeError):
        asyncio.run(studio.save_bounce(DroppedRequest(), name="mix.wav", folder=""))
    assert list((library / studio.BOUNCE_FOLDER).iterdir()) == []


# --------------------------------------------------------------- scan watcher


class _Engine:
    """A stand-in engine process that keeps running until it is stopped."""

    pid = 4242

    def __init__(self) -> None:
        self.returncode: int | None = None
        self.terminated = False

    def poll(self):
        return self.returncode

    def terminate(self):
        self.terminated = True
        self.returncode = -15

    def wait(self, timeout=None):
        return self.returncode

    def kill(self):
        self.returncode = -9


@pytest.fixture
def watch_env(tmp_path, monkeypatch):
    reports = tmp_path / "reports"
    reports.mkdir()
    monkeypatch.setattr(report_loader, "REPORT_DIR", reports)
    monkeypatch.setattr(engine_lock, "report_dir", lambda: reports)
    monkeypatch.setattr(engine_lock, "workspace_root", lambda: tmp_path)
    monkeypatch.setattr(job_runner.process_control, "append_session_event", lambda *_a, **_k: None)
    monkeypatch.setattr(job_runner, "collect_metrics", lambda **_k: {})
    manager = job_runner.JobManager()
    monkeypatch.setattr(manager, "_persist_job", lambda *_a, **_k: None)
    monkeypatch.setattr(manager, "_notify_finished", lambda *_a, **_k: None)
    return manager, reports


def _watch(manager, job, proc, reports):
    stdout_log = reports / "out.log"
    stderr_log = reports / "err.log"
    stdout_log.touch()
    return manager._watch(
        job, proc, reports / "progress.jsonl", reports / "control.json", str(reports),
        stderr_log, stderr_log.open("w", encoding="utf-8"), stdout_log, stdout_log.open("a", encoding="utf-8"),
    )


def test_watcher_failure_stops_the_engine(watch_env, monkeypatch):
    manager, reports = watch_env
    import net_safe

    def broken(_root):
        raise OSError("network probe exploded")

    monkeypatch.setattr(net_safe, "evaluate_job_network", broken)
    job = job_runner.JobState(job_id="job1", status="running", dry_run=False, root=str(reports), started_at=time.time())
    proc = _Engine()
    asyncio.run(_watch(manager, job, proc, reports))
    assert proc.terminated, "an engine nobody is watching must not keep changing the library"
    assert job.status == "failed"
    assert "engine was stopped" in (job.error or "")


def test_engine_output_is_forwarded_once_and_incrementally(watch_env, monkeypatch):
    manager, reports = watch_env
    import net_safe

    monkeypatch.setattr(net_safe, "evaluate_job_network", lambda _root: {"should_pause": False})
    job = job_runner.JobState(job_id="job2", status="running", dry_run=True, root=str(reports), started_at=time.time())
    proc = _Engine()
    stdout_log = reports / "out.log"

    async def run() -> None:
        task = asyncio.ensure_future(_watch(manager, job, proc, reports))
        await asyncio.sleep(0.1)
        with stdout_log.open("ab") as out:
            out.write(b"[!] first warning\n[!] half a li")
        await asyncio.sleep(0.8)
        with stdout_log.open("ab") as out:
            out.write(b"ne arrives later\n[!] last warning without newline")
        await asyncio.sleep(0.8)
        proc.returncode = 0
        await task

    asyncio.run(run())
    lines = [event["line"] for event in job.events if event.get("type") == "engine_log"]
    assert lines == ["[!] first warning", "[!] half a line arrives later", "[!] last warning without newline"]


def test_engine_that_cannot_start_releases_everything(tmp_path, monkeypatch):
    reports = tmp_path / "reports"
    reports.mkdir()
    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(report_loader, "REPORT_DIR", reports)
    monkeypatch.setattr(engine_lock, "report_dir", lambda: reports)
    monkeypatch.setattr(engine_lock, "workspace_root", lambda: tmp_path)
    monkeypatch.setattr(engine_lock, "find_orphan_engines", lambda: [])
    monkeypatch.setattr(job_runner, "ensure_library_path", lambda raw, **_: Path(raw))
    monkeypatch.delenv("AUDIOTHECA_SCAN_COOLDOWN_S", raising=False)

    def missing(*_a, **_k):
        raise FileNotFoundError("engine binary is gone")

    monkeypatch.setattr(job_runner.subprocess, "Popen", missing)
    manager = job_runner.JobManager()
    with pytest.raises(RuntimeError, match="could not be started"):
        asyncio.run(manager.start(dry_run=True, root=str(library)))
    assert engine_lock.active_engine() is None
    assert [p.name for p in reports.iterdir() if p.name.startswith((".control_", ".engine_std"))] == []


# --------------------------------------------------------------- browse enrichment


def test_browse_enrichment_parses_the_audit_report_once(monkeypatch, tmp_path):
    from api import browse_api

    monkeypatch.setattr(report_loader, "REPORT_DIR", tmp_path)
    stamp = "20261215_0102"
    report = tmp_path / f"Scan_Audit_{stamp}.csv"
    report.write_text(
        "Section,Item Name,Current Path,Vendor,ID Method,Status,Investigation Bucket\n"
        "Plugins,Synth,/library/Synth,Acme,NAME,identified,\n",
        encoding="utf-8",
    )
    calls = 0
    real = browse_api._load_audit_map

    def counting(run):
        nonlocal calls
        calls += 1
        return real(run)

    monkeypatch.setattr(browse_api, "_load_audit_map", counting)
    browse_api._audit_index.cache_clear()
    entries = [{"name": "Synth", "path": "/library/Synth", "is_dir": True, "size": None}]
    first = browse_api.enrich_entries(entries, stamp)
    second = browse_api.enrich_entries(entries, stamp)
    assert first == second and first[0]["vendor"] == "Acme" and first[0]["status"] == "identified"
    assert calls == 1

    # A rewritten report is picked up.
    report.write_text(
        "Section,Item Name,Current Path,Vendor,ID Method,Status,Investigation Bucket\n"
        "Plugins,Synth,/library/Synth,Other Vendor,NAME,identified,\n",
        encoding="utf-8",
    )
    assert browse_api.enrich_entries(entries, stamp)[0]["vendor"] == "Other Vendor"
    assert calls == 2


# --------------------------------------------------------------- misc


def test_api_token_file_is_created_owner_only(monkeypatch, tmp_path):
    token_path = tmp_path / ".api_token"
    monkeypatch.delenv("AUDIOTHECA_API_TOKEN", raising=False)
    monkeypatch.setattr(security, "TOKEN_PATH", token_path)
    monkeypatch.setattr(security, "audit", lambda *_a, **_k: None)
    token = security.get_api_token()
    assert token and security.get_api_token() == token
    if os.name != "nt":
        assert token_path.stat().st_mode & 0o777 == 0o600


def test_sidecar_vst3_folder_matches_the_platform(monkeypatch):
    import daw_side

    if os.name == "nt":
        pytest.skip("POSIX folders")
    monkeypatch.setattr(daw_side.sys, "platform", "linux")
    assert daw_side.system_vst3_dir() == Path.home() / ".vst3"
    monkeypatch.setattr(daw_side.sys, "platform", "darwin")
    assert daw_side.system_vst3_dir() == Path.home() / "Library" / "Audio" / "Plug-Ins" / "VST3"


def test_semver_scan_spec_handler_runs(monkeypatch, tmp_path):
    """SEMVER-SCN passed arguments check_installation does not take, so it always failed."""
    import version_verify
    from audiotheca.spec import invoke_handler

    monkeypatch.setattr(version_verify, "load_manifest", lambda: {"products": {}})
    install = tmp_path / "Acme Synth"
    install.mkdir()
    result = invoke_handler("SEMVER-SCN", {"install_path": str(install), "expected_version": "2.0.0"})
    text = str(result)
    assert "Acme Synth" in text and "2.0.0" in text
