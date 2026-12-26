"""Automatic backups of Audiotheca's own data: what goes in, retention, schedule, admin-only API, restore."""

from __future__ import annotations

import json
import os
import sqlite3
import zipfile
from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api import accounts, security
from api.server import app
from audiotheca import backups

PROXY = {security.PROXY_SECRET_HEADER: "proxy-secret-for-tests"}


@pytest.fixture
def data(tmp_path, monkeypatch):
    reports = tmp_path / "data" / "dedupe_reports"
    reports.mkdir(parents=True)
    (reports / "scan_schedules.json").write_text('{"schedules": []}', encoding="utf-8")
    (reports / "decisions").mkdir()
    (reports / "decisions" / "run.json").write_text("{}", encoding="utf-8")
    (reports / "ai_lookup_cache").mkdir()
    (reports / "ai_lookup_cache" / "big.bin").write_bytes(b"x" * 100)
    (reports / "notifications.lock").write_text("", encoding="utf-8")
    conn = sqlite3.connect(reports / "audiotheca_jobs.sqlite3")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("CREATE TABLE jobs (id TEXT)")
    conn.execute("INSERT INTO jobs VALUES ('a1')")
    conn.commit()  # left open, with a WAL file, as a running server would
    monkeypatch.setattr(backups, "report_dir", lambda: reports)
    monkeypatch.setattr(backups, "workspace_root", lambda: tmp_path / "data")
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS_DIR", str(tmp_path / "no-extensions"))
    monkeypatch.delenv("AUDIOTHECA_BACKUP_DIR", raising=False)
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path / "library"])
    yield reports
    conn.close()


def test_backup_holds_data_and_accounts_but_not_caches(data, tmp_path):
    accounts.create_user("chris", "correct horse 1", role="admin", first_admin=True)
    result = backups.create_backup()
    assert result["outcome"] == "ok"
    path = tmp_path / "data" / "backups" / result["name"]
    assert path.is_file()
    if os.name != "nt":
        assert path.stat().st_mode & 0o077 == 0
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        assert "dedupe_reports/scan_schedules.json" in names
        assert "dedupe_reports/decisions/run.json" in names
        assert "dedupe_reports/audiotheca_jobs.sqlite3" in names
        assert "accounts/accounts.sqlite3" in names  # kept outside the data folder in tests
        assert not any("ai_lookup_cache" in n or n.endswith((".lock", "-wal", "-shm")) for n in names)
        manifest = json.loads(zf.read("backup_manifest.json"))
        assert manifest["format"] == 1
        copy = tmp_path / "check.sqlite3"
        copy.write_bytes(zf.read("dedupe_reports/audiotheca_jobs.sqlite3"))
    rows = sqlite3.connect(copy).execute("SELECT id FROM jobs").fetchall()
    assert rows == [("a1",)]  # committed rows still in the WAL are in the copy
    assert backups.load_settings()["last_run"]["outcome"] == "ok"


def test_keeps_only_the_newest(data, tmp_path):
    backups.save_settings({"keep": 2})
    names = [backups.create_backup()["name"] for _ in range(4)]
    left = [row["name"] for row in backups.list_backups()]
    assert left == names[::-1][:2]


def test_settings_validation(data, tmp_path):
    with pytest.raises(ValueError):
        backups.save_settings({"cron": "not a cron"})
    with pytest.raises(ValueError):
        backups.save_settings({"keep": 0})
    with pytest.raises(ValueError):
        backups.save_settings({"folder": "relative/path"})
    with pytest.raises(ValueError, match="inside the data folder"):
        backups.save_settings({"folder": str(data / "backups")})
    with pytest.raises(ValueError, match="library"):
        backups.save_settings({"folder": str(tmp_path / "library" / "backups")})
    elsewhere = tmp_path / "nas-backups"
    status = backups.save_settings({"folder": str(elsewhere), "cron": "@daily", "keep": 3})
    assert status["folder_in_use"] == str(elsewhere)
    assert backups.create_backup()["name"] in {p.name for p in elsewhere.iterdir()}


def test_schedule_window(data):
    backups.save_settings({"enabled": True, "cron": "30 3 * * *"})
    assert backups.is_due(datetime(2026, 12, 26, 3, 29, 40), datetime(2026, 12, 26, 3, 30, 10))
    assert not backups.is_due(datetime(2026, 12, 26, 3, 30, 10), datetime(2026, 12, 26, 3, 30, 40))
    backups.save_settings({"enabled": False})
    assert not backups.is_due(datetime(2026, 12, 26, 3, 29, 40), datetime(2026, 12, 26, 3, 30, 10))


def test_failed_scheduled_backup_is_recorded_and_notified(data, tmp_path, monkeypatch):
    blocker = tmp_path / "a-file"
    blocker.write_text("", encoding="utf-8")
    backups.save_settings({"folder": str(blocker / "sub")})
    sent = []
    from audiotheca import notify

    monkeypatch.setattr(notify, "send", lambda title, body, **_: sent.append(title))
    result = backups.scheduled_pass()
    assert result["outcome"] == "error"
    assert backups.load_settings()["last_run"]["outcome"] == "error"
    assert sent == ["Audiotheca backup failed"]


def test_backup_names_are_checked(data):
    with pytest.raises(backups.BackupError):
        backups.backup_path("../accounts/accounts.sqlite3")
    with pytest.raises(FileNotFoundError):
        backups.backup_path("audiotheca-backup-20260101-000000.zip")


def test_restore_moves_current_data_aside(data, tmp_path):
    name = backups.create_backup()["name"]
    (data / "scan_schedules.json").write_text('{"schedules": ["changed"]}', encoding="utf-8")
    (data / "new.json").write_text("{}", encoding="utf-8")
    result = backups.restore_backup(tmp_path / "data" / "backups" / name)
    assert json.loads((data / "scan_schedules.json").read_text(encoding="utf-8")) == {"schedules": []}
    assert not (data / "new.json").exists()
    aside = Path(result["moved_aside"][str(data)])
    assert (aside / "new.json").exists()


def test_restore_refuses_unsafe_paths(data, tmp_path):
    bad = tmp_path / "bad.zip"
    with zipfile.ZipFile(bad, "w") as zf:
        zf.writestr("backup_manifest.json", json.dumps({"sources": ["dedupe_reports"]}))
        zf.writestr("dedupe_reports/../../evil.txt", "x")
    with pytest.raises(backups.BackupError):
        backups.restore_backup(bad)
    assert data.is_dir()  # nothing was moved aside


# ── API ─────────────────────────────────────────────────────────────────────


@pytest.fixture
def web(monkeypatch, api_token):
    monkeypatch.setenv("AUDIOTHECA_PROXY_SECRET", "proxy-secret-for-tests")
    monkeypatch.setenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", "1")
    monkeypatch.setattr(security, "is_localhost", lambda _request: True)
    security._sessions.clear()
    security.rate_limiter._hits.clear()

    def make(username: str, password: str) -> TestClient:
        client = TestClient(app)
        client.headers.update(PROXY)
        assert client.post("/api/auth/login", json={"username": username, "password": password}).status_code == 200
        return client

    yield make
    security._sessions.clear()


def test_api_is_admin_only(data, web):
    accounts.create_user("chris", "correct horse 1", role="admin", first_admin=True)
    accounts.create_user("sam", "sam password 1", role="member")
    admin = web("chris", "correct horse 1")
    member = web("sam", "sam password 1")

    assert member.get("/api/backups").status_code == 403
    assert member.post("/api/backups/run").status_code == 403
    assert member.put("/api/backups/settings", json={"enabled": False}).status_code == 403

    status = admin.get("/api/backups").json()
    assert status["enabled"] is True and status["backups"] == []
    assert admin.put("/api/backups/settings", json={"cron": "nope"}).status_code == 400
    assert admin.put("/api/backups/settings", json={"keep": 5}).json()["keep"] == 5

    made = admin.post("/api/backups/run").json()
    name = made["name"]
    assert member.get(f"/api/backups/{name}/download").status_code == 403
    download = admin.get(f"/api/backups/{name}/download")
    assert download.status_code == 200
    assert download.content[:2] == b"PK"
    assert admin.get("/api/backups/not-a-backup.zip/download").status_code == 400
    assert member.delete(f"/api/backups/{name}").status_code == 403
    assert admin.delete(f"/api/backups/{name}").json() == {"ok": True}
    assert admin.get("/api/backups").json()["backups"] == []


def test_api_token_owner_can_manage_backups(data, client):
    assert client.post("/api/backups/run").status_code == 200
    assert len(client.get("/api/backups").json()["backups"]) == 1


def test_restore_queued_for_next_start(data, tmp_path):
    name = backups.create_backup()["name"]
    (data / "scan_schedules.json").write_text('{"schedules": ["changed"]}', encoding="utf-8")
    assert backups.apply_pending() is None
    backups.queue_restore(tmp_path / "data" / "backups" / name)
    assert backups.pending_path().is_file()
    assert backups.main(["apply-pending"]) == 0
    assert not backups.pending_path().exists()
    assert json.loads((data / "scan_schedules.json").read_text(encoding="utf-8")) == {"schedules": []}
