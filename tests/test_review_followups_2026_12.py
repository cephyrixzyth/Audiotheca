"""Tests for the follow-up changes to the December 2026 whole-app review."""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
from pathlib import Path
from urllib.error import URLError

import pytest

from audiotheca import job_control
from api import process_control, security


def _library(monkeypatch, tmp_path: Path) -> Path:
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path])
    target = tmp_path / "clip.wav"
    target.write_bytes(b"RIFF")
    return target


# ------------------------------------------------------------------ tag writing


def test_tag_propagate_previews_unless_told_otherwise(client, monkeypatch, tmp_path):
    target = _library(monkeypatch, tmp_path)
    res = client.post("/api/tools/tag-propagate", json={"paths": [str(target)], "tags": {"scene": "A"}})
    assert res.status_code == 200
    assert res.json()["dry_run"] is True
    assert not list(tmp_path.glob("*.audiotheca.json"))


def test_tag_propagate_live_needs_confirmation(client, monkeypatch, tmp_path):
    target = _library(monkeypatch, tmp_path)
    body = {"paths": [str(target)], "tags": {"scene": "A"}, "dry_run": False}
    refused = client.post("/api/tools/tag-propagate", json=body)
    assert refused.status_code == 400
    assert "confirm_live" in refused.json()["detail"]
    assert not list(tmp_path.glob("*.audiotheca.json"))

    done = client.post("/api/tools/tag-propagate", json={**body, "confirm_live": True})
    assert done.status_code == 200
    assert done.json()["applied"] == 1
    assert json.loads((tmp_path / "clip.wav.audiotheca.json").read_text())["tags"] == {"scene": "A"}


def test_tag_propagate_rejects_a_non_boolean_dry_run(client, monkeypatch, tmp_path):
    target = _library(monkeypatch, tmp_path)
    res = client.post("/api/tools/tag-propagate", json={"paths": [str(target)], "tags": {}, "dry_run": "no"})
    assert res.status_code == 400


def test_tag_writes_are_refused_on_a_read_only_library(client, monkeypatch, tmp_path):
    target = _library(monkeypatch, tmp_path)
    monkeypatch.setattr(security, "read_only_library_roots", lambda: [tmp_path])
    single = client.post("/api/tools/prop-inject", json={"path": str(target), "tags": {"key": "C"}})
    assert single.status_code == 409
    batch = client.post(
        "/api/tools/tag-propagate",
        json={"paths": [str(target)], "tags": {"key": "C"}, "dry_run": False, "confirm_live": True},
    )
    assert batch.status_code == 409
    # Reading and previewing still work.
    assert client.post("/api/tools/prop-inject", json={"path": str(target), "read": True}).status_code == 200
    assert client.post("/api/tools/tag-propagate", json={"paths": [str(target)], "tags": {}}).status_code == 200


def test_sidecar_write_failure_is_reported(tmp_path, monkeypatch):
    from audiotheca import prop_inj
    target = tmp_path / "clip.wav"
    target.write_bytes(b"RIFF")

    def boom(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(Path, "write_text", boom)
    result = prop_inj.inject_properties(str(target), tags={"a": "b"})
    assert result["applied"] is False and "disk full" in result["error"]


# ------------------------------------------------------- engine parent watchdog


@pytest.fixture
def fresh_watchdog(monkeypatch):
    monkeypatch.setattr(job_control, "_parent_checked_at", 0.0)
    monkeypatch.setattr(job_control, "_parent_gone", False)
    monkeypatch.delenv("AUDIOTHECA_CONTROL_FILE", raising=False)


def _dead_pid() -> int:
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    return proc.pid


def test_no_launcher_means_no_watchdog(fresh_watchdog, monkeypatch):
    monkeypatch.delenv(job_control.PARENT_PID_ENV, raising=False)
    assert job_control.parent_gone() is False
    job_control.cooperative_checkpoint("p1", "Phase 1")


def test_live_launcher_keeps_the_scan_running(fresh_watchdog, monkeypatch):
    monkeypatch.setenv(job_control.PARENT_PID_ENV, str(os.getpid()))
    assert job_control.parent_gone() is False
    job_control.phase_checkpoint("p1", "Phase 1")


def test_scan_stops_at_a_checkpoint_when_the_launcher_is_gone(fresh_watchdog, monkeypatch):
    events: list[dict] = []
    monkeypatch.setattr(job_control, "_emit_progress_event", events.append)
    monkeypatch.setenv(job_control.PARENT_PID_ENV, str(_dead_pid()))
    with pytest.raises(job_control.PhaseStopRequested):
        job_control.cooperative_checkpoint("p3", "Hashing")
    assert events and events[-1]["type"] == "phase_stopped"
    # Once seen, every later checkpoint stops too, without waiting for the next check.
    with pytest.raises(job_control.PhaseStopRequested):
        job_control.phase_checkpoint("p4", "Reports")


def test_launcher_check_is_throttled(fresh_watchdog, monkeypatch):
    calls: list[int] = []
    monkeypatch.setattr(job_control, "_pid_alive", lambda pid: calls.append(pid) or True)
    monkeypatch.setenv(job_control.PARENT_PID_ENV, "4242")
    for _ in range(50):
        assert job_control.parent_gone() is False
    assert calls == [4242]


def test_job_runner_names_itself_to_the_engine():
    source = Path(security.__file__).with_name("job_runner.py").read_text(encoding="utf-8")
    assert "env[PARENT_PID_ENV] = str(os.getpid())" in source


# ------------------------------------------------------------------- exit codes


def test_stop_exit_code_is_not_shared_with_python_errors():
    assert job_control.STOP_EXIT_CODE not in (0, 1, 2)


def test_cli_returns_the_stop_code(monkeypatch):
    from audiotheca import cli

    class Engine:
        mirror_reports = False

        def __init__(self, **_kwargs):
            pass

        def run(self):
            return "stopped"

    monkeypatch.setattr(cli, "DeduplicationEngine", Engine)
    args = type("Args", (), {"dry_run": True, "root": ".", "mirror_reports": False})()
    assert cli._cmd_scan(args) == job_control.STOP_EXIT_CODE


def test_bad_arguments_still_exit_two():
    proc = subprocess.run(
        [sys.executable, "-c", "import argparse; argparse.ArgumentParser().parse_args(['--nope'])"],
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 2 != job_control.STOP_EXIT_CODE


# ------------------------------------------------------------- catalog sync guard


def test_catalog_sync_refuses_private_and_plain_http_urls(monkeypatch, tmp_path):
    from audiotheca import version_verify as vv
    monkeypatch.setattr(vv, "MANIFEST_PATH", tmp_path / "manifest.json")
    monkeypatch.delenv(vv.PRIVATE_CATALOG_ENV, raising=False)
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    opened: list[str] = []
    monkeypatch.setattr(vv.urllib.request, "urlopen", lambda req, **_kw: opened.append(req.full_url))
    for url in ("https://127.0.0.1/catalog.json", "https://[::ffff:10.0.0.5]/c.json", "http://example.com/c.json"):
        result = vv.sync_catalog_from_url(url)
        assert result["ok"] is False, url
        assert vv.PRIVATE_CATALOG_ENV in result["error"], result
    assert opened == []


def test_catalog_sync_private_opt_in(monkeypatch, tmp_path):
    import io

    from audiotheca import version_verify as vv
    monkeypatch.setattr(vv, "MANIFEST_PATH", tmp_path / "manifest.json")
    monkeypatch.setenv(vv.PRIVATE_CATALOG_ENV, "1")
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    body = json.dumps({"products": {"demo": {"version": "1.2.0"}}}).encode()
    monkeypatch.setattr(vv.urllib.request, "urlopen", lambda req, **_kw: io.BytesIO(body))
    result = vv.sync_catalog_from_url("http://192.168.1.20/catalog.json")
    assert result["ok"] is True and result["merged"] == 1


def test_catalog_sync_caps_the_download(monkeypatch, tmp_path):
    import io

    from audiotheca import version_verify as vv
    monkeypatch.setattr(vv, "MANIFEST_PATH", tmp_path / "manifest.json")
    monkeypatch.setenv(vv.PRIVATE_CATALOG_ENV, "1")
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    monkeypatch.setattr(vv, "MAX_CATALOG_BYTES", 16)
    monkeypatch.setattr(vv.urllib.request, "urlopen", lambda req, **_kw: io.BytesIO(b"x" * 64))
    result = vv.sync_catalog_from_url("http://192.168.1.20/catalog.json")
    assert result["ok"] is False and "larger" in result["error"]


# ------------------------------------------------- connect to the checked address


def test_pinned_connection_uses_the_checked_address(monkeypatch):
    seen: list[tuple] = []

    def fake_getaddrinfo(host, port, **_kw):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    def fake_connect(address, *_args, **_kw):
        seen.append(address)
        raise OSError("stop here")

    monkeypatch.setattr(security.socket, "getaddrinfo", fake_getaddrinfo)
    monkeypatch.setattr(security.socket, "create_connection", fake_connect)
    conn = security._PinnedHTTPSConnection("vendor.example", 443, timeout=1)
    with pytest.raises(OSError, match="stop here"):
        conn.connect()
    assert seen == [("93.184.216.34", 443)]


def test_pinned_connection_refuses_a_name_that_turned_private(monkeypatch):
    def fake_getaddrinfo(host, port, **_kw):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]

    def no_connect(*_args, **_kw):
        raise AssertionError("must not connect")

    monkeypatch.setattr(security.socket, "getaddrinfo", fake_getaddrinfo)
    monkeypatch.setattr(security.socket, "create_connection", no_connect)
    conn = security._PinnedHTTPSConnection("rebind.example", 443, timeout=1)
    with pytest.raises(URLError, match="blocked network"):
        conn.connect()


# ------------------------------------------------------------------- audit log


def test_audit_log_rotates_past_the_limit(monkeypatch, tmp_path):
    log = tmp_path / "security_audit.jsonl"
    monkeypatch.setattr(security, "AUDIT_LOG_PATH", log)
    monkeypatch.setattr(security, "AUDIT_LOG_MAX_BYTES", 200)
    for index in range(20):
        security.audit("test_action", index=index)
    older = tmp_path / "security_audit.jsonl.1"
    assert older.is_file()
    assert log.stat().st_size <= 400
    assert security.read_audit_log()[-1]["index"] == 19


# ------------------------------------------------------------------ port owners


def test_port_owners_are_found_in_one_lookup():
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        owners = process_control._port_owner_pids([port, port + 1])
    if sys.platform == "win32" or owners:
        assert owners.get(port) == os.getpid()


def test_windows_port_lookup_is_a_single_powershell_call(monkeypatch):
    calls: list[list[str]] = []

    def fake_run(cmd, **_kw):
        calls.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout="8787 1200\n8790 1300\njunk\n", stderr="")

    monkeypatch.setattr(process_control.sys, "platform", "win32")
    monkeypatch.setattr(process_control.subprocess, "run", fake_run)
    owners = process_control._port_owner_pids(range(8787, 8798))
    assert owners == {8787: 1200, 8790: 1300}
    assert len(calls) == 1 and "8787,8788" in calls[0][-1]


# ----------------------------------------------------------------- archive diff


@pytest.mark.skipif(sys.platform == "win32", reason="needs symlinks")
def test_archive_diff_opens_the_checked_archive_path(client, monkeypatch, tmp_path):
    import zipfile

    library = tmp_path / "lib"
    outside = tmp_path / "outside"
    (library / "pack").mkdir(parents=True)
    (outside / "deep").mkdir(parents=True)
    with zipfile.ZipFile(outside / "pack.zip", "w") as archive:
        archive.writestr("secret.txt", "x")
    with zipfile.ZipFile(library / "pack.zip", "w") as archive:
        archive.writestr("inside.txt", "x")
    (library / "link").symlink_to(outside / "deep")
    monkeypatch.setattr(security, "library_roots", lambda: [library])
    # Read as text this is lib/pack.zip; followed by the OS it is outside/pack.zip.
    res = client.get(
        "/api/runs/20261215_0102/archive-diff",
        params={"archive_path": str(library / "link" / ".." / "pack.zip"), "folder_path": str(library / "pack")},
    )
    assert res.status_code == 200, res.text
    text = json.dumps(res.json())
    assert "inside.txt" in text and "secret.txt" not in text


# -------------------------------------------------------------- report CSV cache


def test_report_csv_is_parsed_once_until_the_file_changes(monkeypatch, tmp_path):
    from api import report_loader

    report = tmp_path / "investigate_20261215_0102.csv"
    report.write_text("Path,Bucket\n/a.wav,x\n", encoding="utf-8")
    monkeypatch.setattr(report_loader, "_report_path", lambda stamp, prefix: report)
    monkeypatch.setattr(report_loader, "_CSV_CACHE", type(report_loader._CSV_CACHE)())
    parses: list[int] = []
    real_reader = report_loader.csv.DictReader

    def counting_reader(handle):
        parses.append(1)
        return real_reader(handle)

    monkeypatch.setattr(report_loader.csv, "DictReader", counting_reader)
    first = report_loader._read_csv("20261215_0102", "investigate")
    second = report_loader._read_csv("20261215_0102", "investigate")
    assert first == second == [{"Path": "/a.wav", "Bucket": "x"}]
    assert len(parses) == 1
    # A caller that trims its own list does not change what the next caller gets.
    second.clear()
    assert len(report_loader._read_csv("20261215_0102", "investigate")) == 1

    report.write_text("Path,Bucket\n/a.wav,x\n/b.wav,y\n", encoding="utf-8")
    assert len(report_loader._read_csv("20261215_0102", "investigate")) == 2
    assert len(parses) == 2

    report.unlink()
    assert report_loader._read_csv("20261215_0102", "investigate") == []
