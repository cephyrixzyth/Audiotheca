"""Automatic backups of Audiotheca's own data.

A backup is one zip of the data folder (``dedupe_reports``): accounts and sign-in
data, settings, schedules, library marks, decisions, feedback, ledgers, Studio
projects saved to accounts, job history and scan reports. Installed extensions
and an accounts folder kept elsewhere (``AUDIOTHECA_ACCOUNTS_DIR``) go in too.
The music library itself is never part of a backup.

SQLite databases are copied with SQLite's own backup call, so a database that
is being written while the backup runs is still copied whole. Caches that are
rebuilt on demand and lock files are left out.

A backup holds password hashes, the API token and signing keys, so each zip is
written readable by its owner only, and only admins can see, run or download
backups.

Settings live in ``backup_settings.json``: on or off, when to run (the same cron
syntax as scheduled scans), the folder to write to and how many to keep.
``AUDIOTHECA_BACKUP_DIR`` sets the default folder.

Restore from the command line with the server stopped::

    python -m audiotheca.backups restore <backup.zip>

or, in Docker, queue it and restart the container (the image restores before the
server starts)::

    python -m audiotheca.backups restore --next-start <backup.zip>

The current data folder is moved aside first, so a restore can itself be undone.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from api.paths import report_dir, workspace_root
from audiotheca.local_storage import locked, read_json, write_json
from audiotheca.scheduler import next_run, parse_cron

FORMAT_VERSION = 1
NAME_PREFIX = "audiotheca-backup-"
NAME_RE = re.compile(r"^audiotheca-backup-(\d{8}-\d{6})(?:-(\d+))?\.zip$")
MAX_KEEP = 365
DEFAULTS: dict[str, Any] = {
    "enabled": True,
    "cron": "30 3 * * *",
    "folder": "",
    "keep": 7,
    "notify_on_failure": True,
    "last_run": None,
}
# Rebuilt on demand, or only meaningful while the server runs.
SKIP_DIRS = {"ai_lookup_cache", "catalog_cache", "__pycache__", "capture_ws"}
SKIP_SUFFIXES = (".lock", ".partial", "-wal", "-shm", "-journal", ".tmp")
SQLITE_SUFFIXES = (".sqlite3", ".sqlite", ".db")

_run_lock = threading.Lock()


class BackupError(RuntimeError):
    pass


def settings_path() -> Path:
    return report_dir() / "backup_settings.json"


def default_folder() -> Path:
    raw = os.environ.get("AUDIOTHECA_BACKUP_DIR", "").strip()
    return Path(raw) if raw else workspace_root() / "backups"


def load_settings() -> dict[str, Any]:
    return read_json(settings_path(), DEFAULTS, known_only=True)


def backup_folder(settings: dict[str, Any] | None = None) -> Path:
    settings = settings if settings is not None else load_settings()
    raw = str(settings.get("folder") or "").strip()
    return Path(raw) if raw else default_folder()


def _check_folder(raw: str) -> str:
    raw = raw.strip()
    if not raw:
        return ""
    path = Path(raw)
    if not path.is_absolute():
        raise ValueError("Backup folder must be a full path, for example /backups or D:\\Backups")
    data = report_dir().resolve()
    resolved = path.resolve()
    if resolved == data or data in resolved.parents:
        raise ValueError("Backup folder cannot be inside the data folder it backs up")
    from api import security

    for root in security.library_roots():
        root = Path(root).resolve()
        if resolved == root or root in resolved.parents:
            raise ValueError("Backup folder cannot be inside a library folder")
    return str(path)


def save_settings(payload: dict[str, Any]) -> dict[str, Any]:
    with locked(settings_path().with_suffix(".lock")):
        settings = load_settings()
        if "enabled" in payload:
            settings["enabled"] = bool(payload["enabled"])
        if "cron" in payload:
            cron = str(payload.get("cron") or "").strip() or DEFAULTS["cron"]
            parse_cron(cron)
            settings["cron"] = cron
        if "folder" in payload:
            settings["folder"] = _check_folder(str(payload.get("folder") or ""))
        if "keep" in payload:
            try:
                keep = int(payload["keep"])
            except (TypeError, ValueError) as exc:
                raise ValueError("Number of backups to keep must be a whole number") from exc
            if not 1 <= keep <= MAX_KEEP:
                raise ValueError(f"Keep between 1 and {MAX_KEEP} backups")
            settings["keep"] = keep
        if "notify_on_failure" in payload:
            settings["notify_on_failure"] = bool(payload["notify_on_failure"])
        write_json(settings_path(), settings)
    return status()


def _record(result: dict[str, Any]) -> None:
    with locked(settings_path().with_suffix(".lock")):
        settings = load_settings()
        settings["last_run"] = result
        write_json(settings_path(), settings)


def next_backup(settings: dict[str, Any] | None = None, now: datetime | None = None) -> datetime | None:
    settings = settings if settings is not None else load_settings()
    if not settings.get("enabled"):
        return None
    try:
        return next_run(settings["cron"], now or datetime.now())
    except ValueError:
        return None


def is_due(window_start: datetime, now: datetime) -> bool:
    """Whether the backup schedule fired in (window_start, now]."""
    nxt = next_backup(now=window_start)
    return nxt is not None and nxt <= now


def list_backups(folder: Path | None = None) -> list[dict[str, Any]]:
    folder = folder or backup_folder()
    rows = []
    try:
        entries = list(folder.iterdir())
    except OSError:
        return []
    for entry in entries:
        if not NAME_RE.match(entry.name) or not entry.is_file():
            continue
        stat = entry.stat()
        rows.append({
            "name": entry.name,
            "size": stat.st_size,
            "created_at": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
        })
    rows.sort(key=_order, reverse=True)
    return rows


def _order(row: dict[str, Any]) -> tuple[str, int]:
    match = NAME_RE.match(row["name"])
    return (match.group(1), int(match.group(2) or 1)) if match else ("", 0)


def status() -> dict[str, Any]:
    settings = load_settings()
    folder = backup_folder(settings)
    nxt = next_backup(settings)
    return {
        **settings,
        "folder_in_use": str(folder),
        "default_folder": str(default_folder()),
        "next_run": nxt.isoformat(timespec="minutes") if nxt else None,
        "backups": list_backups(folder),
    }


def backup_path(name: str) -> Path:
    """The file for a listed backup name; refuses anything that is not one."""
    if not NAME_RE.match(name or ""):
        raise BackupError("Not a backup name")
    path = backup_folder() / name
    if not path.is_file():
        raise FileNotFoundError(name)
    return path


def delete_backup(name: str) -> None:
    backup_path(name).unlink()


# ── Making a backup ─────────────────────────────────────────────────────────


def _sources() -> list[tuple[Path, str]]:
    """(folder, name inside the zip) pairs to back up."""
    from api.accounts import accounts_dir
    from audiotheca.extensions import extensions_dir

    data = report_dir()
    sources = [(data, "dedupe_reports")]
    extra = [(accounts_dir(), "accounts"), (extensions_dir(), "extensions")]
    for folder, arc in extra:
        try:
            resolved = folder.resolve()
        except OSError:
            continue
        if resolved == data.resolve() or data.resolve() in resolved.parents:
            continue  # already inside the data folder
        if folder.is_dir():
            sources.append((folder, arc))
    return sources


def _skip(path: Path) -> bool:
    return path.name.endswith(SKIP_SUFFIXES)


def _add_sqlite(zf: zipfile.ZipFile, path: Path, arcname: str, scratch: Path) -> None:
    copy = scratch / "db.sqlite3"
    copy.unlink(missing_ok=True)
    src = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30.0)
    try:
        dst = sqlite3.connect(str(copy))
        try:
            src.backup(dst)
        finally:
            dst.close()
    finally:
        src.close()
    zf.write(copy, arcname)
    copy.unlink(missing_ok=True)


def _write_zip(target: Path, exclude: list[Path]) -> dict[str, Any]:
    files = 0
    skipped: list[str] = []
    excluded = [p.resolve() for p in exclude]
    with tempfile.TemporaryDirectory(prefix="audiotheca-backup-") as tmp, \
            zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
        scratch = Path(tmp)
        for folder, arc_root in _sources():
            for dirpath, dirnames, filenames in os.walk(folder):
                current = Path(dirpath)
                dirnames[:] = sorted(
                    d for d in dirnames
                    if d not in SKIP_DIRS and (current / d).resolve() not in excluded
                    and not (current / d).is_symlink()
                )
                for filename in sorted(filenames):
                    path = current / filename
                    if _skip(path) or path.is_symlink():
                        continue
                    arcname = f"{arc_root}/{path.relative_to(folder).as_posix()}"
                    try:
                        if filename.endswith(SQLITE_SUFFIXES):
                            _add_sqlite(zf, path, arcname, scratch)
                        else:
                            zf.write(path, arcname)
                        files += 1
                    except (OSError, sqlite3.Error) as exc:
                        skipped.append(f"{arcname}: {exc}")
        manifest = {
            "format": FORMAT_VERSION,
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "files": files,
            "skipped": skipped[:50],
            "sources": [arc for _, arc in _sources()],
        }
        zf.writestr("backup_manifest.json", json.dumps(manifest, indent=2))
    return {"files": files, "skipped": skipped}


def _prune(folder: Path, keep: int) -> list[str]:
    removed = []
    for row in list_backups(folder)[keep:]:
        try:
            (folder / row["name"]).unlink()
            removed.append(row["name"])
        except OSError:
            pass
    return removed


def _new_name(folder: Path, now: datetime) -> str:
    stamp = f"{now:%Y%m%d-%H%M%S}"
    # Numbered after every backup from the same second, so it always sorts as the newest.
    taken = [n for name, n in (_order(row) for row in list_backups(folder)) if name == stamp]
    return f"{NAME_PREFIX}{stamp}.zip" if not taken else f"{NAME_PREFIX}{stamp}-{max(taken) + 1}.zip"


def create_backup(*, trigger: str = "manual") -> dict[str, Any]:
    """Write one backup, then drop the oldest past the number to keep.

    Raises BackupError when another backup is running or the folder cannot be written.
    The outcome (also a failure) is saved as ``last_run``.
    """
    if not _run_lock.acquire(blocking=False):
        raise BackupError("A backup is already running")
    started = datetime.now()
    try:
        settings = load_settings()
        folder = backup_folder(settings)
        try:
            folder.mkdir(parents=True, exist_ok=True)
            name = _new_name(folder, started)
            partial = folder / f"{name}.partial"
            fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            os.close(fd)
            try:
                counts = _write_zip(partial, exclude=[folder])
                os.chmod(partial, 0o600)
                os.replace(partial, folder / name)
            except BaseException:
                partial.unlink(missing_ok=True)
                raise
        except (OSError, sqlite3.Error, zipfile.BadZipFile) as exc:
            result = {"at": started.isoformat(timespec="seconds"), "outcome": "error", "trigger": trigger,
                      "detail": f"Backup to {folder} failed: {exc}"[:300]}
            _record(result)
            raise BackupError(result["detail"]) from exc
        size = (folder / name).stat().st_size
        removed = _prune(folder, int(settings.get("keep") or DEFAULTS["keep"]))
        detail = f"{counts['files']} files"
        if counts["skipped"]:
            detail += f", {len(counts['skipped'])} could not be read: {counts['skipped'][0]}"
        result = {"at": started.isoformat(timespec="seconds"), "outcome": "ok", "trigger": trigger,
                  "name": name, "size": size, "files": counts["files"], "removed": removed,
                  "detail": detail[:300]}
        _record(result)
        return result
    finally:
        _run_lock.release()


def scheduled_pass() -> dict[str, Any]:
    """Run the scheduled backup; report a failure through notifications when asked to."""
    try:
        return create_backup(trigger="scheduled")
    except BackupError as exc:
        if load_settings().get("notify_on_failure", True):
            try:
                from audiotheca import notify

                notify.send("Audiotheca backup failed", str(exc), priority="high")
            except Exception:  # noqa: BLE001 - a notifier outage must not hide the failure
                pass
        return {"outcome": "error", "detail": str(exc)}


# ── Restore (command line, server stopped) ──────────────────────────────────


def _safe_members(zf: zipfile.ZipFile, arc_root: str) -> list[zipfile.ZipInfo]:
    members = []
    for info in zf.infolist():
        parts = Path(info.filename).parts
        if not parts or parts[0] != arc_root or info.is_dir():
            continue
        if info.filename.startswith(("/", "\\")) or ".." in parts or ":" in info.filename:
            raise BackupError(f"Unsafe path in backup: {info.filename}")
        members.append(info)
    return members


def restore_backup(zip_path: Path) -> dict[str, Any]:
    """Put a backup back. Each folder it replaces is first renamed ``<name>.before-restore-<time>``."""
    from api.accounts import accounts_dir
    from audiotheca.extensions import extensions_dir

    targets = {"dedupe_reports": report_dir(), "accounts": accounts_dir(), "extensions": extensions_dir()}
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    moved: dict[str, str] = {}
    with zipfile.ZipFile(zip_path) as zf:
        try:
            manifest = json.loads(zf.read("backup_manifest.json"))
        except KeyError as exc:
            raise BackupError("Not an Audiotheca backup (no backup_manifest.json)") from exc
        for arc_root in manifest.get("sources") or ["dedupe_reports"]:
            if arc_root not in targets:
                continue
            target = targets[arc_root]
            members = _safe_members(zf, arc_root)
            if arc_root != "dedupe_reports" and report_dir().resolve() in target.resolve().parents:
                continue  # restored with the data folder
            if target.exists():
                aside = target.with_name(f"{target.name}.before-restore-{stamp}")
                target.rename(aside)
                moved[str(target)] = str(aside)
            target.mkdir(parents=True, exist_ok=True)
            for info in members:
                rel = Path(*Path(info.filename).parts[1:])
                dest = target / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, dest.open("wb") as out:
                    shutil.copyfileobj(src, out)
    return {"restored_from": str(zip_path), "moved_aside": moved, "created_at": manifest.get("created_at")}


def pending_path() -> Path:
    return workspace_root() / "restore-pending.json"


def queue_restore(zip_path: Path) -> Path:
    """Restore *zip_path* the next time Audiotheca starts (for Docker, where the app cannot be stopped from inside)."""
    zip_path = zip_path.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        if "backup_manifest.json" not in zf.namelist():
            raise BackupError("Not an Audiotheca backup (no backup_manifest.json)")
    write_json(pending_path(), {"zip": str(zip_path), "queued_at": datetime.now().isoformat(timespec="seconds")})
    return pending_path()


def apply_pending() -> dict[str, Any] | None:
    """Run a queued restore, if any. Called before the server starts."""
    path = pending_path()
    if not path.is_file():
        return None
    queued = read_json(path, {"zip": ""})
    path.unlink()  # one try only: a broken backup must not stop every start
    return restore_backup(Path(str(queued["zip"])))


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="python -m audiotheca.backups", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("create", help="Write a backup now")
    sub.add_parser("list", help="List backups in the backup folder")
    restore = sub.add_parser("restore", help="Restore a backup (stop the server first, or use --next-start)")
    restore.add_argument("zip", type=Path)
    restore.add_argument("--next-start", action="store_true",
                         help="Restore when Audiotheca next starts instead of now (Docker: then restart the container)")
    sub.add_parser("apply-pending", help="Run a restore queued with --next-start (the Docker image does this on start)")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "create":
            print(json.dumps(create_backup(trigger="command line"), indent=2))
        elif args.cmd == "list":
            print(f"Backup folder: {backup_folder()}")
            for row in list_backups():
                print(f"{row['name']}  {row['size'] / 1_048_576:.1f} MB  {row['created_at']}")
        elif args.cmd == "apply-pending":
            result = apply_pending()
            if result:
                print(json.dumps(result, indent=2))
        elif args.next_start:
            queue_restore(args.zip)
            print("The backup will be restored when Audiotheca next starts. Restart it now.")
        else:
            print(json.dumps(restore_backup(args.zip), indent=2))
            print("Restored. Start Audiotheca again.")
    except (BackupError, OSError, ValueError, zipfile.BadZipFile) as exc:
        print(f"Error: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
