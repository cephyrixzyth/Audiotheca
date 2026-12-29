"""Offsite copies of library folders with rclone, checked after every run.

An admin adds *targets*: a library folder and an rclone destination
(``remote:bucket/path``, for any remote rclone supports: S3, Backblaze B2,
Wasabi, Google Drive, OneDrive, SFTP, another NAS and so on). Remotes are set up
with ``rclone config`` outside Audiotheca; the rclone config file can be named
with ``RCLONE_CONFIG``. Each target has:

* a mode: ``copy`` (never deletes at the destination, the default) or ``sync``
  (mirrors deletions, with deleted and replaced files kept under a dated
  ``.audiotheca-deleted`` folder at the destination unless turned off);
* checks: ``size`` (fast), ``checksum`` (hashes, where the remote has them) or
  ``download`` (reads files back; slow, works everywhere), run after the copy;
* a bandwidth limit, excludes, and its own schedule.

Runs are logged with what was copied, any check differences, and errors. A
dry run shows what a run would transfer without changing anything.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from audiotheca.local_storage import read_json, write_json
from audiotheca.scheduler import next_run, parse_cron

DEFAULT_TARGET = {"name": "", "source": "", "dest": "", "mode": "copy", "check": "size", "keep_deleted": True,
                  "bwlimit": "", "excludes": [], "cron": "0 2 * * *", "enabled": False, "notify": True}
_REMOTE = re.compile(r"^[A-Za-z0-9_.\- ]{1,64}:[^\x00\n\r]*$")
_BWLIMIT = re.compile(r"^(\d+(\.\d+)?[KMG]?|off)$", re.I)
_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}
MAX_LOG = 200


class SyncError(Exception):
    pass


def rclone_path() -> str | None:
    return os.environ.get("AUDIOTHECA_RCLONE") or shutil.which("rclone")


def settings_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "offsite_sync.json"


def load() -> dict[str, Any]:
    return read_json(settings_path(), {"targets": [], "runs": []})


def _save(data: dict[str, Any]) -> None:
    write_json(settings_path(), data)


def status() -> dict[str, Any]:
    data = load()
    binary = rclone_path()
    version = remotes = None
    if binary:
        try:
            version = subprocess.run([binary, "version"], capture_output=True, text=True, timeout=15).stdout.split("\n")[0]
            listed = subprocess.run([binary, "listremotes"], capture_output=True, text=True, timeout=15)
            remotes = [r.strip() for r in listed.stdout.splitlines() if r.strip()]
        except (OSError, subprocess.TimeoutExpired):
            version = None
    targets = []
    for target in data["targets"]:
        nxt = None
        if target.get("enabled"):
            try:
                nxt = next_run(target["cron"], datetime.now()).isoformat(timespec="minutes")
            except ValueError:
                nxt = None
        targets.append({**target, "next_run": nxt})
    running = [j for j in _jobs.values() if j["state"] == "running"]
    return {"rclone": binary, "version": version, "remotes": remotes, "targets": targets, "runs": data["runs"][-50:][::-1],
            "running": [_public(j) for j in running]}


def clean_target(payload: dict[str, Any], *, check_source: Any = None) -> dict[str, Any]:
    target = {**DEFAULT_TARGET, **{k: payload[k] for k in DEFAULT_TARGET if k in payload}}
    target["name"] = str(target["name"] or "").strip()[:80]
    dest = str(target["dest"] or "").strip()
    if not _REMOTE.match(dest) or dest.startswith(("-", "/")):
        raise SyncError("The destination must be an rclone remote such as b2:my-bucket/music")
    target["dest"] = dest
    if target["mode"] not in {"copy", "sync"}:
        raise SyncError("mode must be copy or sync")
    if target["check"] not in {"none", "size", "checksum", "download"}:
        raise SyncError("check must be none, size, checksum or download")
    bw = str(target["bwlimit"] or "").strip()
    if bw and not _BWLIMIT.match(bw):
        raise SyncError("Bandwidth limit looks like 10M (megabytes a second) or off")
    target["bwlimit"] = bw
    excludes = target["excludes"] if isinstance(target["excludes"], list) else str(target["excludes"]).splitlines()
    target["excludes"] = [str(e).strip()[:200] for e in excludes if str(e).strip() and not str(e).startswith("-")][:50]
    parse_cron(str(target["cron"]))
    target["enabled"] = bool(target["enabled"])
    target["keep_deleted"] = bool(target["keep_deleted"])
    if check_source is not None:
        target["source"] = str(check_source(str(target["source"])))
    if not target["name"]:
        target["name"] = f"{Path(target['source']).name} to {dest.split(':')[0]}"
    return target


def save_target(payload: dict[str, Any], *, check_source: Any = None) -> dict[str, Any]:
    target = clean_target(payload, check_source=check_source)
    with _lock:
        data = load()
        target_id = str(payload.get("id") or "")
        existing = next((t for t in data["targets"] if t["id"] == target_id), None) if target_id else None
        if existing:
            existing.update(target)
            target = existing
        else:
            target["id"] = uuid.uuid4().hex[:10]
            data["targets"].append(target)
        _save(data)
    return target


def delete_target(target_id: str) -> bool:
    with _lock:
        data = load()
        before = len(data["targets"])
        data["targets"] = [t for t in data["targets"] if t["id"] != target_id]
        _save(data)
        return len(data["targets"]) < before


def _target(target_id: str) -> dict[str, Any]:
    target = next((t for t in load()["targets"] if t["id"] == target_id), None)
    if target is None:
        raise SyncError("No such target")
    return target


def command(target: dict[str, Any], *, dry_run: bool = False, stamp: str | None = None) -> list[str]:
    binary = rclone_path()
    if not binary:
        raise SyncError("rclone is not installed")
    cmd = [binary, target["mode"], target["source"], target["dest"], "--stats-one-line", "--stats", "30s",
           "--use-json-log", "--log-level", "INFO", "--fast-list", "--retries", "3", "--low-level-retries", "10"]
    if target["check"] == "checksum":
        cmd.append("--checksum")
    if target["mode"] == "sync" and target.get("keep_deleted", True):
        dest_root = target["dest"].rstrip("/")
        remote, _, path = dest_root.partition(":")
        backup = f"{remote}:{(path + '/') if path else ''}.audiotheca-deleted/{stamp or time.strftime('%Y-%m-%d_%H%M')}"
        cmd += ["--backup-dir", backup, "--exclude", "/.audiotheca-deleted/**"]
    if target.get("bwlimit"):
        cmd += ["--bwlimit", target["bwlimit"]]
    for pattern in target.get("excludes") or []:
        cmd += ["--exclude", pattern]
    if dry_run:
        cmd.append("--dry-run")
    return cmd


def check_command(target: dict[str, Any]) -> list[str] | None:
    if target["check"] == "none":
        return None
    binary = rclone_path() or "rclone"
    cmd = [binary, "check", target["source"], target["dest"], "--one-way", "--use-json-log", "--log-level", "INFO",
           "--fast-list"]
    if target["check"] == "size":
        cmd.append("--size-only")
    elif target["check"] == "download":
        cmd.append("--download")
    for pattern in target.get("excludes") or []:
        cmd += ["--exclude", pattern]
    if target["mode"] == "sync" and target.get("keep_deleted", True):
        cmd += ["--exclude", "/.audiotheca-deleted/**"]
    return cmd


def _parse_log(lines: list[str]) -> dict[str, Any]:
    copied, deleted, errors, differences, stats = 0, 0, [], [], {}
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            if line.strip():
                errors.append(line.strip()[:300])
            continue
        msg = str(entry.get("msg") or "")
        level = entry.get("level")
        if entry.get("stats"):
            stats = entry["stats"]
        if msg.startswith(("Copied", "Multi-thread Copied")):
            copied += 1
        elif msg.startswith(("Deleted", "Moved into backup dir")):
            deleted += 1
        elif "not in" in msg or "sizes differ" in msg or "hashes differ" in msg or "differ" in msg:
            differences.append(f"{entry.get('object', '')}: {msg}"[:300])
        elif level == "error":
            errors.append(f"{entry.get('object', '')}: {msg}".strip(": ")[:300])
    return {"copied": copied, "deleted": deleted, "errors": errors[:100], "differences": differences[:200],
            "bytes": stats.get("bytes"), "transfers": stats.get("transfers"), "checks": stats.get("checks")}


def _run(cmd: list[str], job: dict[str, Any]) -> tuple[int, list[str]]:
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    job["pid"] = proc.pid
    lines: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        lines.append(line.rstrip("\n"))
        if len(lines) > 20000:
            lines = lines[-10000:]
        try:
            entry = json.loads(line)
            if entry.get("stats"):
                job["progress"] = entry["stats"]
        except ValueError:
            pass
        if job.get("cancel"):
            proc.terminate()
    return proc.wait(), lines


def start(target_id: str, *, dry_run: bool = False, trigger: str = "manual") -> dict[str, Any]:
    target = _target(target_id)
    if any(j["state"] == "running" and j["target"] == target_id for j in _jobs.values()):
        raise SyncError("This target is already running")
    job = {"id": uuid.uuid4().hex[:12], "target": target_id, "name": target["name"], "state": "running",
           "dry_run": dry_run, "trigger": trigger, "started": time.time(), "progress": {}}
    _jobs[job["id"]] = job
    cmd = command(target, dry_run=dry_run)

    def work() -> None:
        try:
            code, lines = _run(cmd, job)
            result = _parse_log(lines)
            result["exit_code"] = code
            if code == 0 and not dry_run and not job.get("cancel"):
                check = check_command(target)
                if check:
                    job["state"] = "checking"
                    ccode, clines = _run(check, job)
                    checked = _parse_log(clines)
                    result["check"] = {"ok": ccode == 0, "differences": checked["differences"],
                                       "errors": checked["errors"], "kind": target["check"]}
            job["result"] = result
            job["state"] = "cancelled" if job.get("cancel") else (
                "done" if code == 0 and (result.get("check") or {}).get("ok", True) else "failed")
        except Exception as exc:  # noqa: BLE001
            job["state"], job["result"] = "failed", {"errors": [str(exc)]}
        job["finished"] = time.time()
        if not dry_run:
            _record(target, job)

    if os.environ.get("AUDIOTHECA_SYNC_SYNC"):
        work()
    else:
        threading.Thread(target=work, daemon=True, name="offsite-sync").start()
    return _public(job)


def _record(target: dict[str, Any], job: dict[str, Any]) -> None:
    run = {"target": target["id"], "name": target["name"], "state": job["state"], "trigger": job["trigger"],
           "started": job["started"], "finished": job.get("finished"),
           **{k: v for k, v in (job.get("result") or {}).items() if k in {"copied", "deleted", "bytes", "exit_code"}},
           "errors": (job.get("result") or {}).get("errors", [])[:10],
           "check": (job.get("result") or {}).get("check")}
    with _lock:
        data = load()
        data["runs"] = (data["runs"] + [run])[-MAX_LOG:]
        for t in data["targets"]:
            if t["id"] == target["id"]:
                t["last_run"] = {"state": run["state"], "finished": run["finished"]}
        _save(data)
    if target.get("notify") and job["state"] != "done":
        try:
            from audiotheca import notify

            notify.send(f"Offsite copy {job['state']}: {target['name']}",
                        "; ".join(run["errors"][:3]) or "The check after the copy found differences.")
        except Exception:  # noqa: BLE001
            pass


def _public(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if k not in {"cancel", "pid"}}


def get_job(job_id: str) -> dict[str, Any] | None:
    job = _jobs.get(job_id)
    return _public(job) if job else None


def cancel(job_id: str) -> bool:
    job = _jobs.get(job_id)
    if job and job["state"] in {"running", "checking"}:
        job["cancel"] = True
        return True
    return False


def due_targets(window_start: datetime, now: datetime) -> list[str]:
    due = []
    for target in load()["targets"]:
        if not target.get("enabled"):
            continue
        try:
            if next_run(target["cron"], window_start) <= now:
                due.append(target["id"])
        except ValueError:
            continue
    return due


def scheduled_pass(window_start: datetime, now: datetime) -> list[dict[str, Any]]:
    out = []
    for target_id in due_targets(window_start, now):
        try:
            out.append(start(target_id, trigger="scheduled"))
        except SyncError as exc:
            out.append({"target": target_id, "state": "skipped", "detail": str(exc)})
    return out
