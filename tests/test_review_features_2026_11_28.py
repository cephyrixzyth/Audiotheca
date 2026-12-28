"""Features from the 2026-11-28 review: reflink dedupe, schedules, notifications, Plugin Ledger,
license vault, DAW projects, recovery, naming templates, import pipeline, release monitor,
space map, UCS write-back and extensions."""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import os
import struct
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

import pytest

from audiotheca import (
    daw_projects,
    extensions,
    import_pipeline,
    ledger_recovery,
    license_vault,
    naming_template,
    notify,
    plugin_ledger,
    reflink,
    release_monitor,
    run_items,
    scheduler,
    space_map,
    transaction_ledger,
    ucs_writeback,
)

STAMP = "20261128_0300"
PREV = "20261127_0300"
AUDIT_FIELDS = ["Section", "Item Name", "Current Path", "Vendor", "ID Method", "ID Confidence", "Fingerprint",
                "Version Key", "Size MB", "Status", "Investigation Bucket", "Planned Destination", "Flags"]


@pytest.fixture
def stores(tmp_path, monkeypatch):
    """Point every feature store at a temp folder."""
    reports = tmp_path / "reports"
    reports.mkdir()
    monkeypatch.setattr(run_items, "reports_dir", lambda: reports)
    monkeypatch.setattr(notify, "CONFIG_PATH", reports / "notifications.json")
    monkeypatch.setattr(scheduler, "STORE_PATH", reports / "scan_schedules.json")
    monkeypatch.setattr(plugin_ledger, "STORE_PATH", reports / "plugin_ledger.json")
    monkeypatch.setattr(license_vault, "VAULT_PATH", reports / "license_vault.json")
    monkeypatch.setattr(daw_projects, "INDEX_PATH", reports / "daw_project_index.json")
    monkeypatch.setattr(naming_template, "CONFIG_PATH", reports / "naming_template.json")
    naming_template._cache["mtime"] = None
    monkeypatch.setattr(import_pipeline, "CONFIG_PATH", reports / "import_pipeline.json")
    monkeypatch.setattr(release_monitor, "STORE_PATH", reports / "release_monitor.json")
    monkeypatch.setattr(ucs_writeback, "BACKUP_ROOT", reports / "ucs_backups")
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", reports / "transaction_ledger.jsonl")
    monkeypatch.delenv("AUDIOTHECA_AIR_GAP", raising=False)
    return reports


def write_audit(reports: Path, stamp: str, rows: list[dict]) -> None:
    with (reports / f"Scan_Audit_{stamp}.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=AUDIT_FIELDS)
        writer.writeheader()
        for row in rows:
            writer.writerow({k: row.get(k, "") for k in AUDIT_FIELDS})


def write_dupes(reports: Path, stamp: str, groups: list[list[tuple[str, float]]]) -> None:
    with (reports / f"Duplicate_Review_{stamp}.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=["Dedup Key", "Full Path", "Size MB", "Item Name"])
        writer.writeheader()
        for index, members in enumerate(groups):
            for path, size in members:
                writer.writerow({"Dedup Key": f"k{index}", "Full Path": path, "Size MB": size,
                                 "Item Name": Path(path).name})


# ── Reflink ─────────────────────────────────────────────────────────────────


def _fake_clone(src: Path, dst: Path) -> None:
    if os.path.lexists(dst):
        raise FileExistsError(dst)
    Path(dst).write_bytes(Path(src).read_bytes())


def test_reflink_apply_replaces_duplicate_with_independent_clone(tmp_path, monkeypatch):
    monkeypatch.setattr(reflink, "clone_file", _fake_clone)
    keeper = tmp_path / "keep.wav"
    dup = tmp_path / "dup.wav"
    keeper.write_bytes(b"same-bytes" * 100)
    dup.write_bytes(b"same-bytes" * 100)
    os.utime(dup, (1_600_000_000, 1_600_000_000))
    digest = hashlib.sha256(keeper.read_bytes()).hexdigest()
    reflink.apply(keeper, dup, digest)
    assert dup.read_bytes() == keeper.read_bytes()
    assert not os.path.samefile(keeper, dup)
    assert int(dup.stat().st_mtime) == 1_600_000_000
    # Writing one copy never changes the other (unlike a hardlink).
    dup.write_bytes(b"edited")
    assert keeper.read_bytes() == b"same-bytes" * 100
    assert not list(tmp_path.glob(".*reflink*"))


def test_reflink_apply_refuses_changed_files_and_hardlinks(tmp_path, monkeypatch):
    monkeypatch.setattr(reflink, "clone_file", _fake_clone)
    keeper = tmp_path / "keep.bin"
    dup = tmp_path / "dup.bin"
    keeper.write_bytes(b"a" * 64)
    dup.write_bytes(b"b" * 64)
    digest = hashlib.sha256(b"a" * 64).hexdigest()
    with pytest.raises(ValueError, match="Duplicate changed"):
        reflink.apply(keeper, dup, digest)
    assert dup.read_bytes() == b"b" * 64
    linked = tmp_path / "linked.bin"
    os.link(keeper, linked)
    with pytest.raises(ValueError, match="same file"):
        reflink.apply(keeper, linked, digest)


def _reflink_pair(folder: Path, payload: bytes = b"same-bytes" * 100) -> tuple[Path, Path, str]:
    folder.mkdir(parents=True, exist_ok=True)
    keeper, dup = folder / "keep.wav", folder / "dup.wav"
    keeper.write_bytes(payload)
    dup.write_bytes(payload)
    return keeper, dup, hashlib.sha256(payload).hexdigest()


def _reflink_renames(monkeypatch, before=None, after=None):
    """Wrap reflink's exclusive renames. Call 1 claims the duplicate, call 2 publishes the clone."""
    real = reflink._rename_exclusive
    calls = {"n": 0}

    def rename(src, dst):
        calls["n"] += 1
        if before:
            before(calls["n"], src, dst)
        real(src, dst)
        if after:
            after(calls["n"], src, dst)

    monkeypatch.setattr(reflink, "_rename_exclusive", rename)


def test_reflink_preserves_edit_during_clone(stores, tmp_path, monkeypatch):
    monkeypatch.setattr(reflink, "clone_file", _fake_clone)
    monkeypatch.setattr(reflink, "_can_retire", lambda _path: True)

    # Unchanged pair: cloned, no private files left, ledger closed.
    keeper, dup, digest = _reflink_pair(tmp_path / "ok")
    reflink.apply(keeper, dup, digest)
    assert dup.read_bytes() == keeper.read_bytes() and not os.path.samefile(keeper, dup)
    assert not list((tmp_path / "ok").glob(".*"))
    assert ledger_recovery.scan()["count"] == 0

    # A save after the clone was verified, in place or by atomic replace, survives.
    for mode in ("in-place", "replace"):
        keeper, dup, digest = _reflink_pair(tmp_path / mode)

        def late_save(n, _src, _dst, dup=dup, mode=mode):
            if n == 1:
                if mode == "in-place":
                    with dup.open("r+b") as handle:
                        handle.write(b"EDITED")
                else:
                    fresh = dup.with_name("saved.tmp")
                    fresh.write_bytes(b"EDITED" + b"same-bytes" * 99)
                    os.replace(fresh, dup)

        with monkeypatch.context() as m:
            _reflink_renames(m, before=late_save)
            with pytest.raises(ValueError, match="changed"):
                reflink.apply(keeper, dup, digest)
        assert dup.read_bytes().startswith(b"EDITED")
        assert not list((tmp_path / mode).glob(".*"))
        assert ledger_recovery.scan()["count"] == 0

    # Something saved at the duplicate's path while it was claimed: keep both versions.
    keeper, dup, digest = _reflink_pair(tmp_path / "collision")

    def collide(n, _src, _dst, dup=dup):
        if n == 1:
            dup.write_bytes(b"new file saved here")

    with monkeypatch.context() as m:
        _reflink_renames(m, after=collide)
        with pytest.raises(OSError):
            reflink.apply(keeper, dup, digest)
    assert dup.read_bytes() == b"new file saved here"
    held = [p for p in (tmp_path / "collision").glob(".dup.wav.reflink-original-*")]
    assert [p.read_bytes() for p in held] == [b"same-bytes" * 100]
    item = ledger_recovery.scan()["items"][0]
    assert item["state"] == "held_conflict"
    dup.rename(tmp_path / "collision" / "new.wav")
    assert ledger_recovery.resolve(item["id"], "restore")["ok"]
    assert dup.read_bytes() == b"same-bytes" * 100 and ledger_recovery.scan()["count"] == 0

    # Publication fails: the original goes back.
    keeper, dup, digest = _reflink_pair(tmp_path / "publish-fails")

    def fail_publish(n, _src, _dst):
        if n == 2:
            raise OSError("publish failed")

    with monkeypatch.context() as m:
        _reflink_renames(m, before=fail_publish)
        with pytest.raises(OSError, match="publish failed"):
            reflink.apply(keeper, dup, digest)
    assert dup.read_bytes() == b"same-bytes" * 100
    assert not list((tmp_path / "publish-fails").glob(".*"))
    assert ledger_recovery.scan()["count"] == 0


def test_reflink_interruptions_remain_recoverable(stores, tmp_path, monkeypatch):
    monkeypatch.setattr(reflink, "clone_file", _fake_clone)
    monkeypatch.setattr(reflink, "_can_retire", lambda _path: True)

    class Crash(BaseException):
        pass

    for point in (1, 2):  # after claiming the original, after publishing the clone
        folder = tmp_path / f"crash-{point}"
        keeper, dup, digest = _reflink_pair(folder)

        def crash(n, _src, _dst, point=point):
            if n == point:
                raise Crash()

        with monkeypatch.context() as m:
            _reflink_renames(m, after=crash)
            m.setattr(reflink, "_discard", lambda _path: None)  # a crash cleans nothing up
            with pytest.raises(Crash):
                reflink.apply(keeper, dup, digest)
        item = ledger_recovery.scan()["items"][0]
        if point == 1:
            assert not dup.exists()
            assert item["state"] == "held_original" and "restore" in item["actions"]
            assert ledger_recovery.resolve(item["id"], "restore")["ok"]
        else:
            assert item["state"] == "clone_published" and "finish" in item["actions"]
            assert ledger_recovery.resolve(item["id"], "finish")["ok"]
        assert dup.read_bytes() == b"same-bytes" * 100
        assert ledger_recovery.scan()["count"] == 0
        assert not list(folder.glob(".dup.wav.reflink-original-*"))


def test_reflink_probe_reports_unsupported_filesystem(tmp_path, monkeypatch):
    def unsupported(_src, _dst):
        raise reflink.ReflinkUnsupported(95, "Operation not supported")

    monkeypatch.setattr(reflink, "clone_file", unsupported)
    result = reflink.probe(tmp_path)
    assert result["supported"] is False
    assert "not supported" in result["reason"]
    assert list(tmp_path.iterdir()) == []


def test_space_recovery_requires_opt_in_for_hardlinks(tmp_path, monkeypatch, capsys):
    import space_recovery

    monkeypatch.setattr("sys.argv", ["space_recovery.py", "--root", str(tmp_path), "--method", "hardlink"])
    assert space_recovery.main() == 2
    assert "--allow-hardlinks" in capsys.readouterr().out


def test_clone_scripts_quote_paths(tmp_path):
    import space_recovery

    row = {"keeper_path": "/lib/it's/keep.wav", "duplicate_path": "/lib/b/dup.wav", "sha256": "ab" * 32}
    ps1, sh = tmp_path / "c.ps1", tmp_path / "c.sh"
    space_recovery.write_clone_scripts(ps1, sh, [row], execute=True, stamp="x")
    assert "'/lib/it''s/keep.wav'" in ps1.read_text()
    assert "'/lib/it'\\''s/keep.wav'" in sh.read_text()
    assert "audiotheca.reflink" in sh.read_text()


# ── Scheduler ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("expr", "expected"),
    [
        ("@nightly", datetime(2026, 11, 29, 2, 0)),
        ("*/15 * * * *", datetime(2026, 11, 28, 3, 15)),
        ("0 3 * * 0", datetime(2026, 11, 29, 3, 0)),   # 2026-11-28 is a Saturday
        ("0 0 * * 7", datetime(2026, 11, 29, 0, 0)),   # 7 is Sunday too
        ("30 1 1,15 * *", datetime(2026, 12, 1, 1, 30)),
        ("0 9 * * 1-5", datetime(2026, 11, 30, 9, 0)),
    ],
)
def test_next_run(expr, expected):
    assert scheduler.next_run(expr, datetime(2026, 11, 28, 3, 0)) == expected


@pytest.mark.parametrize("bad", ["", "* * *", "61 * * * *", "* 24 * * *", "*/0 * * * *", "a b c d e"])
def test_invalid_cron(bad):
    with pytest.raises(ValueError):
        scheduler.parse_cron(bad)


def test_schedule_store_forces_dry_run_safe_options(stores):
    schedule = scheduler.create_schedule({"name": "Nightly", "cron": "@nightly", "skip_phases": ["ai_lookup", "bogus"]})
    assert schedule["next_run"]
    assert set(schedule["skip_phases"]) == {"ai_lookup", "restructure_live"}
    assert scheduler.scan_options_for(schedule)["skip_phases"] == ["ai_lookup", "restructure_live"]
    due = scheduler.due_schedules(datetime(2026, 11, 28, 1, 59), datetime(2026, 11, 28, 2, 0))
    assert [s["id"] for s in due] == [schedule["id"]]
    assert scheduler.due_schedules(datetime(2026, 11, 28, 2, 0), datetime(2026, 11, 28, 2, 30)) == []
    scheduler.update_schedule(schedule["id"], {"enabled": False})
    assert scheduler.due_schedules(datetime(2026, 11, 28, 1, 59), datetime(2026, 11, 28, 2, 0)) == []
    assert scheduler.delete_schedule(schedule["id"])


def test_schedule_api_roundtrip(client, stores):
    res = client.post("/api/schedules", json={"name": "Weekly", "cron": "@weekly"})
    assert res.status_code == 200, res.text
    sid = res.json()["id"]
    assert client.post("/api/schedules", json={"cron": "nope"}).status_code == 400
    listing = client.get("/api/schedules").json()
    assert [s["id"] for s in listing["schedules"]] == [sid]
    preview = client.post("/api/schedules/preview", json={"cron": "0 * * * *"}).json()
    assert len(preview["next_runs"]) == 5
    assert client.delete(f"/api/schedules/{sid}").json() == {"ok": True}


def test_scheduled_run_skips_when_busy(stores, monkeypatch):
    import asyncio

    from api import schedule_runner
    from api.job_runner import job_manager

    async def busy(**_kwargs):
        raise RuntimeError("A scan is already running")

    monkeypatch.setattr(job_manager, "start", busy)
    schedule = scheduler.create_schedule({"name": "N", "cron": "@nightly"})
    result = asyncio.run(schedule_runner.run_schedule(schedule))
    assert result["outcome"] == "skipped"
    assert scheduler.list_schedules()[0]["last_run"]["outcome"] == "skipped"


# ── Notifications ───────────────────────────────────────────────────────────


@pytest.mark.parametrize("notify_setting", [None, True, False])
def test_scheduled_run_respects_notification_setting(stores, monkeypatch, notify_setting):
    import asyncio

    from api import schedule_runner
    from api.job_runner import JobState, job_manager

    delivered = []
    jobs = []
    monkeypatch.setattr(notify, "notify_run_finished", lambda **kwargs: delivered.append(kwargs))

    async def start(**kwargs):
        job = JobState(job_id="test", status="done", started_at=0, **kwargs)
        jobs.append(job)
        return job

    monkeypatch.setattr(job_manager, "start", start)
    schedule = scheduler.create_schedule({"cron": "@nightly"})
    if notify_setting is None:
        schedule.pop("notify")
    else:
        schedule["notify"] = notify_setting
    assert asyncio.run(schedule_runner.run_schedule(schedule))["outcome"] == "started"

    job_manager._notify_finished(jobs[0])
    assert bool(delivered) is (notify_setting is not False)
    if delivered:
        assert delivered[0]["scheduled"] is True


def test_notify_url_validation_and_masking():
    assert notify.validate_url("ntfys://ntfy.sh/topic")
    with pytest.raises(ValueError):
        notify.validate_url("ftp://example.com/x")
    with pytest.raises(ValueError):
        notify.validate_url("http://example.com/hook")
    assert notify.mask_url("discord://123/secret-token") == "discord://…" or "secret" not in notify.mask_url(
        "discord://123/secret-token")
    assert "secret" not in notify.mask_url("gotifys://push.example.com/secret")


def test_notify_send_targets_and_digest(stores, monkeypatch):
    calls = []
    monkeypatch.setattr(notify, "_post", lambda url, body, headers: calls.append((url, body, headers)) or 200)
    write_audit(stores, PREV, [{"Item Name": "A", "Vendor": "Acme", "Status": "ROUTED", "Size MB": "10"}])
    write_audit(stores, STAMP, [
        {"Item Name": "A", "Vendor": "Acme", "Status": "ROUTED", "Size MB": "10"},
        {"Item Name": "B", "Vendor": "", "Status": "NEEDS REVIEW", "Size MB": "5"},
    ])
    write_dupes(stores, STAMP, [[("/x/a", 2048.0), ("/y/a", 2048.0)]])
    notify.add_target("phone", "ntfys://ntfy.example.com/audiotheca")
    notify.add_target("discord", "discord://111/tok")
    result = notify.notify_run_finished(stamp=STAMP, status="done", scheduled=True, schedule_name="Nightly")
    assert result["sent"] == 2 and result["failed"] == 0
    urls = [c[0] for c in calls]
    assert urls[0] == "https://ntfy.example.com/audiotheca"
    assert urls[1] == "https://discord.com/api/webhooks/111/tok"
    body = calls[0][1].decode()
    assert "1 new duplicate group" in body and "1 new unknown vendor" in body and "2.0 GB recoverable" in body
    # Manual scans do not notify in the default "scheduled" mode.
    assert notify.notify_run_finished(stamp=STAMP, status="done", scheduled=False) is None
    # Air gap blocks sending.
    monkeypatch.setenv("AUDIOTHECA_AIR_GAP", "1")
    assert notify.send("t", "b")["skipped"] == "air_gap"


def test_notify_failure_is_reported_not_raised(stores, monkeypatch):
    def boom(*_args):
        raise OSError("connection refused")

    monkeypatch.setattr(notify, "_post", boom)
    notify.add_target("hook", "jsons://hooks.example.com/x")
    result = notify.send("t", "b")
    assert result["failed"] == 1 and "refused" in result["results"][0]["error"]


def test_notification_api_hides_urls(client, stores):
    res = client.post("/api/notifications/targets", json={"name": "n", "url": "gotifys://g.example.com/SECRET"})
    assert res.status_code == 200
    payload = client.get("/api/notifications").json()
    assert "SECRET" not in json.dumps(payload)
    assert payload["targets"][0]["url_masked"].startswith("gotifys://g.example.com")


# ── Plugin Ledger ───────────────────────────────────────────────────────────


def make_vst3(folder: Path, name: str, vendor: str, version: str) -> Path:
    bundle = folder / f"{name}.vst3"
    (bundle / "Contents" / "Resources").mkdir(parents=True)
    (bundle / "Contents" / "x86_64-win").mkdir()
    (bundle / "Contents" / "Resources" / "moduleinfo.json").write_text(json.dumps({
        "Name": name, "Version": version, "Factory Info": {"Vendor": vendor},
        "Classes": [{"Name": name, "Vendor": vendor, "Version": version}],
    }))
    return bundle


def make_au(folder: Path, name: str, vendor: str, version: str) -> Path:
    import plistlib

    bundle = folder / f"{name}.component"
    (bundle / "Contents").mkdir(parents=True)
    with (bundle / "Contents" / "Info.plist").open("wb") as handle:
        plistlib.dump({"CFBundleShortVersionString": version, "CFBundleIdentifier": f"com.{vendor.lower()}.{name}",
                       "AudioComponents": [{"name": f"{vendor}: {name}"}]}, handle)
    return bundle


def test_inspect_vst3_and_au(tmp_path):
    vst3 = plugin_ledger.inspect_plugin(make_vst3(tmp_path, "Pro-Q 3", "FabFilter", "3.21.0"), "VST3")
    assert (vst3["vendor"], vst3["product"], vst3["version"]) == ("FabFilter", "Pro-Q 3", "3.21")
    assert vst3["architectures"] == ["x64"]
    au = plugin_ledger.inspect_plugin(make_au(tmp_path, "Serum", "Xfer", "1.3.6"), "AU")
    assert (au["vendor"], au["product"], au["version"]) == ("Xfer", "Serum", "1.3.6")


def test_ledger_flags_gaps(stores, tmp_path):
    plugins = tmp_path / "plugins"
    plugins.mkdir()
    make_vst3(plugins, "Pro-Q 3", "FabFilter", "3.2")
    make_vst3(plugins, "Pro-L 2", "FabFilter", "2.1")
    make_vst3(plugins, "Valhalla Room", "Valhalla DSP", "2.0")
    plugin_ledger.scan_installed(dirs=[("VST3", plugins)])
    write_audit(stores, STAMP, [
        {"Item Name": "FabFilter Pro-Q 3 v3.1 x64.exe", "Current Path": "/lib/a/FabFilter/proq3_31.exe",
         "Vendor": "FabFilter", "Status": "ROUTED", "Size MB": "40"},
        {"Item Name": "FabFilter Pro-L 2 v2.1.exe", "Current Path": "/lib/a/FabFilter/prol2.exe",
         "Vendor": "FabFilter", "Status": "ROUTED", "Size MB": "30"},
        {"Item Name": "FabFilter Pro-C 2 v2.0 Setup.exe", "Current Path": "/lib/a/FabFilter/proc2.exe",
         "Vendor": "FabFilter", "Status": "ROUTED", "Size MB": "30"},
    ])
    ledger = plugin_ledger.build_ledger(STAMP)
    by_product = {row["product"]: row for row in ledger["plugins"]}
    assert by_product["Pro-Q 3"]["status"] == "installer_older"
    assert "Installed v3.2, newest installer you hold is v3.1" == by_product["Pro-Q 3"]["note"]
    assert by_product["Pro-L 2"]["status"] == "covered"
    assert by_product["Valhalla Room"]["status"] == "no_installer"
    assert [o["installers"][0]["path"] for o in ledger["never_installed"]] == ["/lib/a/FabFilter/proc2.exe"]
    checklist = plugin_ledger.reinstall_checklist(STAMP)
    assert "## FabFilter" in checklist and "**no installer backed up**" in checklist
    assert "Pro-Q 3" in plugin_ledger.reinstall_checklist(STAMP, fmt="csv")


def test_inventory_export_import_roundtrip(stores, tmp_path):
    plugins = tmp_path / "p"
    plugins.mkdir()
    make_vst3(plugins, "Diva", "u-he", "1.4.7")
    plugin_ledger.scan_installed(dirs=[("VST3", plugins)])
    exported = plugin_ledger.export_inventory()
    plugin_ledger._save({"inventory": [], "extra_dirs": [], "scanned_at": None, "host": "", "ignored": []})
    assert plugin_ledger.import_inventory(exported)["count"] == 1
    with pytest.raises(ValueError):
        plugin_ledger.import_inventory({"kind": "other"})


# ── License vault ───────────────────────────────────────────────────────────


@pytest.mark.skipif(not license_vault.crypto_available(), reason="cryptography not installed")
def test_license_vault_encrypts_and_reveals(stores):
    license_vault.upsert_license("fabfilter:proq3", {"license_type": "serial", "secret": "ABCD-1234-SECRET",
                                                      "account": "me@example.com"})
    raw = license_vault.VAULT_PATH.read_text()
    assert "ABCD-1234-SECRET" not in raw
    listed = license_vault.list_licenses()
    assert listed[0]["has_secret"] is True and "secret" not in listed[0]
    assert license_vault.reveal("fabfilter:proq3") == "ABCD-1234-SECRET"
    if os.name != "nt":
        assert (license_vault._key_path().stat().st_mode & 0o777) == 0o600
    license_vault.upsert_license("fabfilter:proq3", {"secret": ""})
    assert license_vault.reveal("fabfilter:proq3") is None


@pytest.mark.skipif(not license_vault.crypto_available(), reason="cryptography not installed")
def test_license_api_never_lists_secret(client, stores):
    assert client.put("/api/licenses/xfer:serum", json={"license_type": "serial", "secret": "S3CR3T"}).status_code == 200
    assert "S3CR3T" not in client.get("/api/licenses").text
    assert client.post("/api/licenses/xfer:serum/reveal").json()["secret"] == "S3CR3T"
    assert client.put("/api/licenses/xfer:serum", json={"license_type": "bogus"}).status_code == 400


# ── DAW projects ────────────────────────────────────────────────────────────


ALS = """<?xml version="1.0" encoding="UTF-8"?>
<Ableton><LiveSet><Tracks><AudioTrack><DeviceChain>
<PluginDevice><PluginDesc><Vst3PluginInfo><Name Value="Pro-Q 3"/></Vst3PluginInfo></PluginDesc></PluginDevice>
<PluginDevice><PluginDesc><VstPluginInfo><PlugName Value="Serum"/></VstPluginInfo></PluginDesc></PluginDevice>
<PluginDevice><PluginDesc><AuPluginInfo><Name Value="Diva"/><Manufacturer Value="u-he"/></AuPluginInfo></PluginDesc></PluginDevice>
<SampleRef><FileRef><Path Value="/lib/samples/Kicks/kick01.wav"/></FileRef></SampleRef>
</DeviceChain></AudioTrack></Tracks></LiveSet></Ableton>"""

RPP = """<REAPER_PROJECT 0.1 "7.0"
  <TRACK
    <FXCHAIN
      <VST "VST3: Pro-Q 3 (FabFilter)" "FabFilter Pro-Q 3.vst3" 0 ""
      >
      <CLAP "CLAP: Surge XT (Surge Synth Team)" org.surge-synth-team.surge-xt
      >
    >
    <ITEM
      <SOURCE WAVE
        FILE "/lib/samples/Snares/snare02.wav"
      >
    >
  >
>"""


def test_daw_project_index_and_usage(stores, tmp_path):
    projects = tmp_path / "projects"
    (projects / "Song A Project").mkdir(parents=True)
    (projects / "Song A Project" / "Song A.als").write_bytes(gzip.compress(ALS.encode()))
    (projects / "song b").mkdir()
    (projects / "song b" / "Song B.rpp").write_text(RPP)
    (projects / "Song A Project" / "Backup").mkdir()
    (projects / "Song A Project" / "Backup" / "old.als").write_bytes(gzip.compress(ALS.encode()))
    summary = daw_projects.index_projects([str(projects)])
    assert summary["project_count"] == 2
    assert {p["name"] for p in summary["top_plugins"]} >= {"Pro-Q 3", "Serum", "Diva", "Surge XT"}
    assert len(daw_projects.projects_using_plugin("Pro-Q 3")) == 2
    assert daw_projects.plugin_usage_counts()["proq3"] == 2
    assert [p["name"] for p in daw_projects.projects_using_path("/lib/samples/Kicks")] == ["Song A"]
    rpp = daw_projects.parse_reaper(projects / "song b" / "Song B.rpp")
    assert {"format": "VST3", "name": "Pro-Q 3", "vendor": "FabFilter"} in rpp["plugins"]
    assert {"format": "CLAP", "name": "Surge XT", "vendor": "Surge Synth Team"} in rpp["plugins"]


# ── Recovery ────────────────────────────────────────────────────────────────


def _pending(src: Path, dst: Path) -> str:
    from audiotheca.cross_volume import object_id
    from audiotheca.file_integrity import content_identity

    return transaction_ledger.log_move(batch_id="b1", src=src, dst=dst,
                                       meta={"identity": content_identity(src), "object_id": object_id(src)})


def test_recovery_dismisses_move_that_never_started(stores, tmp_path):
    src = tmp_path / "lib" / "a.wav"
    src.parent.mkdir()
    src.write_bytes(b"x")
    entry = _pending(src, tmp_path / "lib" / "dest" / "a.wav")
    items = ledger_recovery.scan()["items"]
    assert items[0]["state"] == "not_moved" and "dismiss" in items[0]["actions"]
    ledger_recovery.resolve(entry, "dismiss")
    assert ledger_recovery.scan()["count"] == 0
    assert src.read_bytes() == b"x"


def test_recovery_finishes_or_restores_completed_move(stores, tmp_path):
    src = tmp_path / "lib" / "b.wav"
    dst = tmp_path / "lib" / "dest" / "b.wav"
    src.parent.mkdir()
    src.write_bytes(b"payload")
    entry = _pending(src, dst)
    dst.parent.mkdir()
    os.rename(src, dst)  # crash after the rename, before commit
    item = ledger_recovery.scan()["items"][0]
    assert item["state"] == "moved"
    with pytest.raises(ValueError):
        ledger_recovery.resolve(entry, "dismiss")
    result = ledger_recovery.resolve(entry, "restore")
    assert result["ok"], result
    assert src.read_bytes() == b"payload" and not dst.exists()
    assert ledger_recovery.scan()["count"] == 0


def test_recovery_cannot_close_a_move_committed_by_another_request(stores, tmp_path, monkeypatch):
    src, dst = tmp_path / "before.wav", tmp_path / "after.wav"
    src.write_bytes(b"mix")
    entry = _pending(src, dst)
    src.rename(dst)
    real_lock = ledger_recovery.locked

    @contextmanager
    def finish_before_lock(path):
        monkeypatch.setattr(ledger_recovery, "locked", real_lock)
        assert ledger_recovery.resolve(entry, "finish")["ok"]
        with real_lock(path):
            yield

    monkeypatch.setattr(ledger_recovery, "locked", finish_before_lock)
    with pytest.raises(KeyError):
        ledger_recovery.resolve(entry, "resolved")
    assert transaction_ledger.rollback_batch("b1")["rolled_back"] == 1
    assert src.read_bytes() == b"mix"


def test_recovery_keeps_held_original_when_move_fails(stores, tmp_path, monkeypatch):
    import errno

    from audiotheca import cross_volume

    src, dst = tmp_path / "before.wav", tmp_path / "subfolder" / "after.wav"
    src.write_bytes(b"original")
    rename = cross_volume.rename_exclusive

    def cross_device(*_):
        raise OSError(errno.EXDEV, "cross device")

    def fail_after_claim(source, target):
        if Path(source).name == "payload":
            src.write_bytes(b"other app")
            raise OSError(errno.EIO, "publication failed")
        return rename(source, target)

    monkeypatch.setattr(transaction_ledger, "_rename_exclusive", cross_device)
    monkeypatch.setattr(cross_volume, "rename_exclusive", fail_after_claim)
    ok, error = transaction_ledger.guarded_move(src, dst, batch_id="b1")
    assert not ok and "publication failed" in error
    assert src.read_bytes() == b"other app" and not dst.exists()

    [item] = ledger_recovery.scan()["items"]
    assert item["state"] == "held_conflict"
    src.rename(src.parent / "other.wav")
    assert ledger_recovery.resolve(item["id"], "restore")["ok"]
    assert src.read_bytes() == b"original"
    assert (src.parent / "other.wav").read_bytes() == b"other app"
    assert ledger_recovery.scan()["count"] == 0


class _Crash(BaseException):
    """Stands in for power loss: no except clause in the move code catches it."""


def _crash_cross_volume_move(monkeypatch, src: Path, dst: Path, *, after: str) -> str:
    """Run a cross-volume guarded move that dies after claiming the original or after publishing."""
    import errno as _errno

    from audiotheca import cross_volume

    def no_same_volume(_src, _dst):
        raise OSError(_errno.EXDEV, "cross-device")

    real_rename = cross_volume.rename_exclusive
    calls = {"n": 0}

    def rename(source, target):
        calls["n"] += 1
        if after == "claim" and calls["n"] == 2:  # 1: src -> held, 2: temp -> dst
            raise _Crash()
        real_rename(source, target)
        if after == "publish" and calls["n"] == 2:
            raise _Crash()

    with monkeypatch.context() as m:
        m.setattr(transaction_ledger, "_rename_exclusive", no_same_volume)
        m.setattr(cross_volume, "rename_exclusive", rename)
        m.setattr(cross_volume, "_remove_empty", lambda _path: None)  # a crash cleans nothing up
        with pytest.raises(_Crash):
            transaction_ledger.guarded_move(src, dst, batch_id="b1")
    return next(r["id"] for r in transaction_ledger._load_entries() if r.get("status") == "pending")


def test_recovery_restores_held_source_before_closing(stores, tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    lib.mkdir()

    # Untouched source: the move never claimed it, so it can simply be dismissed.
    untouched = lib / "untouched.wav"
    untouched.write_bytes(b"untouched")
    _pending(untouched, lib / "dest" / "untouched.wav")
    assert ledger_recovery.scan()["items"][0]["state"] == "not_moved"
    ledger_recovery.resolve(ledger_recovery.scan()["items"][0]["id"], "dismiss")

    # Held original: neither public endpoint exists. Dismissing would strand the only copy.
    src, dst = lib / "held.wav", tmp_path / "other" / "held.wav"
    src.write_bytes(b"held original")
    entry = _crash_cross_volume_move(monkeypatch, src, dst, after="claim")
    assert not src.exists() and not dst.exists()
    item = next(i for i in ledger_recovery.scan()["items"] if i["id"] == entry)
    assert item["state"] == "held_original"
    assert "restore" in item["actions"] and "dismiss" not in item["actions"]
    with pytest.raises(ValueError):
        ledger_recovery.resolve(entry, "dismiss")
    result = ledger_recovery.resolve(entry, "restore")
    assert result["ok"], result
    assert src.read_bytes() == b"held original" and not dst.exists()
    assert ledger_recovery.scan()["count"] == 0
    # A second attempt finds nothing to do and leaves the recovered file alone.
    with pytest.raises(KeyError):
        ledger_recovery.resolve(entry, "restore")
    assert src.read_bytes() == b"held original"
    assert not list(lib.glob(".audiotheca-move-*/original"))

    # Published destination: the move finished copying, so it can be finished.
    src2, dst2 = lib / "published.wav", tmp_path / "other" / "published.wav"
    src2.write_bytes(b"published")
    entry2 = _crash_cross_volume_move(monkeypatch, src2, dst2, after="publish")
    item2 = next(i for i in ledger_recovery.scan()["items"] if i["id"] == entry2)
    assert item2["state"] == "moved"
    assert ledger_recovery.resolve(entry2, "finish")["ok"]
    assert dst2.read_bytes() == b"published"

    # Conflicting replacement at the source: keep both versions and leave the recovery actionable.
    src3, dst3 = lib / "conflict.wav", tmp_path / "other" / "conflict.wav"
    src3.write_bytes(b"original take")
    entry3 = _crash_cross_volume_move(monkeypatch, src3, dst3, after="claim")
    src3.write_bytes(b"new file someone saved here")
    item3 = next(i for i in ledger_recovery.scan()["items"] if i["id"] == entry3)
    assert item3["state"] == "held_conflict" and "restore" in item3["actions"]
    with pytest.raises(ValueError, match="occupied"):
        ledger_recovery.resolve(entry3, "restore")
    held = [p.read_bytes() for p in lib.glob(".audiotheca-move-*/original")]
    assert b"original take" in held  # the published move's interrupted cleanup may also retain one
    assert src3.read_bytes() == b"new file someone saved here"
    assert any(i["id"] == entry3 for i in ledger_recovery.scan()["items"])
    # Once the person moves the new file aside, restore succeeds.
    src3.rename(lib / "conflict-new.wav")
    assert ledger_recovery.resolve(entry3, "restore")["ok"]
    assert src3.read_bytes() == b"original take"
    assert ledger_recovery.scan()["count"] == 0


def test_rollback_restores_held_original_from_interrupted_move(stores, tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    lib.mkdir()
    src, dst = lib / "r.wav", tmp_path / "other" / "r.wav"
    src.write_bytes(b"rollback me")
    _crash_cross_volume_move(monkeypatch, src, dst, after="claim")
    preview = transaction_ledger.rollback_batch("b1", dry_run=True)
    assert preview["ok"] and not src.exists()
    result = transaction_ledger.rollback_batch("b1")
    assert result["ok"], result
    assert src.read_bytes() == b"rollback me"
    assert ledger_recovery.scan()["count"] == 0


def test_recovery_api_requires_confirmation(client, stores, tmp_path):
    src = tmp_path / "c.wav"
    src.write_bytes(b"c")
    dst = tmp_path / "d" / "c.wav"
    entry = _pending(src, dst)
    dst.parent.mkdir()
    os.rename(src, dst)
    assert client.get("/api/recovery").json()["count"] == 1
    assert client.post(f"/api/recovery/{entry}", json={"action": "finish"}).status_code == 400
    res = client.post(f"/api/recovery/{entry}", json={"action": "finish", "confirm_live": True})
    assert res.status_code == 200 and res.json()["ok"]
    assert client.get("/api/recovery").json()["count"] == 0
    assert dst.exists()


# ── Naming templates ────────────────────────────────────────────────────────


def test_naming_template_render_and_validation():
    fields = naming_template.fields_for(name="Serum v1.3.6 x64 VST3.zip", vendor="Xfer Records", bin_name="a")
    assert fields["version"] == "1.3.6" and fields["format"] == "VST3" and fields["product"] == "Serum"
    assert naming_template.render("{bin}/{vendor}/{product}[ v{version}]", fields) == "a/Xfer Records/Serum v1.3.6"
    no_version = naming_template.fields_for(name="Serum", vendor="Xfer", bin_name="a")
    assert naming_template.render("{bin}/{vendor}/{product}[ v{version}]", no_version) == "a/Xfer/Serum"
    assert naming_template.render("{bin}/{vendor}/{name}", {"bin": "a", "vendor": "Acme", "name": "Acme"}) == "a/Acme"
    assert naming_template.render("{vendor}/{name}", {"vendor": 'Bad:Name?', "name": "x"}) == "BadName/x"
    for bad in ["/abs/{name}", "{bin}/../{name}", "{bin}/{vendor}", "{bin}/{nope}/{name}", "{bin}/[{name}"]:
        with pytest.raises(ValueError):
            naming_template.validate(bad)


def test_naming_template_drives_engine_routing(stores, tmp_path):
    from audiotheca.routing import RoutingMixin

    naming_template.save_config(template="{bin}/{vendor}/{product}[ v{version}]", enabled=True)

    class Router(RoutingMixin):
        root_dir = tmp_path
        investigate_dir = tmp_path / "_requiresinvestigation"
        tonex_dir = tmp_path / "_tonex"
        investigation_store = None

        def _needs_investigation(self, item):
            return False

        def _apply_platform_lane(self, item, dest_path, relative_dest):
            return dest_path, relative_dest

    import audiotheca.routing as routing_module

    original = routing_module.apply_hints_to_item
    routing_module.apply_hints_to_item = lambda item, store: item
    try:
        item = {"company": "Xfer Records", "original_name": "Serum_v1.3.6_x64", "source_bin": "a",
                "is_tonex": False, "version_key": ""}
        dest, relative, status, _bucket = Router().compute_destination(item)
    finally:
        routing_module.apply_hints_to_item = original
    assert status == "READY"
    assert relative == "a/Xfer Records/Serum v1.3.6"
    assert dest == tmp_path / "a" / "Xfer Records" / "Serum v1.3.6"


def test_naming_preview_api(client, stores):
    write_audit(stores, STAMP, [
        {"Section": "a", "Item Name": "Pro-Q 3 v3.1", "Vendor": "FabFilter", "Status": "ROUTED"},
        {"Section": "a", "Item Name": "Pro-Q 3 v3.1", "Vendor": "FabFilter", "Status": "ROUTED"},
        {"Section": "b", "Item Name": "Mystery", "Vendor": "", "Status": "NEEDS REVIEW"},
    ])
    res = client.post("/api/naming-template/preview", json={"template": "{bin}/{vendor}/{product}[ v{version}]"})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["routed_items"] == 2 and data["collisions"] == 2
    assert data["rows"][0]["template_destination"] == "a/FabFilter/Pro-Q 3 v3.1"
    assert client.put("/api/naming-template", json={"template": "{bin}/{vendor}", "enabled": True}).status_code == 400


# ── Import pipeline ─────────────────────────────────────────────────────────


def _age(path: Path) -> None:
    old = time.time() - 3600
    os.utime(path, (old, old))


def test_import_pipeline_proposes_and_files(stores, tmp_path, monkeypatch, client):
    lib = tmp_path / "lib"
    incoming = lib / "_incoming"
    incoming.mkdir(parents=True)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    write_audit(stores, STAMP, [
        {"Section": "b", "Item Name": "Kontakt 7.1", "Current Path": str(lib / "b/Native Instruments/Kontakt 7.1"),
         "Vendor": "Native Instruments", "Version Key": "7.1", "Status": "ROUTED"},
    ])
    newer = incoming / "Native Instruments Kontakt 7.10.zip"
    newer.write_bytes(b"zip")
    same = incoming / "Native Instruments Kontakt 7.1.zip"
    same.write_bytes(b"zip")
    partial = incoming / "Serum.zip.part"
    partial.write_bytes(b"...")
    fresh = incoming / "Native Instruments Massive X.zip"
    fresh.write_bytes(b"zip")
    for path in (newer, same, partial):
        _age(path)

    res = client.put("/api/import/settings", json={"incoming": str(incoming), "library_root": str(lib)})
    assert res.status_code == 200, res.text
    listing = client.get("/api/import").json()
    by_name = {i["name"]: i for i in listing["items"]}
    assert set(by_name) == {newer.name, same.name}
    assert set(listing["waiting"]) == {fresh.name, partial.name}
    assert "Unfinished" in listing["waiting_reasons"][partial.name]
    assert by_name[newer.name]["library_status"] == "newer_version"
    assert by_name[newer.name]["vendor"] == "Native Instruments"
    assert by_name[newer.name]["destination"] == "b/Native Instruments/Native Instruments Kontakt 7.10.zip"
    assert by_name[same.name]["library_status"] == "duplicate"
    assert by_name[same.name]["recommended"] == "skip"

    # Live apply needs confirm_live.
    body = {"items": [{"path": str(newer), "action": "apply"}], "dry_run": False}
    assert client.post("/api/import/apply", json=body).status_code == 400
    res = client.post("/api/import/apply", json={**body, "confirm_live": True})
    assert res.status_code == 200, res.text
    result = res.json()["results"][0]
    assert result["ok"], result
    assert (lib / "b" / "Native Instruments" / newer.name).read_bytes() == b"zip"
    assert not newer.exists()
    skip = client.post("/api/import/apply", json={"items": [{"path": str(same), "action": "skip"}],
                                                  "dry_run": False, "confirm_live": True})
    assert skip.json()["results"][0]["ok"]
    assert [i["name"] for i in client.get("/api/import").json()["items"]] == []
    # The move is in the ledger and can be undone.
    batch = res.json()["batch_id"]
    assert transaction_ledger.rollback_batch(batch)["ok"]
    assert newer.exists()


def test_import_refuses_paths_outside_incoming(stores, tmp_path):
    incoming = tmp_path / "in"
    incoming.mkdir()
    import_pipeline.save_settings(incoming=str(incoming))
    other = tmp_path / "elsewhere.zip"
    other.write_bytes(b"x")
    with pytest.raises(ValueError, match="Incoming"):
        import_pipeline.apply(str(other), "as_is", library_root=tmp_path, dry_run=False)


def test_import_settings_reject_incoming_outside_library(client, stores, tmp_path, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path / "lib"))
    res = client.put("/api/import/settings", json={"incoming": "/etc"})
    assert res.status_code in {400, 403}


def _auto_import_setup(stores, tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    incoming = lib / "_incoming"
    incoming.mkdir(parents=True)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    monkeypatch.delenv("AUDIOTHECA_REQUIRE_ADMIN", raising=False)
    monkeypatch.delenv("AUDIOTHECA_ADMIN_TOKEN", raising=False)
    write_audit(stores, STAMP, [
        {"Section": "b", "Item Name": "Kontakt 7.1", "Current Path": str(lib / "b/Native Instruments/Kontakt 7.1"),
         "Vendor": "Native Instruments", "Version Key": "7.1", "Status": "ROUTED"},
    ])
    newer = incoming / "Native Instruments Kontakt 7.10.zip"
    same = incoming / "Native Instruments Kontakt 7.1.zip"
    for path in (newer, same):
        path.write_bytes(b"zip")
        _age(path)
    import_pipeline.save_settings(incoming=str(incoming), library_root=str(lib))
    sent: list[tuple[str, str]] = []
    monkeypatch.setattr(notify, "send", lambda title, body, **_: sent.append((title, body)) or {"sent": 1})
    return lib, newer, same, sent


def test_background_auto_import_files_confident_items(stores, tmp_path, monkeypatch):
    from api.schedule_runner import auto_import_pass

    lib, newer, same, sent = _auto_import_setup(stores, tmp_path, monkeypatch)
    # Off until a threshold is saved: nothing moves and nothing is recorded.
    assert auto_import_pass() == {"skipped": "auto-apply is off"}
    assert newer.exists() and import_pipeline.load_config()["last_auto"] is None

    import_pipeline.save_settings(auto_apply_threshold=0.5)
    result = auto_import_pass()
    assert result["applied"] == 1, result
    assert (lib / "b" / "Native Instruments" / newer.name).is_file()
    assert same.exists()  # duplicates always wait for a person
    last = import_pipeline.public_config()["last_auto"]
    assert last["applied"] == 1 and last["items"] == [newer.name] and last["failed"] == 0
    assert sent and sent[0][0] == "Audiotheca filed 1 new download" and newer.name in sent[0][1]

    # A second pass has nothing new to file and sends nothing.
    assert auto_import_pass()["applied"] == 0
    assert len(sent) == 1


def test_background_auto_import_respects_admin_gate(stores, tmp_path, monkeypatch):
    from api.schedule_runner import auto_import_pass

    _lib, newer, _same, sent = _auto_import_setup(stores, tmp_path, monkeypatch)
    import_pipeline.save_settings(auto_apply_threshold=0.5)
    monkeypatch.setenv("AUDIOTHECA_REQUIRE_ADMIN", "1")
    monkeypatch.setenv("AUDIOTHECA_ADMIN_TOKEN", "secret")
    result = auto_import_pass()
    assert result["applied"] == 0 and "admin token" in result["skipped"]
    assert newer.exists() and not sent
    assert "admin token" in import_pipeline.public_config()["last_auto"]["skipped"]


def test_import_auto_interval_setting(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_IMPORT_AUTO_INTERVAL_S", "0")
    assert import_pipeline.auto_interval_s() == 0
    monkeypatch.setenv("AUDIOTHECA_IMPORT_AUTO_INTERVAL_S", "bogus")
    assert import_pipeline.auto_interval_s() == 300
    monkeypatch.delenv("AUDIOTHECA_IMPORT_AUTO_INTERVAL_S")
    assert import_pipeline.auto_interval_s() == 300


# ── Release monitor ─────────────────────────────────────────────────────────


RSS = b"""<?xml version="1.0"?><rss version="2.0"><channel><title>FabFilter news</title>
<item><title>FabFilter releases Pro-Q 4</title><link>https://example.com/proq4</link></item>
<item><title>Pro-L 2 version 2.2 now available</title><link>https://example.com/prol22</link></item>
<item><title>Pro-L 2 version 2.1 update</title><link>https://example.com/prol21</link></item>
</channel></rss>"""


def test_release_monitor_wanted_list(stores, tmp_path):
    write_audit(stores, STAMP, [
        {"Item Name": "FabFilter Pro-L 2 v2.1", "Vendor": "FabFilter", "Status": "ROUTED"},
    ])
    feed = release_monitor.add_feed("FabFilter", "https://example.com/feed.xml")
    result = release_monitor.check_feeds(fetch=lambda url: RSS)
    assert result == {"checked": 1, "new_entries": 3, "errors": []}
    wanted = release_monitor.wanted_list()
    kinds = {e["title"]: e["kind"] for e in wanted["entries"]}
    assert kinds == {"FabFilter releases Pro-Q 4": "not_owned", "Pro-L 2 version 2.2 now available": "update"}
    update = next(e for e in wanted["entries"] if e["kind"] == "update")
    assert update["owned_version"] == "2.1" and update["version"] == "2.2"
    assert release_monitor.mark(update["id"], "dismissed")
    assert len(release_monitor.wanted_list()["entries"]) == 1
    release_monitor.check_feeds(fetch=lambda url: RSS)  # marks survive a recheck
    assert len(release_monitor.wanted_list()["entries"]) == 1
    assert release_monitor.remove_feed(feed["id"])


def test_release_monitor_rejects_entities_and_http():
    with pytest.raises(ValueError):
        release_monitor.parse_feed(b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><rss></rss>')
    with pytest.raises(ValueError):
        release_monitor.add_feed("V", "http://example.com/feed")


# ── Space map ───────────────────────────────────────────────────────────────


def test_space_map(stores, client):
    write_audit(stores, STAMP, [
        {"Section": "a", "Item Name": "X", "Current Path": "/l/a/X", "Vendor": "Acme", "Size MB": "100"},
        {"Section": "a", "Item Name": "X copy", "Current Path": "/l/a/X copy", "Vendor": "Acme", "Size MB": "100"},
        {"Section": "b", "Item Name": "Y", "Current Path": "/l/b/Y", "Vendor": "", "Size MB": "50"},
    ])
    write_dupes(stores, STAMP, [[("/l/a/X", 100.0), ("/l/a/X copy", 100.0)]])
    tree = space_map.build_space_map(STAMP)
    assert tree["total_mb"] == 250 and tree["duplicate_mb"] == 100
    assert tree["children"][0]["name"] == "a"
    assert tree["children"][1]["children"][0]["name"] == "Unknown vendor"
    assert client.get(f"/api/runs/{STAMP}/space-map").json()["total_mb"] == 250


# ── UCS write-back ──────────────────────────────────────────────────────────


def make_wav(path: Path, frames: bytes = b"\x01\x02" * 100) -> None:
    fmt = struct.pack("<HHIIHH", 1, 1, 44100, 88200, 2, 16)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(frames)) + frames
    path.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)


def test_ucs_plan_and_rename(stores, tmp_path):
    a = tmp_path / "creaky door open.wav"
    b = tmp_path / "creaky_door_close.wav"
    make_wav(a)
    make_wav(b)
    planned = ucs_writeback.plan([str(a), str(b)], cat_id="DOORWood", creator_id="JD", source_id="Backyard")
    names = [r["new_name"] for r in planned["rows"]]
    assert names == ["DOORWood_Creaky Door Open_JD_Backyard.wav", "DOORWood_Creaky Door Close_JD_Backyard.wav"]
    result = ucs_writeback.apply_renames(planned)
    assert result["renamed"] == 2
    assert (tmp_path / names[0]).exists() and not a.exists()
    assert transaction_ledger.rollback_batch(result["batch_id"])["ok"]
    assert a.exists()
    with pytest.raises(ValueError):
        ucs_writeback.ucs_name(cat_id="door", fx_name="x", creator_id="a", source_id="b")


def test_ucs_ixml_write_preserves_audio_and_undoes(stores, tmp_path):
    wav = tmp_path / "hit.wav"
    make_wav(wav)
    original = wav.read_bytes()
    audio_before = ucs_writeback._audio_digest(wav)
    result = ucs_writeback.apply_metadata([str(wav)], cat_id="IMPTMetal", creator_id="JD", source_id="Lib",
                                          fx_names={str(wav): "Metal Hit <Big>"})
    assert result["written"] == 1, result
    data = wav.read_bytes()
    assert b"iXML" in data and b"<CATID>IMPTMetal</CATID>" in data and b"Metal Hit &lt;Big&gt;" in data
    assert struct.unpack("<I", data[4:8])[0] == len(data) - 8
    assert ucs_writeback._audio_digest(wav) == audio_before
    # Writing again replaces the chunk instead of stacking a second one.
    ucs_writeback.apply_metadata([str(wav)], cat_id="IMPTMetal", creator_id="JD", source_id="Lib")
    assert wav.read_bytes().count(b"iXML") == 1
    batches = ucs_writeback.list_metadata_batches()
    newest, oldest = batches[0]["batch"], batches[-1]["batch"]
    # Undo newest first: the older batch's undo would otherwise overwrite the newer write.
    assert ucs_writeback.undo_metadata(oldest)["conflicts"]
    assert ucs_writeback.undo_metadata(newest)["restored"] == 1
    assert ucs_writeback.undo_metadata(oldest)["restored"] == 1
    assert wav.read_bytes() == original


def _ixml_args():
    return {"cat_id": "IMPTMetal", "creator_id": "JD", "source_id": "Lib"}


def test_ucs_undo_preserves_newer_audio_and_reports_conflict(stores, tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    lib.mkdir()
    unchanged, edited, missing = lib / "unchanged.wav", lib / "edited.wav", lib / "missing.wav"
    failing, renamed = lib / "failing.wav", lib / "rename me.wav"
    for path in (unchanged, edited, missing, failing, renamed):
        make_wav(path)
    originals = {p: p.read_bytes() for p in (unchanged, edited, missing, failing, renamed)}

    real_write = ucs_writeback.write_ixml

    def write(path, payload):
        if path == failing:
            raise OSError("disk full")
        real_write(path, payload)

    monkeypatch.setattr(ucs_writeback, "write_ixml", write)
    paths = [str(p) for p in (unchanged, edited, missing, failing, renamed)]
    result = ucs_writeback.apply_metadata(paths, **_ixml_args())
    assert result["written"] == 4 and result["failed"] == 1
    batch = result["batch"]
    # Metadata combined with rename: the batch follows the file to its UCS name.
    planned = ucs_writeback.plan([str(renamed)], **_ixml_args())
    renames = ucs_writeback.apply_renames(planned)
    ucs_writeback.record_renames(batch, renames)
    renamed_target = Path(renames["results"][0]["target"])
    assert renamed_target.exists() and not renamed.exists()

    # A later audio edit and a deleted file after the write.
    make_wav(edited, frames=bytes([9, 8]) * 120)
    later_edit = edited.read_bytes()
    missing.unlink()

    undo = ucs_writeback.undo_metadata(batch)
    assert undo["restored"] == 2  # unchanged + renamed
    assert unchanged.read_bytes() == originals[unchanged]
    assert renamed_target.read_bytes() == originals[renamed]
    assert edited.read_bytes() == later_edit  # the newer edit survives
    assert failing.read_bytes() == originals[failing]  # the failed write never changed it
    reasons = {Path(c["path"]).name: c["reason"] for c in undo["conflicts"]}
    assert reasons == {"edited.wav": "changed", "missing.wav": "missing"}
    status = next(b for b in ucs_writeback.list_metadata_batches() if b["batch"] == batch)
    assert not status["restored"] and status["conflicts"] == 2
    # Backups stay for conflicted rows.
    assert len(list((ucs_writeback.BACKUP_ROOT / batch).glob("*_edited.wav"))) == 1

    # Retry does not replay completed restores: change a restored file and retry.
    make_wav(unchanged, frames=bytes([5]) * 40)
    after_restore_edit = unchanged.read_bytes()
    retry = ucs_writeback.undo_metadata(batch)
    assert retry["restored"] == 0 and unchanged.read_bytes() == after_restore_edit
    assert len(retry["conflicts"]) == 2

    # Once the conflicts are gone (file restored by the person), the batch completes.
    edited.write_bytes(originals[edited])
    missing.write_bytes(originals[missing])
    final = ucs_writeback.undo_metadata(batch)
    assert not final["conflicts"]
    assert next(b for b in ucs_writeback.list_metadata_batches() if b["batch"] == batch)["restored"]


def test_ucs_api_undo_follows_combined_rename(client, stores, tmp_path, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path))
    wav = tmp_path / "glass smash.wav"
    make_wav(wav)
    original = wav.read_bytes()
    res = client.post("/api/ucs/apply", json={"paths": [str(wav)], **_ixml_args(), "rename": True,
                                               "metadata": True, "confirm_live": True})
    assert res.status_code == 200, res.text
    batch = res.json()["metadata"]["batch"]
    target = Path(res.json()["rename"]["results"][0]["target"])
    assert target.exists() and not wav.exists()
    undo = client.post(f"/api/ucs/metadata-batches/{batch}/undo", json={"confirm_live": True})
    assert undo.status_code == 200 and undo.json()["restored"] == 1 and undo.json()["complete"]
    assert target.read_bytes() == original


def test_ucs_undo_refuses_unverified_legacy_manifest(stores, tmp_path):
    wav = tmp_path / "legacy.wav"
    make_wav(wav)
    folder = ucs_writeback.BACKUP_ROOT / "20260101_000000_abcdef"
    folder.mkdir(parents=True)
    backup = folder / "00000_legacy.wav"
    backup.write_bytes(b"old backup bytes")
    (folder / "manifest.json").write_text(json.dumps({"created": "2026-01-01T00:00:00+00:00",
                                                     "files": [{"path": str(wav), "backup": str(backup)}]}))
    current = wav.read_bytes()
    undo = ucs_writeback.undo_metadata("20260101_000000_abcdef")
    assert undo["restored"] == 0 and undo["conflicts"][0]["reason"] == "unverified"
    assert wav.read_bytes() == current and backup.exists()


# ── Extensions ──────────────────────────────────────────────────────────────


def test_extensions_are_opt_in(tmp_path, monkeypatch):
    folder = tmp_path / "ext"
    folder.mkdir()
    (folder / "studio_rules.py").write_text(
        "NAME = 'Studio rules'\n"
        "VENDOR_RULES = {'Acme Audio': ['acmesynth']}\n"
        "SENT = []\n"
        "def notify(title, body):\n    SENT.append(title)\n"
        "def export_run(stamp, items):\n    return ('acme.txt', f'{stamp}:{len(items)}')\n"
    )
    (folder / "broken.py").write_text("raise RuntimeError('nope')\n")
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS_DIR", str(folder))
    monkeypatch.delenv("AUDIOTHECA_EXTENSIONS", raising=False)
    assert extensions.vendor_rows() == []
    monkeypatch.setenv("AUDIOTHECA_EXTENSIONS", "1")
    extensions._loaded["key"] = None
    info = extensions.describe()
    assert info["extensions"][0]["vendor_rules"] == 1 and info["extensions"][0]["exporter"]
    assert info["errors"][0]["file"] == "broken.py"
    assert extensions.vendor_rows()[0].company == "Acme Audio"
    from audiotheca.vendor_overrides import compile_user_routes

    assert any(vendor == "Acme Audio" for vendor, _pattern, _strong in compile_user_routes())
    assert extensions.run_notifiers("hello", "body")[0]["ok"]
    assert extensions.run_export("studio_rules", STAMP)[0] == "acme.txt"


# ── Final review fixes ──────────────────────────────────────────────────────


@pytest.mark.parametrize("first", ["tags", "rename"])
def test_ucs_tag_and_rename_undo_in_either_order(client, stores, tmp_path, monkeypatch, first):
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path))
    wav = tmp_path / "door slam.wav"
    make_wav(wav)
    original = wav.read_bytes()
    res = client.post("/api/ucs/apply", json={"paths": [str(wav)], **_ixml_args(), "rename": True,
                                               "metadata": True, "confirm_live": True}).json()
    batch, rename_batch = res["metadata"]["batch"], res["rename"]["batch_id"]

    def undo_tags():
        result = ucs_writeback.undo_metadata(batch)
        assert result["complete"], result

    def undo_rename():
        result = transaction_ledger.rollback_batch(rename_batch)
        assert result["ok"], result

    steps = [undo_tags, undo_rename] if first == "tags" else [undo_rename, undo_tags]
    for step in steps:
        step()
    assert wav.read_bytes() == original


def test_reflink_reports_a_retained_original(stores, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(reflink, "clone_file", _fake_clone)
    monkeypatch.setattr(reflink, "_can_retire", lambda _path: False)
    keeper, dup, digest = _reflink_pair(tmp_path / "busy")
    result = reflink.apply(keeper, dup, digest)
    assert result["original_retained"] and Path(result["original_retained"]).exists()
    code = reflink.main(["--keeper", str(keeper), "--duplicate", str(_reflink_pair(tmp_path / "cli")[1]),
                         "--sha256", digest])
    assert code == 4 and "original retained" in capsys.readouterr().out


def test_can_retire_ignores_lsof_warnings(tmp_path, monkeypatch):
    import subprocess as sp
    from types import SimpleNamespace

    from audiotheca import cross_volume

    monkeypatch.setattr(cross_volume, "os", SimpleNamespace(name="posix"))
    held = tmp_path / "held"
    held.write_bytes(b"x")
    monkeypatch.setattr(cross_volume.shutil, "which", lambda _name: "/usr/bin/lsof")
    monkeypatch.setattr(cross_volume.subprocess, "run", lambda *a, **k: sp.CompletedProcess(
        a, 1, stdout=b"", stderr=b"lsof: WARNING: can't stat() fuse.gvfsd-fuse file system /run/user/1000/gvfs\n"))
    assert cross_volume._can_retire(held) is True
    monkeypatch.setattr(cross_volume.subprocess, "run", lambda *a, **k: sp.CompletedProcess(
        a, 0, stdout=b"1234\n", stderr=b""))
    assert cross_volume._can_retire(held) is False


def test_ucs_undo_resumes_after_a_crash_mid_restore(stores, tmp_path, monkeypatch):
    wav = tmp_path / "crash.wav"
    make_wav(wav)
    original = wav.read_bytes()
    batch = ucs_writeback.apply_metadata([str(wav)], **_ixml_args())["batch"]

    class Crash(BaseException):
        pass

    def crash_after_claim(*_args, **_kwargs):
        raise Crash()

    with monkeypatch.context() as m:
        m.setattr(ucs_writeback.shutil, "copy2", crash_after_claim)
        m.setattr(ucs_writeback, "_identity", ucs_writeback._identity)
        from audiotheca import cross_volume

        real = cross_volume.rename_exclusive
        calls = {"n": 0}

        def rename(src, dst):
            calls["n"] += 1
            real(src, dst)
            if calls["n"] == 1:
                raise Crash()  # power lost right after claiming the file

        m.setattr(cross_volume, "rename_exclusive", rename)
        with pytest.raises(Crash):
            ucs_writeback.undo_metadata(batch)
    assert not wav.exists()  # only the hidden claim remains
    result = ucs_writeback.undo_metadata(batch)
    assert result["restored"] == 1 and result["complete"], result
    assert wav.read_bytes() == original
    assert not list(tmp_path.glob(".crash.wav.*"))
