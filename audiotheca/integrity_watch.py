"""Bit-rot watch: remember a checksum for every library file and re-check them on a schedule.

Disks and NAS volumes can change a file's bytes without anyone editing it (a
failing sector, a bad cable, a RAID rebuild gone wrong). Nothing notices until
the file is played. This module:

1. **Baselines** each file: SHA-256, MD5 and CRC32 in one read, plus its size
   and modification time.
2. **Verifies** later: a file whose size and modification time are unchanged
   but whose checksum differs has changed *silently* and is reported as
   corrupt. A file with a new modification time was edited, so its new
   checksum is accepted (or flagged, if you turn that off). Missing files are
   reported, and a missing file whose checksum turns up at a new path is
   reported as moved instead.
3. Also checks the MD5 that some tools store inside a WAV file (an ``MD5 ``
   chunk holding the MD5 of the audio data).
4. Can spread a big library over several nights: give a GB budget per run and
   each run checks the files that were verified longest ago.
5. Exports checksum files (``sha256sum``, ``md5sum`` or SFV) and verifies
   existing ``.sha256`` / ``.sha1`` / ``.md5`` / ``.sfv`` files.

Files are only ever read. The checksum database lives in the reports folder,
so it is part of the app's own backups.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
import struct
import threading
import time
import uuid
import zlib
from collections.abc import Iterator
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any

from audiotheca.local_storage import locked, read_json, write_json
from audiotheca.scheduler import next_run, parse_cron

READ_SIZE = 1 << 20
SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini", ".localized"}
SKIP_DIRS = {"@eaDir", "#recycle", ".Trash", ".Trashes", "$RECYCLE.BIN", "System Volume Information", ".git",
             "#snapshot", ".snapshots", "lost+found", "__pycache__"}
SKIP_SUFFIXES = (".tmp", ".part", ".partial", ".crdownload", ".lock")
DEFAULTS: dict[str, Any] = {
    "enabled": False,
    "cron": "0 4 * * 0",
    "roots": [],
    "notify": True,
    "accept_edits": True,
    "max_gb_per_run": 0,
    "throttle_mb_s": 0,
    "audio_only": False,
    "embedded": True,
    "last_run": None,
}
ALGOS = {"sha256": "sha256", "md5": "md5", "sfv": "crc32"}

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}
_run_lock = threading.Lock()


class IntegrityError(Exception):
    pass


# --------------------------------------------------------------------------- storage


def _home() -> Path:
    from api.paths import report_dir

    return report_dir()


def db_path() -> Path:
    return _home() / "integrity.sqlite3"


def settings_path() -> Path:
    return _home() / "integrity_settings.json"


def _connect() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, root TEXT, size INTEGER, mtime_ns INTEGER,
            sha256 TEXT, md5 TEXT, crc32 TEXT, first_seen REAL, last_verified REAL, state TEXT, detail TEXT);
        CREATE INDEX IF NOT EXISTS files_root ON files(root);
        CREATE INDEX IF NOT EXISTS files_sha ON files(sha256);
        CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, root TEXT, trigger TEXT, started REAL, finished REAL,
            status TEXT, walked INTEGER, hashed INTEGER, bytes INTEGER, new INTEGER, verified INTEGER,
            edited INTEGER, corrupt INTEGER, missing INTEGER, moved INTEGER, error TEXT);
        CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, path TEXT,
            kind TEXT, detail TEXT, at REAL, resolved REAL);
        CREATE INDEX IF NOT EXISTS events_open ON events(resolved, kind);
        """
    )
    return conn


def load_settings() -> dict[str, Any]:
    return read_json(settings_path(), DEFAULTS, known_only=True)


def save_settings(payload: dict[str, Any]) -> dict[str, Any]:
    with locked(settings_path().with_suffix(".lock")):
        settings = load_settings()
        for key in ("enabled", "notify", "accept_edits", "audio_only", "embedded"):
            if key in payload:
                settings[key] = bool(payload[key])
        if "cron" in payload:
            cron = str(payload.get("cron") or "").strip() or DEFAULTS["cron"]
            parse_cron(cron)
            settings["cron"] = cron
        if "roots" in payload:
            roots = payload.get("roots") or []
            if not isinstance(roots, list):
                raise ValueError("roots must be a list of folders")
            settings["roots"] = [str(r).strip() for r in roots if str(r).strip()][:50]
        for key, top in (("max_gb_per_run", 100_000), ("throttle_mb_s", 10_000)):
            if key in payload:
                try:
                    value = float(payload[key] or 0)
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"{key} must be a number") from exc
                if not 0 <= value <= top:
                    raise ValueError(f"{key} must be between 0 and {top}")
                settings[key] = value
        write_json(settings_path(), settings)
    return settings


def next_check(settings: dict[str, Any] | None = None, now: datetime | None = None) -> datetime | None:
    settings = settings if settings is not None else load_settings()
    if not settings.get("enabled"):
        return None
    try:
        return next_run(settings["cron"], now or datetime.now())
    except ValueError:
        return None


def is_due(window_start: datetime, now: datetime) -> bool:
    nxt = next_check(now=window_start)
    return nxt is not None and nxt <= now


# --------------------------------------------------------------------------- hashing


def _wav_md5_chunk(path: Path) -> tuple[str, int, int] | None:
    """(stored md5, data offset, data length) when a WAV carries an ``MD5 `` chunk."""
    if path.suffix.lower() not in {".wav", ".wave", ".bwf"}:
        return None
    try:
        size = path.stat().st_size
        with path.open("rb") as stream:
            head = stream.read(12)
            if head[:4] != b"RIFF" or head[8:12] != b"WAVE":
                return None
            offset, stored, data = 12, None, None
            while offset + 8 <= size:
                stream.seek(offset)
                chunk = stream.read(8)
                if len(chunk) < 8:
                    break
                cid, length = chunk[:4], struct.unpack("<I", chunk[4:8])[0]
                if cid == b"MD5 " and length == 16:
                    stored = stream.read(16).hex()
                elif cid == b"data":
                    data = (offset + 8, min(length, size - offset - 8))
                offset += 8 + length + (length & 1)
            if stored and data:
                return stored, data[0], data[1]
    except OSError:
        return None
    return None


def hash_file(path: Path, *, throttle_mb_s: float = 0, embedded: bool = True,
              cancelled: Any = None) -> dict[str, Any]:
    sha = hashlib.sha256()
    md5 = hashlib.md5()  # noqa: S324 - md5sum-compatible export, not security
    crc = 0
    chunk_info = _wav_md5_chunk(path) if embedded else None
    data_md5 = hashlib.md5() if chunk_info else None  # noqa: S324
    pos = 0
    started = time.monotonic()
    with path.open("rb") as stream:
        while True:
            block = stream.read(READ_SIZE)
            if not block:
                break
            sha.update(block)
            md5.update(block)
            crc = zlib.crc32(block, crc)
            if data_md5 is not None and chunk_info:
                lo, hi = chunk_info[1], chunk_info[1] + chunk_info[2]
                a, b = max(pos, lo), min(pos + len(block), hi)
                if a < b:
                    data_md5.update(block[a - pos:b - pos])
            pos += len(block)
            if throttle_mb_s:
                ahead = pos / (throttle_mb_s * 1e6) - (time.monotonic() - started)
                if ahead > 0:
                    time.sleep(min(ahead, 1.0))
            if cancelled and cancelled():
                raise IntegrityError("stopped")
    out: dict[str, Any] = {"sha256": sha.hexdigest(), "md5": md5.hexdigest(), "crc32": f"{crc & 0xFFFFFFFF:08x}",
                           "bytes": pos}
    if data_md5 is not None and chunk_info:
        # Tools differ on byte order when they store the digest, so accept either.
        got = data_md5.hexdigest()
        out["embedded_ok"] = chunk_info[0] in {got, bytes.fromhex(got)[::-1].hex()}
    return out


def walk(root: Path, *, audio_only: bool = False) -> Iterator[Path]:
    from audiotheca.audio_decode import AUDIO_CHECK_EXTS

    for base, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith(".integrity"))
        for name in sorted(files):
            if name in SKIP_NAMES or name.startswith("._") or name.lower().endswith(SKIP_SUFFIXES):
                continue
            item = Path(base) / name
            if audio_only and item.suffix.lower() not in AUDIO_CHECK_EXTS:
                continue
            yield item


# --------------------------------------------------------------------------- verification run


def _event(conn: sqlite3.Connection, run_id: str, path: str, kind: str, detail: str) -> None:
    conn.execute("UPDATE events SET resolved = ? WHERE path = ? AND resolved IS NULL", (time.time(), path))
    conn.execute("INSERT INTO events (run_id, path, kind, detail, at) VALUES (?,?,?,?,?)",
                 (run_id, path, kind, detail, time.time()))


def _under_clause(root: str) -> tuple[str, tuple[str, str]]:
    base = root.rstrip("/\\")
    sep = "\\" if "\\" in base and "/" not in base else "/"
    like = base.replace("!", "!!").replace("%", "!%").replace("_", "!_") + sep + "%"
    return "(path = ? OR path LIKE ? ESCAPE '!')", (base, like)


def run_check(root: Path, *, settings: dict[str, Any] | None = None, trigger: str = "manual",
              job: dict[str, Any] | None = None) -> dict[str, Any]:
    """Baseline new files and verify known ones under ``root``. Returns the run summary."""
    settings = {**DEFAULTS, **(settings or load_settings())}
    run_id = uuid.uuid4().hex[:12]
    stats = {"walked": 0, "hashed": 0, "bytes": 0, "new": 0, "verified": 0, "edited": 0, "corrupt": 0,
             "missing": 0, "moved": 0}
    budget = float(settings.get("max_gb_per_run") or 0) * 1e9
    throttle = float(settings.get("throttle_mb_s") or 0)
    embedded = bool(settings.get("embedded", True))
    accept_edits = bool(settings.get("accept_edits", True))
    started = time.time()

    def cancelled() -> bool:
        if job is None:
            return False
        with _lock:
            return bool(job.get("cancel"))

    def progress(**values: Any) -> None:
        if job is not None:
            with _lock:
                job.update(values)
                job["stats"] = dict(stats)

    status, error = "done", None
    root_key = str(root)
    with closing(_connect()) as conn:
        conn.execute("INSERT INTO runs (id, root, trigger, started, status) VALUES (?,?,?,?,?)",
                     (run_id, root_key, trigger, started, "running"))
        conn.commit()
        try:
            clause, args = _under_clause(root_key)
            known = {row[0]: row for row in conn.execute(
                f"SELECT path, size, mtime_ns, sha256, last_verified, state FROM files WHERE {clause}", args)}  # noqa: S608
            seen: set[str] = set()
            to_verify: list[tuple[float, Path, int]] = []
            new_files: list[tuple[Path, os.stat_result]] = []
            for item in walk(root, audio_only=bool(settings.get("audio_only"))):
                if cancelled():
                    raise IntegrityError("stopped")
                key = str(item)
                try:
                    st = item.stat()
                except OSError:
                    continue
                seen.add(key)
                stats["walked"] += 1
                if stats["walked"] % 500 == 0:
                    progress(phase="listing", current=key)
                row = known.get(key)
                if row is None:
                    new_files.append((item, st))
                elif row[1] != st.st_size or row[2] != st.st_mtime_ns:
                    # Edited (new size or time): re-baseline or flag, never call it rot.
                    try:
                        digest = hash_file(item, throttle_mb_s=throttle, embedded=embedded, cancelled=cancelled)
                    except OSError as exc:
                        _event(conn, run_id, key, "unreadable", str(exc))
                        continue
                    stats["hashed"] += 1
                    stats["bytes"] += digest["bytes"]
                    if digest["sha256"] == row[3]:
                        conn.execute("UPDATE files SET size=?, mtime_ns=?, last_verified=? WHERE path=?",
                                     (st.st_size, st.st_mtime_ns, time.time(), key))
                    elif accept_edits:
                        stats["edited"] += 1
                        conn.execute("UPDATE files SET size=?, mtime_ns=?, sha256=?, md5=?, crc32=?, last_verified=?, "
                                     "state='ok', detail=NULL WHERE path=?",
                                     (st.st_size, st.st_mtime_ns, digest["sha256"], digest["md5"], digest["crc32"],
                                      time.time(), key))
                        _event(conn, run_id, key, "edited", "Edited since the last check; new checksum saved")
                    else:
                        stats["edited"] += 1
                        conn.execute("UPDATE files SET state='changed', detail=? WHERE path=?",
                                     ("Edited since the baseline", key))
                        _event(conn, run_id, key, "changed", "Edited since the baseline (accept it to keep the new version)")
                else:
                    to_verify.append((row[4] or 0.0, item, st.st_size))
            # New files: look for a missing twin first (a move), then baseline.
            missing_keys = [k for k in known if k not in seen]
            missing_by_sha: dict[str, str] = {}
            for key in missing_keys:
                sha = known[key][3]
                if sha:
                    missing_by_sha.setdefault(sha, key)
            for item, st in new_files:
                if cancelled():
                    raise IntegrityError("stopped")
                progress(phase="baselining", current=str(item))
                try:
                    digest = hash_file(item, throttle_mb_s=throttle, embedded=embedded, cancelled=cancelled)
                except OSError as exc:
                    _event(conn, run_id, str(item), "unreadable", str(exc))
                    continue
                stats["hashed"] += 1
                stats["bytes"] += digest["bytes"]
                old = missing_by_sha.pop(digest["sha256"], None)
                now = time.time()
                conn.execute("INSERT OR REPLACE INTO files VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                             (str(item), root_key, st.st_size, st.st_mtime_ns, digest["sha256"], digest["md5"],
                              digest["crc32"], now, now, "ok", None))
                if old:
                    stats["moved"] += 1
                    conn.execute("DELETE FROM files WHERE path = ?", (old,))
                    missing_keys.remove(old)
                    _event(conn, run_id, str(item), "moved", f"Moved from {old}")
                    conn.execute("UPDATE events SET resolved=? WHERE path=? AND resolved IS NULL", (now, old))
                else:
                    stats["new"] += 1
                if digest.get("embedded_ok") is False:
                    stats["corrupt"] += 1
                    conn.execute("UPDATE files SET state='corrupt', detail=? WHERE path=?",
                                 ("Audio does not match the MD5 stored inside the file", str(item)))
                    _event(conn, run_id, str(item), "corrupt", "Audio does not match the MD5 stored inside the WAV file")
                if stats["hashed"] % 50 == 0:
                    conn.commit()
            for key in missing_keys:
                stats["missing"] += 1
                if known[key][5] != "missing":
                    conn.execute("UPDATE files SET state='missing', detail=? WHERE path=?", ("Not found", key))
                    _event(conn, run_id, key, "missing", "The file is no longer there")
            conn.commit()
            # Verify unchanged files, oldest check first, within the budget.
            to_verify.sort(key=lambda t: t[0])
            spent = 0
            for _last, item, size in to_verify:
                if budget and spent + size > budget and spent > 0:
                    break
                if cancelled():
                    raise IntegrityError("stopped")
                progress(phase="verifying", current=str(item))
                key = str(item)
                try:
                    digest = hash_file(item, throttle_mb_s=throttle, embedded=embedded, cancelled=cancelled)
                except OSError as exc:
                    _event(conn, run_id, key, "unreadable", str(exc))
                    continue
                spent += digest["bytes"]
                stats["hashed"] += 1
                stats["bytes"] += digest["bytes"]
                stats["verified"] += 1
                if digest["sha256"] != known[key][3]:
                    stats["corrupt"] += 1
                    if known[key][5] != "corrupt":
                        _event(conn, run_id, key, "corrupt",
                               "Its bytes changed but its size and date did not: likely disk or transfer damage")
                    conn.execute("UPDATE files SET state='corrupt', detail=?, last_verified=? WHERE path=?",
                                 ("Checksum changed without an edit", time.time(), key))
                elif digest.get("embedded_ok") is False:
                    stats["corrupt"] += 1
                    conn.execute("UPDATE files SET state='corrupt', detail=?, last_verified=? WHERE path=?",
                                 ("Audio does not match the MD5 stored inside the file", time.time(), key))
                else:
                    conn.execute("UPDATE files SET last_verified=?, state='ok', detail=NULL WHERE path=?",
                                 (time.time(), key))
                if stats["hashed"] % 50 == 0:
                    conn.commit()
            stats["pending"] = max(0, len(to_verify) - stats["verified"])
        except IntegrityError as exc:
            status = "stopped" if str(exc) == "stopped" else "failed"
            error = None if status == "stopped" else str(exc)
        except (OSError, sqlite3.Error) as exc:
            status, error = "failed", str(exc)
        conn.execute(
            "UPDATE runs SET finished=?, status=?, walked=?, hashed=?, bytes=?, new=?, verified=?, edited=?, corrupt=?, "
            "missing=?, moved=?, error=? WHERE id=?",
            (time.time(), status, stats["walked"], stats["hashed"], stats["bytes"], stats["new"], stats["verified"],
             stats["edited"], stats["corrupt"], stats["missing"], stats["moved"], error, run_id),
        )
        conn.commit()
    return {"run_id": run_id, "root": root_key, "status": status, "error": error, "trigger": trigger,
            "started": started, "finished": time.time(), **stats}


# --------------------------------------------------------------------------- jobs


def start(roots: list[Path], *, trigger: str = "manual", settings: dict[str, Any] | None = None) -> dict[str, Any]:
    if not roots:
        raise IntegrityError("Choose a folder to check")
    if not _run_lock.acquire(blocking=False):
        raise IntegrityError("A checksum run is already going. Wait for it or stop it first.")
    job: dict[str, Any] = {"id": uuid.uuid4().hex[:12], "status": "running", "trigger": trigger,
                           "roots": [str(r) for r in roots], "results": [], "phase": "starting", "current": "",
                           "stats": {}, "started": time.time(), "finished": None, "cancel": False}
    with _lock:
        _jobs[job["id"]] = job
        for old in sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])[:-10]:
            _jobs.pop(old["id"], None)

    def work() -> None:
        try:
            for root in roots:
                result = run_check(root, settings=settings, trigger=trigger, job=job)
                with _lock:
                    job["results"].append(result)
                if result["status"] != "done":
                    break
        finally:
            with _lock:
                job["status"] = "stopped" if job["cancel"] else (
                    "failed" if any(r["status"] == "failed" for r in job["results"]) else "done")
                job["finished"] = time.time()
            _run_lock.release()
            _after_run(job)

    if os.environ.get("AUDIOTHECA_INTEGRITY_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"integrity-{job['id']}", daemon=True).start()
    return get_job(job["id"]) or {}


def _after_run(job: dict[str, Any]) -> None:
    totals = {k: sum(int(r.get(k) or 0) for r in job["results"]) for k in ("corrupt", "missing", "moved", "new",
                                                                             "verified", "edited")}
    with locked(settings_path().with_suffix(".lock")):
        settings = load_settings()
        settings["last_run"] = {"at": job["started"], "trigger": job["trigger"], "status": job["status"], **totals}
        write_json(settings_path(), settings)
    if (totals["corrupt"] or totals["missing"]) and load_settings().get("notify", True):
        try:
            from audiotheca import notify

            parts = []
            if totals["corrupt"]:
                parts.append(f"{totals['corrupt']} file{'s' if totals['corrupt'] != 1 else ''} changed without an edit")
            if totals["missing"]:
                parts.append(f"{totals['missing']} missing")
            notify.send("Audiotheca checksum check found problems", ", ".join(parts) + ". Open Library health to see them.",
                        priority="high")
        except Exception:  # noqa: BLE001 - a notifier outage must not hide the run
            pass


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        out = {k: v for k, v in job.items() if k != "cancel"}
        out["results"] = list(job["results"])
        out["stats"] = dict(job.get("stats") or {})
        return out


def running_job() -> dict[str, Any] | None:
    with _lock:
        ids = [j["id"] for j in _jobs.values() if j["status"] == "running"]
    return get_job(ids[0]) if ids else None


def cancel(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if job and job["status"] == "running":
            job["cancel"] = True
    return get_job(job_id)


def scheduled_roots(settings: dict[str, Any]) -> list[Path]:
    from api import security

    raw = settings.get("roots") or []
    if raw:
        return [security.assert_library_path(str(r), must_exist=True, label="checksum folder") for r in raw]
    return [Path(r) for r in security.library_roots() if Path(r).is_dir()]


def scheduled_pass() -> dict[str, Any]:
    settings = load_settings()
    try:
        roots = scheduled_roots(settings)
        job = start(roots, trigger="scheduled", settings=settings)
    except Exception as exc:  # noqa: BLE001 - path validation, busy
        return {"outcome": "skipped", "detail": str(getattr(exc, "detail", None) or exc)}
    return {"outcome": "started", "job_id": job.get("id")}


# --------------------------------------------------------------------------- reports


def summary() -> dict[str, Any]:
    with closing(_connect()) as conn:
        states = dict(conn.execute("SELECT state, COUNT(*) FROM files GROUP BY state").fetchall())
        size = conn.execute("SELECT COALESCE(SUM(size), 0), COUNT(*), MIN(last_verified) FROM files").fetchone()
        roots = [{"root": r, "files": n, "bytes": b, "oldest_check": o} for r, n, b, o in conn.execute(
            "SELECT root, COUNT(*), COALESCE(SUM(size),0), MIN(last_verified) FROM files GROUP BY root ORDER BY root")]
        runs = [dict(zip(("id", "root", "trigger", "started", "finished", "status", "walked", "hashed", "bytes",
                          "new", "verified", "edited", "corrupt", "missing", "moved", "error"), r))
                for r in conn.execute("SELECT * FROM runs ORDER BY started DESC LIMIT 20")]
        open_events = dict(conn.execute(
            "SELECT kind, COUNT(*) FROM events WHERE resolved IS NULL GROUP BY kind").fetchall())
    settings = load_settings()
    nxt = next_check(settings)
    return {"settings": settings, "next_run": nxt.isoformat(timespec="minutes") if nxt else None,
            "files": size[1], "bytes": size[0], "oldest_check": size[2], "states": states, "roots": roots,
            "runs": runs, "open": open_events, "running": running_job()}


def problems(*, kinds: list[str] | None = None, limit: int = 500) -> list[dict[str, Any]]:
    kinds = kinds or ["corrupt", "missing", "changed", "unreadable", "moved", "edited"]
    marks = ",".join("?" * len(kinds))
    with closing(_connect()) as conn:
        rows = conn.execute(
            f"SELECT id, run_id, path, kind, detail, at FROM events WHERE resolved IS NULL AND kind IN ({marks}) "  # noqa: S608
            "ORDER BY CASE kind WHEN 'corrupt' THEN 0 WHEN 'missing' THEN 1 WHEN 'changed' THEN 2 ELSE 3 END, at DESC "
            "LIMIT ?", [*kinds, max(1, min(limit, 5000))]).fetchall()
    return [dict(zip(("id", "run_id", "path", "kind", "detail", "at"), r)) for r in rows]


def resolve(paths: list[str], action: str) -> dict[str, Any]:
    """``accept``: the current bytes are right, save their checksum. ``forget``: stop tracking the file.
    ``dismiss``: hide the notice and keep everything else."""
    if action not in {"accept", "forget", "dismiss"}:
        raise IntegrityError("action must be accept, forget or dismiss")
    done, failed = 0, []
    with closing(_connect()) as conn:
        for raw in paths:
            now = time.time()
            if action == "accept":
                target = Path(raw)
                try:
                    st = target.stat()
                    digest = hash_file(target)
                except OSError as exc:
                    failed.append({"path": raw, "error": str(exc)})
                    continue
                conn.execute("UPDATE files SET size=?, mtime_ns=?, sha256=?, md5=?, crc32=?, last_verified=?, "
                             "state='ok', detail=NULL WHERE path=?",
                             (st.st_size, st.st_mtime_ns, digest["sha256"], digest["md5"], digest["crc32"], now, raw))
            elif action == "forget":
                conn.execute("DELETE FROM files WHERE path=?", (raw,))
            conn.execute("UPDATE events SET resolved=? WHERE path=? AND resolved IS NULL", (now, raw))
            done += 1
        conn.commit()
    return {"done": done, "failed": failed}


def export_manifest(root: Path, algo: str = "sha256") -> str:
    """Checksum file text for files under ``root``, paths relative to it, ready for sha256sum -c / md5sum -c."""
    column = ALGOS.get(algo)
    if not column:
        raise IntegrityError("algo must be sha256, md5 or sfv")
    clause, args = _under_clause(str(root))
    lines = []
    if algo == "sfv":
        lines.append(f"; Generated by Audiotheca on {time.strftime('%Y-%m-%d %H:%M')}")
    with closing(_connect()) as conn:
        for path, digest in conn.execute(f"SELECT path, {column} FROM files WHERE {clause} AND state != 'missing' "  # noqa: S608
                                         "ORDER BY path", args):
            rel = os.path.relpath(path, root).replace("\\", "/")
            lines.append(f"{rel} {digest.upper()}" if algo == "sfv" else f"{digest}  {rel}")
    return "\n".join(lines) + "\n"


def verify_checksum_file(path: Path, *, limit: int = 20_000) -> dict[str, Any]:
    """Check every entry of a .sha256 / .sha1 / .md5 / .sfv file against the files next to it."""
    ext = path.suffix.lower()
    kind = {".sha256": "sha256", ".sha1": "sha1", ".md5": "md5", ".sfv": "crc32"}.get(ext)
    if not kind:
        raise IntegrityError("Choose a .sha256, .sha1, .md5 or .sfv file")
    base = path.parent
    rows, counts = [], {"ok": 0, "mismatch": 0, "missing": 0}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines()[:limit]:
        line = line.strip()
        if not line or line.startswith((";", "#")):
            continue
        if kind == "crc32":
            name, _, expected = line.rpartition(" ")
        else:
            expected, _, name = line.partition(" ")
            name = name.lstrip(" *")
        name = name.strip()
        expected = expected.strip().lower()
        target = (base / name).resolve()
        if base.resolve() not in target.parents:
            continue  # never follow a checksum entry outside its own folder
        if not target.is_file():
            counts["missing"] += 1
            rows.append({"name": name, "status": "missing"})
            continue
        if kind == "crc32":
            got = hash_file(target, embedded=False)["crc32"]
        elif kind == "sha1":
            digest = hashlib.sha1()  # noqa: S324 - matches existing .sha1 files
            with target.open("rb") as stream:
                for block in iter(lambda: stream.read(READ_SIZE), b""):
                    digest.update(block)
            got = digest.hexdigest()
        else:
            got = hash_file(target, embedded=False)[kind]
        status = "ok" if got == expected else "mismatch"
        counts[status] += 1
        if status != "ok":
            rows.append({"name": name, "status": status, "expected": expected, "actual": got})
    return {"file": str(path), "algo": kind, "counts": counts, "problems": rows[:500]}
