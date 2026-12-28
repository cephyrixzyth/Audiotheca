"""Automatic backups of Audiotheca's own data: what goes in, retention, schedule, admin-only API, restore."""

from __future__ import annotations

import json
import os
import sqlite3
import zipfile
from contextlib import closing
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
    conn.commit()
    conn.close()  # Restore requires the server to be stopped, including on Windows.
    monkeypatch.setattr(backups, "report_dir", lambda: reports)
    monkeypatch.setattr(backups, "workspace_root", lambda: tmp_path / "data")
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS_DIR", str(tmp_path / "no-extensions"))
    monkeypatch.delenv("AUDIOTHECA_MARKS_DB", raising=False)
    monkeypatch.setattr(accounts, "report_dir", lambda: reports)
    monkeypatch.delenv("AUDIOTHECA_BACKUP_DIR", raising=False)
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path / "library"])
    return reports


def test_backup_holds_data_and_accounts_but_not_caches(data, tmp_path):
    accounts.create_user("chris", "correct horse 1", role="admin", first_admin=True)
    accounts.new_upload(accounts.LOCAL_OWNER).write_bytes(b"incomplete")
    with closing(sqlite3.connect(data / "audiotheca_jobs.sqlite3")) as writer:
        writer.execute("INSERT INTO jobs VALUES ('a2')")
        writer.commit()
        result = backups.create_backup()
    assert result["outcome"] == "ok"
    path = tmp_path / "data" / "backups" / result["name"]
    assert path.is_file()
    if os.name != "nt":
        assert path.stat().st_mode & 0o077 == 0
    with zipfile.ZipFile(path) as zf:
        assert not any(".upload-" in name for name in zf.namelist())
        names = set(zf.namelist())
        assert "dedupe_reports/scan_schedules.json" in names
        assert "dedupe_reports/decisions/run.json" in names
        assert "dedupe_reports/audiotheca_jobs.sqlite3" in names
        assert "accounts/accounts.sqlite3" in names  # kept outside the data folder in tests
        assert not any("ai_lookup_cache" in n or n.endswith((".lock", "-wal", "-shm")) for n in names)
        manifest = json.loads(zf.read("backup_manifest.json"))
        assert manifest["format"] == 2
        copy = tmp_path / "check.sqlite3"
        copy.write_bytes(zf.read("dedupe_reports/audiotheca_jobs.sqlite3"))
    with closing(sqlite3.connect(copy)) as reader:
        assert reader.execute("SELECT id FROM jobs").fetchall() == [("a1",), ("a2",)]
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
        zf.writestr("backup_manifest.json", json.dumps({"format": 1, "files": 1, "sources": ["dedupe_reports"]}))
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
    assert member.post(f"/api/backups/{name}/verify").status_code == 403
    assert admin.post("/api/backups/not-a-backup.zip/verify").status_code == 400
    result = admin.post(f"/api/backups/{name}/verify").json()
    assert result["manifest_complete"] and result["sqlite_checked"] == 2
    assert result["components"]["accounts"]["bytes"] > 0
    assert admin.get("/api/backups").json()["last_verification"] == result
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


@pytest.mark.parametrize("failure", ["database", "folder", "write", "integrity"])
def test_incomplete_backup_never_prunes(data, monkeypatch, failure):
    from audiotheca import notify

    sent = []
    monkeypatch.setattr(notify, "send", lambda title, body, **_: sent.append(body))
    backups.save_settings({"keep": 1})
    good = backups.backup_path(backups.create_backup()["name"])
    prior = good.read_bytes()
    if failure == "database":
        (data / "broken.sqlite3").write_bytes(b"not a database")
    elif failure == "folder":
        original_walk = os.walk
        def inaccessible(folder, **kwargs):
            if folder == data:
                kwargs["onerror"](PermissionError(13, "Access denied", str(folder / "private")))
            return original_walk(folder, **kwargs)
        monkeypatch.setattr(os, "walk", inaccessible)
    elif failure == "write":
        def interrupt(*args, **kwargs):
            raise OSError(28, "No space left")
        monkeypatch.setattr(zipfile.ZipFile, "write", interrupt)
    else:
        monkeypatch.setattr(zipfile.ZipFile, "testzip", lambda _: "broken")
    result = backups.scheduled_pass()
    assert result["outcome"] == "error"
    assert backups.load_settings()["last_run"]["outcome"] == "error"
    assert sent == [result["detail"]]
    if failure == "database":
        assert "broken.sqlite3" in sent[0]
    if failure == "folder":
        assert "private" in sent[0]
    assert good.read_bytes() == prior and list(good.parent.iterdir()) == [good]


def legacy_zip(path, entries, **overrides):
    manifest = {"format": 1, "sources": ["dedupe_reports"], "files": len(entries), **overrides}
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("backup_manifest.json", json.dumps(manifest))
        for name, value in entries.items():
            zf.writestr(name, value)
    return path


@pytest.mark.parametrize("bad", [{"format": 3}, {"files": 0}, {"skipped": ["cannot read"]},
                                  {"sources": ["dedupe_reports", "unknown"]}])
def test_restore_requires_complete_manifest(data, tmp_path, bad):
    archive = legacy_zip(tmp_path / "legacy.zip", {"dedupe_reports/test": "sample"}, **bad)
    with pytest.raises(backups.BackupError):
        backups.restore_backup(archive)
    assert (data / "scan_schedules.json").exists()


def test_late_crc_failure_blocks_startup_and_records_outcome(data, tmp_path):
    archive = legacy_zip(tmp_path / "legacy.zip", {"dedupe_reports/first": "first file", "dedupe_reports/late": "late payload"})
    backups.queue_restore(archive)
    archive.write_bytes(archive.read_bytes().replace(b"late payload", b"bad! payload"))
    assert backups.main(["apply-pending"]) == 1
    assert backups.pending_path().is_file()
    assert backups.status()["last_restore"]["outcome"] == "error"
    assert (data / "scan_schedules.json").exists() and not (data / "first").exists()
    assert not list(data.parent.glob("*.before-restore-*"))
    assert not list(data.parent.glob(".audiotheca-restore-*"))
    legacy_zip(archive, {"dedupe_reports/first": "new"})
    assert backups.main(["apply-pending"]) == 0
    assert (data / "first").read_text() == "new"
    assert backups.status()["last_restore"]["outcome"] == "ok"


@pytest.mark.parametrize("failure", ["full", "second_swap", "rollback"])
def test_restore_rolls_back_every_target_or_blocks_startup(data, monkeypatch, failure):
    external = accounts.accounts_dir()
    (external / "user").write_bytes(b"saved")
    archive = backups.backup_path(backups.create_backup()["name"])
    (data / "current").write_bytes(b"latest")
    (external / "user").write_bytes(b"latest")
    backups.queue_restore(archive)
    if failure == "full":
        def full(*args, **kwargs):
            raise OSError(28, "disk full")
        monkeypatch.setattr(backups.shutil, "copyfileobj", full)
    else:
        real_rename = Path.rename
        installs = []

        def fail_second(path, destination):
            if path.name == "payload":
                installs.append(path)
                if len(installs) == 2:
                    raise OSError("second swap")
            if failure == "rollback" and ".before-restore-" in path.name:
                raise OSError("rollback")
            return real_rename(path, destination)
        monkeypatch.setattr(Path, "rename", fail_second)
    assert backups.main(["apply-pending"]) == 1
    assert failure.split("_")[0] in backups.status()["last_restore"]["detail"]
    if failure == "rollback":
        assert backups._journal().is_file()
        backups.pending_path().unlink()
        assert backups.main(["apply-pending"]) == 1
    else:
        assert not backups._journal().exists()
        assert (data / "current").read_bytes() == (external / "user").read_bytes() == b"latest"
        assert not list(data.parent.glob("*.before-restore-*"))
        assert not list(external.parent.glob(f"{external.name}.before-restore-*"))


def test_schedule_offsets_and_deployment(data, client, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_DEPLOYMENT", "split")
    result = backups.create_backup()
    status = client.get("/api/backups").json()
    preview = client.post("/api/schedules/preview", json={"cron": "@daily"}).json()
    assert status["server_zone"] == preview["server_zone"] and status["server_zone"]
    assert status["deployment"] == "split"
    for when in [status["next_run"], result["at"], status["backups"][0]["created_at"], *preview["next_runs"]]:
        assert datetime.fromisoformat(when).utcoffset() is not None


@pytest.mark.parametrize("start_external", [True, False])
def test_project_and_marks_layout_migration(data, tmp_path, monkeypatch, start_external):
    def layout(external):
        if external:
            monkeypatch.setenv("AUDIOTHECA_ACCOUNTS_DIR", str(tmp_path / "elsewhere" / "users"))
            monkeypatch.setenv("AUDIOTHECA_MARKS_DB", str(tmp_path / "elsewhere" / "marks-custom"))
        else:
            monkeypatch.delenv("AUDIOTHECA_ACCOUNTS_DIR", raising=False)
            monkeypatch.delenv("AUDIOTHECA_MARKS_DB", raising=False)

    from api import library_marks
    layout(start_external)
    project = accounts.save_project(accounts.LOCAL_OWNER, None, "Trial", iter([b"audio"]))
    library_marks.db_path().parent.mkdir(exist_ok=True, parents=True)
    with closing(sqlite3.connect(library_marks.db_path())) as marks:
        marks.execute("CREATE TABLE marks (id TEXT)")
        marks.execute("INSERT INTO marks VALUES ('favorite')")
        marks.commit()
    (data / "ucs_backups").mkdir()
    (data / "ucs_backups" / "undo.wav").write_bytes(b"original")
    archive = backups.backup_path(backups.create_backup()["name"])
    with zipfile.ZipFile(archive) as zf:
        assert "marks/library_marks.sqlite3" in zf.namelist()
        assert "accounts/accounts.sqlite3" in zf.namelist()
        assert zf.read("dedupe_reports/ucs_backups/undo.wav") == b"original"
    layout(not start_external)
    assert not accounts.db_path().exists()
    assert not library_marks.db_path().exists()
    verified = backups.verify_backup(archive)
    assert verified["sqlite_checked"] == 3
    assert not accounts.db_path().exists()
    assert not library_marks.db_path().parent.exists()
    if not start_external:
        library_marks.db_path().parent.mkdir(parents=True)
        Path(str(library_marks.db_path()) + "-wal").write_bytes(b"obsolete")
    result = backups.restore_backup(archive)
    assert verified["destinations"] == result["destinations"]
    assert accounts.list_projects(accounts.LOCAL_OWNER) == [project]
    assert accounts.project_file(accounts.LOCAL_OWNER, project["id"])[0].read_bytes() == b"audio"
    assert not Path(str(library_marks.db_path()) + "-wal").exists()
    with closing(sqlite3.connect(library_marks.db_path())) as marks:
        assert marks.execute("SELECT id FROM marks").fetchall() == [("favorite",)]


@pytest.mark.parametrize("start_external", [True, False])
def test_legacy_account_migration(data, tmp_path, monkeypatch, start_external):
    if start_external:
        archive = legacy_zip(tmp_path / "old.zip", {"accounts/project": b"old"}, sources=["dedupe_reports", "accounts"])
        monkeypatch.delenv("AUDIOTHECA_ACCOUNTS_DIR")
    else:
        archive = legacy_zip(tmp_path / "old.zip", {"dedupe_reports/accounts/project": b"old"})
    backups.restore_backup(archive)
    assert (accounts.accounts_dir() / "project").read_bytes() == b"old"


def test_rehearsal_never_extracts_over_live_data_and_preserves_last_success(data, client):
    archive = backups.backup_path(backups.create_backup()["name"])
    (data / "scan_schedules.json").write_bytes(b"live")
    (accounts.accounts_dir() / "project").write_bytes(b"recent")
    assert backups.main(["verify", str(archive)]) == 0
    prior = backups.status()["last_verification"]
    assert prior["manifest_complete"] and prior["sqlite_checked"] == 1
    legacy_zip(archive, {"dedupe_reports/bad.sqlite3": b"bad file"})
    result = client.post(f"/api/backups/{archive.name}/verify")
    assert result.status_code == 400 and "SQLite check failed" in result.text
    assert backups.status()["last_verification"] == prior
    assert (data / "scan_schedules.json").read_bytes() == b"live"
    assert (accounts.accounts_dir() / "project").read_bytes() == b"recent"
    assert not list(data.parent.glob("*.before-restore-*"))


def test_conflicting_layout_rejected_before_restore(data, monkeypatch):
    archive = backups.backup_path(backups.create_backup()["name"])
    monkeypatch.setenv("AUDIOTHECA_ACCOUNTS_DIR", str(data))
    with pytest.raises(backups.BackupError, match="Conflicting"):
        backups.restore_backup(archive)
    assert (data / "scan_schedules.json").exists()


def test_vanished_account_storage_does_not_age_out_previous_backup(data):
    project = accounts.accounts_dir() / "project.audiotheca"
    project.write_bytes(b"music")
    backups.save_settings({"keep": 1})
    archive = backups.backup_path(backups.create_backup()["name"])
    project.unlink()
    for _ in range(2):
        with pytest.raises(backups.BackupError, match="Missing accounts"):
            backups.create_backup()
        assert archive.is_file()


def test_rejects_empty_database_and_nested_backup_folder(data):
    with pytest.raises(ValueError, match="inside accounts"):
        backups.save_settings({"folder": str(accounts.accounts_dir() / "backups")})
    (data / "empty.sqlite3").touch()
    with pytest.raises(backups.BackupError, match="Empty SQLite"):
        backups.create_backup()
