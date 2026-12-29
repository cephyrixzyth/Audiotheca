"""Automatic backups of Audiotheca's own data.

A backup is one zip of the data folder (``dedupe_reports``): accounts and sign-in
data, settings, schedules, library marks, decisions, feedback, ledgers, Studio
projects saved to accounts, job history and scan reports. Installed extensions
and an accounts folder kept elsewhere (``AUDIOTHECA_ACCOUNTS_DIR``) go in too.
This can include embedded project audio and original media kept for UCS undo.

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
import stat
import tempfile
import threading
import zipfile
import zlib
from contextlib import ExitStack, closing
from datetime import datetime
from pathlib import Path
from typing import Any

from api.paths import report_dir, workspace_root
from audiotheca.local_storage import locked, read_json, write_json
from audiotheca.scheduler import next_run, parse_cron

FORMAT_VERSION = 2
MANIFEST = "backup_manifest.json"
MARKS = "library_marks.sqlite3"
COMPONENTS = {"dedupe_reports", "accounts", "extensions", "marks"}
BACKUP_ERRORS = (OSError, ValueError, RuntimeError, sqlite3.Error, zipfile.BadZipFile, EOFError, zlib.error)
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
    "last_components": [],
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


def _check_folder(raw: str, roots: dict[str, Path] | None = None) -> str:
    raw = raw.strip()
    if not raw:
        return ""
    path = Path(raw)
    if not path.is_absolute():
        raise ValueError("Backup folder must be a full path, for example /backups or D:\\Backups")
    resolved = path.resolve()
    for key, root in (roots or _locations()).items():
        if resolved == root or root in resolved.parents:
            label = "the data folder" if key == "dedupe_reports" else key
            raise ValueError(f"Backup folder cannot be inside {label}")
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
        if result["outcome"] == "ok":
            settings["last_components"] = [name for name, stats in result["components"].items() if stats["files"]]
        write_json(settings_path(), settings)
    from audiotheca import events

    events.emit("backup.finished", {k: result.get(k) for k in ("outcome", "trigger", "name", "size", "files", "detail")})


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
        if not NAME_RE.match(entry.name) or entry.is_symlink() or not entry.is_file():
            continue
        stat = entry.stat()
        rows.append({
            "name": entry.name,
            "size": stat.st_size,
            "created_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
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
        "next_run": nxt.astimezone().isoformat(timespec="minutes") if nxt else None,
        "backups": list_backups(folder),
        "server_zone": datetime.now().astimezone().tzname(),
        "deployment": os.getenv("AUDIOTHECA_DEPLOYMENT", "local"),
        "last_restore": read_json(workspace_root() / "restore-result.json") or None,
        "last_verification": read_json(folder / ".last-verification.json") or None,
    }


def backup_path(name: str) -> Path:
    """The file for a listed backup name; refuses anything that is not one."""
    if not NAME_RE.match(name or ""):
        raise BackupError("Not a backup name")
    path = backup_folder() / name
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError(name)
    return path


def delete_backup(name: str) -> None:
    backup_path(name).unlink()


# ── Making a backup ─────────────────────────────────────────────────────────


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _locations() -> dict[str, Path]:
    from api.accounts import accounts_dir
    from api.library_marks import db_path
    from audiotheca.extensions import extensions_dir

    roots = {"dedupe_reports": report_dir(), "accounts": accounts_dir(),
             "extensions": extensions_dir(), "marks": db_path()}
    targets = {key: path.resolve() for key, path in roots.items()}
    home = workspace_root().resolve()
    for key, target in targets.items():
        if (list(targets.values()).count(target) > 1 or target == target.parent
                or target in home.parents or target == home
                or (key != "dedupe_reports" and target in targets["dedupe_reports"].parents)):
            raise BackupError(f"Conflicting {key} path: {target}. Check account, extension and marks locations.")
        try:
            mode = target.stat().st_mode
        except FileNotFoundError:
            continue
        if not (stat.S_ISREG(mode) if key == "marks" else stat.S_ISDIR(mode)):
            raise BackupError(f"Invalid {key} path: {target}")
    return targets


def _check_db(path: Path, name: str) -> None:
    # immutable avoids opening or creating a WAL beside the private copy.
    try:
        with closing(sqlite3.connect(path.as_uri() + "?immutable=1", uri=True)) as conn:
            if not path.stat().st_size or conn.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise BackupError(f"SQLite check failed: {name}")
    except sqlite3.Error as exc:
        raise BackupError(f"SQLite check failed for {name}: {exc}") from exc


def _add_sqlite(zf: zipfile.ZipFile, path: Path, arcname: str, scratch: Path) -> None:
    if not path.stat().st_size:
        raise BackupError(f"Empty SQLite database: {arcname}")
    copy = scratch / "db.sqlite3"
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=30.0)) as src, \
                closing(sqlite3.connect(copy)) as dst:
            src.backup(dst)
        _check_db(copy, arcname)
        zf.write(copy, arcname)
    except sqlite3.Error as exc:
        raise BackupError(f"Cannot back up {arcname}: {exc}") from exc
    finally:
        copy.unlink(missing_ok=True)


def _walk_error(exc: OSError) -> None:
    raise BackupError(f"Cannot read backup directory: {exc}") from exc


def _stats(sources: list[str]) -> dict[str, dict[str, int]]:
    return {name: {"files": 0, "bytes": 0} for name in sources}


def _write_zip(target: Path, roots: dict[str, Path]) -> dict[str, Any]:
    sources = []
    for component, path in roots.items():
        try:
            path.stat()
        except FileNotFoundError:
            if component == "dedupe_reports":
                raise BackupError(f"Missing data folder: {path}") from None
            continue
        sources.append(component)
    components = _stats(sources)
    with tempfile.TemporaryDirectory(prefix="audiotheca-backup-") as tmp, \
            zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
        def add(component: str, path: Path, name: str) -> None:
            if component == "marks" or name.lower().endswith(SQLITE_SUFFIXES):
                _add_sqlite(zf, path, name, Path(tmp))
            else:
                zf.write(path, name)
            components[component]["files"] += 1
            components[component]["bytes"] += zf.getinfo(name).file_size

        for component in sources:
            folder = roots[component]
            if component == "marks":
                add(component, folder, f"marks/{MARKS}")
                continue
            for dirpath, dirnames, filenames in os.walk(folder, onerror=_walk_error):
                current = Path(dirpath)
                dirnames[:] = sorted(
                    d for d in dirnames
                    if d not in SKIP_DIRS and current / d not in roots.values()
                    and not (current / d).is_symlink()
                )
                for filename in sorted(filenames):
                    path = current / filename
                    if path == roots["marks"] or filename.endswith(SKIP_SUFFIXES) or path.is_symlink():
                        continue
                    add(component, path, f"{component}/{path.relative_to(folder).as_posix()}")
        manifest = {
            "format": FORMAT_VERSION,
            "created_at": _now(),
            "files": len(zf.infolist()),
            "skipped": [],
            "sources": sources,
            "components": components,
        }
        zf.writestr(MANIFEST, json.dumps(manifest, indent=2))
    return manifest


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
    started = datetime.now().astimezone()
    try:
        settings = load_settings()
        folder = backup_folder(settings)
        try:
            roots = _locations()
            _check_folder(str(folder), roots)
            folder.mkdir(parents=True, exist_ok=True)
            name = _new_name(folder, started)
            fd, tmp = tempfile.mkstemp(dir=folder, suffix=".partial")
            partial = Path(tmp)
            os.close(fd)
            try:
                counts = _write_zip(partial, roots)
                # A previously populated external store disappearing can mean a missing mount.
                for component in ("accounts", "marks"):
                    if (component in settings["last_components"]
                            and not counts["components"].get(component, {}).get("files")):
                        raise BackupError(f"Missing {component} data at {roots[component]}. Check storage mounts.")
                with zipfile.ZipFile(partial) as zf:
                    manifest, _, _ = _inspect(zf)
                    if manifest != counts or zf.testzip() is not None:
                        raise BackupError("ZIP verification failed before publication")
                with partial.open("r+b") as handle:
                    os.fsync(handle.fileno())
                os.chmod(partial, 0o600)
                os.replace(partial, folder / name)
            except BaseException:
                partial.unlink(missing_ok=True)
                raise
        except BACKUP_ERRORS as exc:
            result = {"at": started.isoformat(timespec="seconds"), "outcome": "error", "trigger": trigger,
                      "detail": f"Backup failed: {exc} (destination: {folder})"[:1000]}
            try:
                _record(result)
            except OSError:
                pass  # A full appdata volume must not suppress failure notifications.
            raise BackupError(result["detail"]) from exc
        size = (folder / name).stat().st_size
        removed = _prune(folder, int(settings.get("keep") or DEFAULTS["keep"]))
        detail = f"{counts['files']} files"
        result = {"at": started.isoformat(timespec="seconds"), "outcome": "ok", "trigger": trigger,
                  "name": name, "size": size, "files": counts["files"], "removed": removed, "components": counts["components"],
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


def _reserved(part: str) -> bool:
    if hasattr(os.path, "isreserved"):
        return os.path.isreserved(part)
    return Path(part).is_reserved()  # Python 3.11 and 3.12


def _inspect(zf: zipfile.ZipFile) -> tuple[dict, dict, list[tuple[zipfile.ZipInfo, str, Path]]]:
    """Check all names and counts before touching a destination. Normalize v1's nested accounts and marks."""
    if zf.namelist().count(MANIFEST) != 1:
        raise BackupError("Expected one backup_manifest.json")
    manifest = json.loads(zf.read(MANIFEST))
    if not isinstance(manifest, dict) or type(manifest.get("format")) is not int or manifest["format"] not in (1, FORMAT_VERSION):
        raise BackupError("Unsupported backup format")
    sources = manifest.get("sources")
    if (not isinstance(sources, list) or "dedupe_reports" not in sources
            or any(not isinstance(key, str) or key not in COMPONENTS for key in sources)
            or len(set(sources)) != len(sources)):
        raise BackupError("Unknown, missing or duplicate backup component. Check the manifest and destination layout.")
    if manifest.get("skipped") or type(manifest.get("files")) is not int or manifest["files"] != len(zf.infolist()) - 1:
        raise BackupError("Incomplete backup: skipped files or file count mismatch")

    members = []
    seen = set()
    stats = _stats(sources)
    for info in zf.infolist():
        if info.filename == MANIFEST:
            continue
        parts = info.filename.split("/")
        if (len(parts) < 2 or parts[0] not in sources or "\\" in info.filename or ":" in info.filename
                or info.orig_filename != info.filename or any(part in ("", ".", "..") for part in parts)
                or stat.S_IFMT(info.external_attr >> 16) not in (0, stat.S_IFREG)
                or (os.name == "nt" and any(part.endswith((" ", ".")) or _reserved(part) for part in parts))):
            raise BackupError(f"Unsafe or undeclared path in backup: {info.filename}")
        component, *relative = parts
        if manifest["format"] == 1:
            if component == "dedupe_reports" and relative[0] == "accounts" and len(relative) > 1:
                component = "accounts"
                relative = relative[1:]
                stats.setdefault(component, {"files": 0, "bytes": 0})
            if component == "accounts" and relative == [MARKS]:
                component = "marks"
        if component == "marks" and relative != [MARKS]:
            raise BackupError("Expected a single library marks database")
        rel = Path(*relative)
        if (component, rel) in seen:
            raise BackupError(f"Duplicate file in backup: {info.filename}")
        seen.add((component, rel))
        counts = stats.setdefault(component, {"files": 0, "bytes": 0})
        counts["files"] += 1
        counts["bytes"] += info.file_size
        members.append((info, component, rel))
    if "marks" in stats and stats["marks"]["files"] != 1:
        raise BackupError("Missing library marks database")
    if manifest["format"] == FORMAT_VERSION and stats != manifest.get("components"):
        raise BackupError("Manifest component sizes or counts do not match the backup")
    return manifest, stats, members


def _prepare(zip_path: Path, stack: ExitStack, *, rehearsal: bool) -> tuple[dict, dict[Path, Path]]:
    """Group nested components under one swap. Stage independent targets on their own volumes."""
    targets = _locations()
    with zipfile.ZipFile(zip_path) as zf:
        manifest, stats, members = _inspect(zf)
        locations = {key: targets[key] for key in stats}
        roots = {path for path in locations.values() if not any(parent in locations.values() for parent in path.parents)}
        stages = {}
        for target in sorted(roots):
            parent = None if rehearsal else target.parent
            if parent:
                parent.mkdir(parents=True, exist_ok=True)
            temp = stack.enter_context(tempfile.TemporaryDirectory(dir=parent, prefix=".audiotheca-restore-"))
            stages[target] = Path(temp) / "payload"

        def staged(path: Path) -> Path:
            root = next(r for r in roots if path.is_relative_to(r))
            return stages[root] / path.relative_to(root)

        for key, target in locations.items():
            if key != "marks":
                staged(target).mkdir(parents=True, exist_ok=True)

        checked = 0
        for info, component, rel in members:
            target = locations[component]
            dest = target if component == "marks" else target / rel
            if any(key != component and other.is_relative_to(target) and dest.is_relative_to(other)
                   for key, other in targets.items()):
                raise BackupError(f"Cannot map {info.filename} to {dest}: overlaps another component. Check storage settings.")
            out = staged(dest)
            out.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, out.open("xb") as handle:
                shutil.copyfileobj(src, handle, length=1024 * 1024)
                if not rehearsal:
                    handle.flush()
                    os.fsync(handle.fileno())
            if out.stat().st_size != info.file_size:
                raise BackupError(f"Truncated file: {info.filename}")
            if component == "marks" or info.filename.lower().endswith(SQLITE_SUFFIXES):
                _check_db(out, info.filename)
                checked += 1

    return {"manifest_complete": True, "created_at": manifest.get("created_at"), "files": len(members),
            "components": stats, "sqlite_checked": checked,
            "destinations": {key: str(value) for key, value in locations.items()}}, stages


def verify_backup(zip_path: Path) -> dict[str, Any]:
    """Rehearse offline in private temporary storage. Never create or write to a live component."""
    with ExitStack() as stack:
        result, _ = _prepare(zip_path, stack, rehearsal=True)
    result.update(name=zip_path.name, at=_now())
    if zip_path.parent.resolve() == backup_folder().resolve():
        write_json(zip_path.parent / ".last-verification.json", result)
    return result


def _journal() -> Path:
    return workspace_root() / "restore-in-progress.json"


def _guard_restore() -> None:
    # A killed process or an unsuccessful rollback must never be followed by a normal startup.
    try:
        _journal().stat()
    except FileNotFoundError:
        return
    else:
        raise BackupError(f"Incomplete restore. Recover the original paths listed in {_journal()} before removing it.")


def _install(stages: dict[Path, Path]) -> dict[str, str]:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    aside: dict[Path, Path] = {}
    installed: list[Path] = []
    moved: list[Path] = []
    for target in stages:
        # A standalone marks DB may still have a WAL from the previous database.
        candidates = [target]
        if stages[target].is_file():
            candidates.extend(Path(str(target) + suffix) for suffix in ("-wal", "-shm", "-journal"))
        for path in candidates:
            if path.exists():
                aside[path] = target.with_name(f"{target.name}.before-restore-{stamp}{str(path)[len(str(target)):]}")
                if aside[path].exists():
                    raise BackupError(f"Recovery path already exists: {aside[path]}")
    original_paths = {str(path): str(recovery) for path, recovery in aside.items()}
    write_json(_journal(), {"moved_aside": original_paths, "targets": list(map(str, stages)), "at": _now()})
    try:
        for path, recovery in aside.items():
            path.rename(recovery)
            moved.append(path)
        for target, temp in stages.items():
            temp.rename(target)
            installed.append(target)
    except BaseException as exc:
        errors = []
        for target in reversed(installed):
            try:
                target.rename(stages[target])
            except OSError as rollback:
                errors.append(str(rollback))
        for path in reversed(moved):
            try:
                if path.exists():
                    raise BackupError(f"Cannot safely roll back over {path}")
                aside[path].rename(path)
            except (OSError, BackupError) as rollback:
                errors.append(str(rollback))
        if errors:
            raise BackupError(f"Restore rollback incomplete. See {_journal()}: {errors}") from exc
        _journal().unlink()
        raise
    _journal().unlink()
    return original_paths


def _restore(zip_path: Path) -> dict[str, Any]:
    """Validate every component first. Roll back every prior swap if a later one fails."""
    _guard_restore()
    with ExitStack() as stack:
        result, stages = _prepare(zip_path, stack, rehearsal=False)
        moved = _install(stages)
    return {**result, "restored_from": str(zip_path), "moved_aside": moved}


def restore_backup(zip_path: Path) -> dict[str, Any]:
    with locked(workspace_root() / "restore.lock"):
        return _restore(zip_path)


def pending_path() -> Path:
    return workspace_root() / "restore-pending.json"


def queue_restore(zip_path: Path) -> Path:
    """Preflight the archive now. Repeat all checks including payload CRCs before startup."""
    zip_path = zip_path.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        _inspect(zf)
    with locked(workspace_root() / "restore.lock"):
        write_json(pending_path(), {"zip": str(zip_path), "queued_at": _now()})
    return pending_path()


def apply_pending() -> dict[str, Any] | None:
    """Never launch into a failed or interrupted restore. Keep failures queued until corrected or cancelled."""
    with locked(workspace_root() / "restore.lock"):
        _guard_restore()
        path = pending_path()
        try:
            path.stat()
        except FileNotFoundError:
            return None
        queued = read_json(path, {"zip": ""})
        outcome = workspace_root() / "restore-result.json"
        try:
            if not isinstance(queued["zip"], str) or not queued["zip"]:
                raise BackupError(f"Invalid restore request: {path}")
            result = _restore(Path(queued["zip"]))
        except BACKUP_ERRORS as exc:
            write_json(outcome, {"at": _now(), "outcome": "error", "restored_from": str(queued["zip"]), "detail": str(exc)})
            raise
        result.update(at=_now(), outcome="ok")
        write_json(outcome, result)
        path.unlink()
        return result


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="python -m audiotheca.backups", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("create", help="Write a backup now")
    sub.add_parser("list", help="List backups in the backup folder")
    verify = sub.add_parser("verify", help="Rehearse a restore in temporary storage and check each SQLite database")
    verify.add_argument("zip", type=Path)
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
        elif args.cmd == "verify":
            print(json.dumps(verify_backup(args.zip), indent=2))
        elif args.next_start:
            queue_restore(args.zip)
            print("The backup will be restored when Audiotheca next starts. Restart it now.")
        else:
            print(json.dumps(restore_backup(args.zip), indent=2))
            print("Restored. Start Audiotheca again.")
    except BACKUP_ERRORS as exc:
        print(f"Error: {exc}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
