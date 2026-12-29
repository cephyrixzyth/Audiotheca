"""Library health checks: decode every file and report damage, QC problems, loudness and fake lossless.

A check reads each audio file once, start to end, and records:

* **Damage**: the decoder stops or complains, the file is shorter than its
  header says, or a FLAC file's audio no longer matches its MD5 signature.
* **QC**: clipped runs, inter-sample overs, DC offset, silence at the start or
  end, long gaps, a silent file, dual mono saved as stereo, one silent channel
  and phase / polarity problems.
* **Loudness**: integrated LUFS, loudness range, true peak, PLR and DR.
* **Source**: a lossless file whose spectrum stops dead like a lossy encode
  (a "fake" lossless), audio upsampled from a lower rate, 16-bit audio padded
  to 24 bits, and lossy files re-encoded at a higher bitrate than their source.

Files are read, never changed. Results live in ``library_health.sqlite3`` in
the reports folder, keyed by path with size and modification time, so a
re-check skips files that have not changed since their last check.
"""

from __future__ import annotations

import csv
import io
import json
import math
import os
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any

from audiotheca import audio_decode
from audiotheca.health_metrics import HAS_SCIPY, HealthMeter

MAX_FILES = 200_000
MAX_JOBS = 10
SEVERITY_ORDER = {"error": 3, "warning": 2, "info": 1, "ok": 0}

DEFAULT_OPTIONS: dict[str, Any] = {
    "decode": True,
    "qc": True,
    "loudness": True,
    "source": True,
    "recheck": False,
    "silence_db": -60.0,
    "long_silence_s": 2.0,
    "edge_silence_s": 2.0,
    "clip_run": 3,
    "dc_offset_db": -50.0,
    "workers": 0,
}

ISSUES: dict[str, dict[str, str]] = {
    "unreadable": {"severity": "error", "label": "Cannot be read", "group": "damage"},
    "decode_error": {"severity": "error", "label": "Decode errors", "group": "damage"},
    "truncated": {"severity": "error", "label": "Cut short", "group": "damage"},
    "md5_mismatch": {"severity": "error", "label": "FLAC checksum mismatch", "group": "damage"},
    "empty": {"severity": "error", "label": "No audio", "group": "damage"},
    "clipping": {"severity": "warning", "label": "Clipping", "group": "qc"},
    "overs": {"severity": "info", "label": "Inter-sample overs", "group": "qc"},
    "dc_offset": {"severity": "warning", "label": "DC offset", "group": "qc"},
    "silent": {"severity": "warning", "label": "Silent file", "group": "qc"},
    "leading_silence": {"severity": "info", "label": "Silence at start", "group": "qc"},
    "trailing_silence": {"severity": "info", "label": "Silence at end", "group": "qc"},
    "silence_gap": {"severity": "info", "label": "Silent gap", "group": "qc"},
    "dual_mono": {"severity": "info", "label": "Mono saved as stereo", "group": "qc"},
    "silent_channel": {"severity": "warning", "label": "One channel silent", "group": "qc"},
    "out_of_phase": {"severity": "warning", "label": "Out of phase", "group": "qc"},
    "polarity": {"severity": "warning", "label": "One channel inverted", "group": "qc"},
    "fake_lossless": {"severity": "warning", "label": "Lossy source (fake lossless)", "group": "source"},
    "upsampled": {"severity": "warning", "label": "Upsampled", "group": "source"},
    "padded_bits": {"severity": "info", "label": "Padded bit depth", "group": "source"},
    "lossy_reencode": {"severity": "info", "label": "Re-encoded lossy", "group": "source"},
}

_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}


class HealthError(Exception):
    pass


# --------------------------------------------------------------------------- store


def db_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "library_health.sqlite3"


def _connect() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS results (path TEXT PRIMARY KEY, folder TEXT NOT NULL, size INTEGER, "
        "mtime_ns INTEGER, checked_at REAL, status TEXT, issues TEXT, metrics TEXT, options TEXT)"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS results_folder ON results(folder)")
    conn.execute("CREATE INDEX IF NOT EXISTS results_status ON results(status)")
    return conn


def _save(rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    with closing(_connect()) as conn, conn:
        conn.executemany(
            "INSERT OR REPLACE INTO results VALUES (?,?,?,?,?,?,?,?,?)",
            [(r["path"], str(Path(r["path"]).parent), r.get("size"), r.get("mtime_ns"), r["checked_at"], r["status"],
              json.dumps(r["issues"]), json.dumps(r["metrics"]), json.dumps(r.get("options") or {})) for r in rows],
        )


def _row(record: tuple) -> dict[str, Any]:
    path, folder, size, mtime_ns, checked_at, status, issues, metrics, options = record
    return {"path": path, "folder": folder, "size": size, "mtime_ns": mtime_ns, "checked_at": checked_at,
            "status": status, "issues": json.loads(issues or "[]"), "metrics": json.loads(metrics or "{}"),
            "options": json.loads(options or "{}")}


def stored(path: str | Path) -> dict[str, Any] | None:
    with closing(_connect()) as conn:
        record = conn.execute("SELECT * FROM results WHERE path = ?", (str(path),)).fetchone()
    return _row(record) if record else None


def _under(folder: str) -> tuple[str, tuple[str, ...]]:
    base = folder.rstrip("/\\")
    sep = "\\" if "\\" in base and "/" not in base else "/"
    like = base.replace("!", "!!").replace("%", "!%").replace("_", "!_") + sep + "%"
    return "(folder = ? OR folder LIKE ? ESCAPE '!')", (base, like)


def query(*, folder: str | None = None, issue: str | None = None, status: str | None = None,
          search: str | None = None, limit: int = 200, offset: int = 0) -> dict[str, Any]:
    where: list[str] = []
    args: list[Any] = []
    if folder:
        clause, params = _under(folder)
        where.append(clause)
        args.extend(params)
    if status:
        where.append("status = ?")
        args.append(status)
    if issue:
        where.append("issues LIKE ?")
        args.append(f'%"code": "{issue}"%')
    if search:
        where.append("path LIKE ?")
        args.append(f"%{search}%")
    sql_where = (" WHERE " + " AND ".join(where)) if where else ""
    with closing(_connect()) as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM results{sql_where}", args).fetchone()[0]  # noqa: S608
        records = conn.execute(
            f"SELECT * FROM results{sql_where} ORDER BY CASE status WHEN 'error' THEN 0 WHEN 'warning' THEN 1 "  # noqa: S608
            "WHEN 'info' THEN 2 ELSE 3 END, path LIMIT ? OFFSET ?",
            [*args, max(1, min(limit, 5000)), max(0, offset)],
        ).fetchall()
        counts = _counts(conn, folder)
    return {"total": total, "rows": [_row(r) for r in records], "counts": counts}


def _counts(conn: sqlite3.Connection, folder: str | None) -> dict[str, Any]:
    where, args = ("", ())
    if folder:
        clause, args = _under(folder)
        where = " WHERE " + clause
    statuses = {k: 0 for k in SEVERITY_ORDER}
    issues: dict[str, int] = {}
    for status, raw in conn.execute(f"SELECT status, issues FROM results{where}", args):  # noqa: S608
        statuses[status] = statuses.get(status, 0) + 1
        for item in json.loads(raw or "[]"):
            issues[item["code"]] = issues.get(item["code"], 0) + 1
    return {"files": sum(statuses.values()), "status": statuses, "issues": issues}


def refresh_identity(path: str | Path) -> None:
    """After a tag-only write, keep the stored result: the audio it measured did not change."""
    target = Path(path)
    try:
        st = target.stat()
    except OSError:
        return
    with closing(_connect()) as conn, conn:
        conn.execute("UPDATE results SET size = ?, mtime_ns = ? WHERE path = ?", (st.st_size, st.st_mtime_ns, str(target)))


def forget(paths: Iterable[str]) -> int:
    with closing(_connect()) as conn, conn:
        return sum(conn.execute("DELETE FROM results WHERE path = ?", (p,)).rowcount for p in paths)


# --------------------------------------------------------------------------- one file


def _issue(code: str, detail: str, **extra: Any) -> dict[str, Any]:
    meta = ISSUES[code]
    return {"code": code, "severity": meta["severity"], "label": meta["label"], "detail": detail, **extra}


def estimate_source_bitrate(cutoff_hz: float) -> str:
    if cutoff_hz <= 11500:
        return "64 kbps or less"
    if cutoff_hz <= 15200:
        return "about 96-112 kbps"
    if cutoff_hz <= 17200:
        return "about 128 kbps"
    if cutoff_hz <= 18000:
        return "about 160 kbps"
    if cutoff_hz <= 19400:
        return "about 192 kbps"
    if cutoff_hz <= 20000:
        return "about 224-256 kbps"
    return "about 256-320 kbps"


def evaluate(decoded: audio_decode.Decoded, metrics: dict[str, Any], options: dict[str, Any],
             *, flac_md5: str | None = None, header_problem: str | None = None) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    if options.get("decode", True):
        if header_problem:
            issues.append(_issue("truncated", header_problem))
        for error in decoded.errors[:3]:
            issues.append(_issue("decode_error", error))
        declared = decoded.declared_seconds
        if declared is None and decoded.declared_frames and decoded.sample_rate:
            declared = decoded.declared_frames / decoded.sample_rate
        got = metrics.get("duration_s") or 0.0
        if declared and declared > 1 and got < declared * 0.98 - 0.5:
            issues.append(_issue("truncated", f"Plays {got:.1f}s of the {declared:.1f}s its header promises",
                                 missing_s=round(declared - got, 2)))
        if flac_md5 and metrics.get("pcm_md5") and flac_md5 != metrics["pcm_md5"] and not decoded.errors:
            issues.append(_issue("md5_mismatch", "The audio no longer matches the checksum stored when the file was made"))
        if not metrics.get("frames"):
            issues.append(_issue("empty", "The file holds no audio frames"))
    if not metrics.get("frames"):
        return issues
    if options.get("qc", True):
        if metrics["clipped_runs"]:
            issues.append(_issue("clipping", f"{metrics['clipped_runs']:,} clipped runs "
                                 f"({metrics['clipped_samples']:,} samples at full scale)", count=metrics["clipped_runs"]))
        tp = metrics.get("true_peak_db")
        if metrics.get("overs") or (tp is not None and tp > 0.0):
            text = f"True peak {tp:+.1f} dBTP" if tp is not None else f"{metrics['overs']:,} samples over full scale"
            issues.append(_issue("overs", text + ", so it may distort when converted to MP3 or AAC"))
        limit = 10 ** (float(options.get("dc_offset_db", -50.0)) / 20)
        worst = max((abs(v) for v in metrics.get("dc_offset") or [0.0]), default=0.0)
        damaged = any(item["severity"] == "error" for item in issues)
        # Over a few seconds, low bass reads as an offset; a damaged file's partial audio says little.
        if worst > limit and not damaged and (metrics.get("duration_s") or 0) >= 3:
            issues.append(_issue("dc_offset", f"DC offset {20 * math.log10(worst):.1f} dBFS"))
        silence = metrics.get("silence") or {}
        if silence.get("silent"):
            issues.append(_issue("silent", "The whole file is below the silence level"))
        else:
            edge = float(options.get("edge_silence_s", 2.0))
            if silence.get("leading_s", 0) >= edge:
                issues.append(_issue("leading_silence", f"{silence['leading_s']:.1f}s of silence at the start"))
            if silence.get("trailing_s", 0) >= edge:
                issues.append(_issue("trailing_silence", f"{silence['trailing_s']:.1f}s of silence at the end"))
            if silence.get("longest_gap_s", 0) >= float(options.get("long_silence_s", 2.0)):
                issues.append(_issue("silence_gap", f"A {silence['longest_gap_s']:.1f}s silent gap inside the file"))
        stereo = metrics.get("stereo")
        if stereo and not silence.get("silent"):
            corr = stereo.get("correlation")
            if stereo.get("silent_channel"):
                issues.append(_issue("silent_channel", f"The {stereo['silent_channel']} channel is silent"))
            elif stereo.get("side_db") is not None and stereo["side_db"] < -60:
                issues.append(_issue("dual_mono", "Both channels are the same; mono would halve the size"))
            elif corr is not None and corr < -0.9:
                issues.append(_issue("polarity", f"The channels cancel (correlation {corr:.2f}): one is inverted"))
            elif corr is not None and corr < -0.3:
                issues.append(_issue("out_of_phase", f"Stereo correlation {corr:.2f}: will sound thin in mono"))
    if options.get("source", True):
        spectrum = metrics.get("spectrum") or {}
        cutoff = spectrum.get("cutoff_hz")
        sharp = (spectrum.get("drop_db") or 0) >= 25 and (spectrum.get("above_cutoff_db") or 0) <= -45
        rate = decoded.sample_rate
        if decoded.lossless and cutoff and sharp:
            if rate >= 88200 and cutoff <= 26500:
                issues.append(_issue("upsampled", f"Nothing above {cutoff / 1000:.1f} kHz: looks like "
                                     f"{'44.1' if cutoff < 23000 else '48'} kHz audio saved at {rate / 1000:g} kHz",
                                     cutoff_hz=cutoff))
            elif cutoff < min(rate / 2, 22050) - 1000 and cutoff < 21000:
                confidence = "high" if cutoff < 19500 else "medium"
                issues.append(_issue("fake_lossless", f"Spectrum stops at {cutoff / 1000:.1f} kHz like a lossy encode "
                                     f"({estimate_source_bitrate(cutoff)} source)", cutoff_hz=cutoff,
                                     confidence=confidence, source=estimate_source_bitrate(cutoff)))
        if not decoded.lossless and cutoff and sharp and (decoded.bitrate or 0) >= 250_000 and cutoff < 17500:
            issues.append(_issue("lossy_reencode", f"{(decoded.bitrate or 0) // 1000} kbps file with the "
                                 f"{cutoff / 1000:.1f} kHz cutoff of a {estimate_source_bitrate(cutoff)} encode",
                                 cutoff_hz=cutoff))
        bits = metrics.get("effective_bits")
        declared_bits = decoded.bits_per_sample
        if bits and declared_bits and declared_bits > 16 and bits <= 16 and not metrics.get("silence", {}).get("silent"):
            issues.append(_issue("padded_bits", f"{declared_bits}-bit file that only uses {bits} bits"))
    return issues


def _flac_md5(path: Path) -> tuple[str | None, int | None]:
    if path.suffix.lower() != ".flac":
        return None, None
    try:
        from mutagen.flac import FLAC  # type: ignore[import-untyped]

        info = FLAC(str(path)).info
    except Exception:  # noqa: BLE001 - mutagen raises many types for damaged headers
        return None, None
    signature = int(getattr(info, "md5_signature", 0) or 0)
    return (f"{signature:032x}" if signature else None), int(getattr(info, "bits_per_sample", 0) or 0) or None


def _tag_length(path: Path) -> float | None:
    try:
        from mutagen import File as MutagenFile  # type: ignore[import-untyped]

        audio = MutagenFile(str(path))
        length = getattr(getattr(audio, "info", None), "length", None)
        return float(length) if length else None
    except Exception:  # noqa: BLE001
        return None


def check_file(path: str | Path, options: dict[str, Any] | None = None) -> dict[str, Any]:
    opts = {**DEFAULT_OPTIONS, **(options or {})}
    target = Path(path)
    started = time.time()
    try:
        st = target.stat()
    except OSError as exc:
        return {"path": str(target), "status": "error", "checked_at": started, "size": None, "mtime_ns": None,
                "issues": [_issue("unreadable", str(exc))], "metrics": {}, "options": opts}
    header_problem = audio_decode.riff_truncation(target) if opts["decode"] else None
    flac_md5, flac_bits = _flac_md5(target) if opts["decode"] else (None, None)
    decoded = audio_decode.open_audio(target)
    metrics: dict[str, Any] = {}
    if decoded.blocks is None:
        issues = [_issue("unreadable", "; ".join(decoded.errors) or "No decoder could open this file")]
        if decoded.decoder == "none":
            issues[0]["severity"] = "info"
            issues[0]["label"] = "Not checked"
    else:
        if decoded.declared_seconds is None and not decoded.declared_frames and not decoded.lossless:
            decoded.declared_seconds = _tag_length(target)
        meter = HealthMeter(
            decoded.sample_rate, decoded.channels, integer=decoded.integer, bits_per_sample=decoded.bits_per_sample,
            md5_bits=flac_bits if flac_md5 and decoded.integer else None, clip_run=int(opts["clip_run"]),
            silence_db=float(opts["silence_db"]), spectrum=bool(opts["source"]),
            loudness=bool(opts["loudness"] or opts["qc"]),
        )
        for block in decoded.blocks:
            meter.feed(block)
        metrics = meter.result()
        issues = evaluate(decoded, metrics, opts, flac_md5=flac_md5, header_problem=header_problem)
    metrics["format"] = decoded.summary()
    metrics["seconds_to_check"] = round(time.time() - started, 2)
    status = "ok"
    for item in issues:
        if SEVERITY_ORDER[item["severity"]] > SEVERITY_ORDER[status]:
            status = item["severity"]
    return {"path": str(target), "size": st.st_size, "mtime_ns": st.st_mtime_ns, "checked_at": started,
            "status": status, "issues": issues, "metrics": metrics,
            "options": {k: opts[k] for k in ("decode", "qc", "loudness", "source")}}


# --------------------------------------------------------------------------- folder walking


def collect(paths: Iterable[Path], *, limit: int = MAX_FILES) -> list[Path]:
    out: list[Path] = []
    seen: set[str] = set()
    for base in paths:
        if base.is_file():
            candidates: Iterable[Path] = [base]
        else:
            candidates = (Path(root) / name for root, _dirs, files in os.walk(base) for name in sorted(files))
        for item in candidates:
            if item.suffix.lower() not in audio_decode.AUDIO_CHECK_EXTS or item.name.startswith("._"):
                continue
            key = str(item)
            if key in seen:
                continue
            seen.add(key)
            out.append(item)
            if len(out) >= limit:
                return out
    return out


def _unchanged(path: Path, record: dict[str, Any] | None, options: dict[str, Any]) -> bool:
    if not record:
        return False
    try:
        st = path.stat()
    except OSError:
        return False
    wanted = {k: bool(options.get(k)) for k in ("decode", "qc", "loudness", "source")}
    had = record.get("options") or {}
    covered = all(had.get(k, False) or not v for k, v in wanted.items())
    return record.get("size") == st.st_size and record.get("mtime_ns") == st.st_mtime_ns and covered


# --------------------------------------------------------------------------- background jobs


def status() -> dict[str, Any]:
    decoders = audio_decode.decoders()
    return {
        "decoders": decoders,
        "loudness": HAS_SCIPY,
        "formats": sorted(audio_decode.AUDIO_CHECK_EXTS),
        "note": None if decoders["ffmpeg"] else
        "M4A/AAC/ALAC, WavPack and APE files need ffmpeg. WAV, AIFF, FLAC, Ogg, Opus and MP3 work without it."
        if decoders["soundfile"] else "Only WAV can be checked here. Install the soundfile package or ffmpeg for more.",
        "issues": ISSUES,
        "defaults": DEFAULT_OPTIONS,
        "running": next((get_job(j) for j in list(_jobs) if _jobs[j]["status"] == "running"), None),
    }


def clean_options(body: dict[str, Any]) -> dict[str, Any]:
    opts = dict(DEFAULT_OPTIONS)
    raw = body.get("options") if isinstance(body.get("options"), dict) else body
    for key, default in DEFAULT_OPTIONS.items():
        if key not in raw:
            continue
        value = raw[key]
        if isinstance(default, bool):
            opts[key] = bool(value)
        else:
            try:
                opts[key] = type(default)(value)
            except (TypeError, ValueError) as exc:
                raise HealthError(f"{key} must be a number") from exc
    opts["clip_run"] = max(1, min(int(opts["clip_run"]), 1000))
    opts["workers"] = max(0, min(int(opts["workers"]), 16))
    if not any(opts[k] for k in ("decode", "qc", "loudness", "source")):
        raise HealthError("Choose at least one check.")
    return opts


def _prune() -> None:
    finished = sorted((j for j in _jobs.values() if j["status"] != "running"), key=lambda j: j["started"])
    while len(_jobs) > MAX_JOBS and finished:
        _jobs.pop(finished.pop(0)["id"], None)


def start(targets: list[Path], options: dict[str, Any], *, label: str = "",
          on_done: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
    with _lock:
        if any(j["status"] == "running" for j in _jobs.values()):
            raise HealthError("A health check is already running. Wait for it or stop it first.")
        job: dict[str, Any] = {
            "id": uuid.uuid4().hex[:12], "status": "collecting", "label": label, "options": options,
            "targets": [str(t) for t in targets[:20]], "total": 0, "done": 0, "skipped": 0,
            "counts": {k: 0 for k in SEVERITY_ORDER}, "problems": [], "started": time.time(), "finished": None,
            "cancel": False, "error": None,
        }
        job["status"] = "running"
        _jobs[job["id"]] = job
        _prune()

    def work() -> None:
        try:
            files = collect(targets)
            with _lock:
                job["total"] = len(files)
            todo = []
            for item in files:
                if not options.get("recheck") and _unchanged(item, stored(item), options):
                    with _lock:
                        job["skipped"] += 1
                        job["done"] += 1
                else:
                    todo.append(item)
            workers = int(options.get("workers") or 0) or max(1, min(4, (os.cpu_count() or 2) - 1))
            batch: list[dict[str, Any]] = []

            def one(item: Path) -> dict[str, Any] | None:
                with _lock:
                    if job["cancel"]:
                        return None
                try:
                    return check_file(item, options)
                except Exception as exc:  # noqa: BLE001 - one bad file must not stop the run
                    return {"path": str(item), "status": "error", "checked_at": time.time(), "size": None,
                            "mtime_ns": None, "issues": [_issue("unreadable", f"Check failed: {exc}")],
                            "metrics": {}, "options": options}

            with ThreadPoolExecutor(max_workers=workers) as pool:
                for result in pool.map(one, todo):
                    if result is None:
                        continue
                    batch.append(result)
                    with _lock:
                        job["done"] += 1
                        job["counts"][result["status"]] += 1
                        if result["status"] in {"error", "warning"} and len(job["problems"]) < 200:
                            job["problems"].append({"path": result["path"], "status": result["status"],
                                                    "issues": [i["label"] for i in result["issues"]]})
                    if len(batch) >= 50:
                        _save(batch)
                        batch = []
            _save(batch)
        except Exception as exc:  # noqa: BLE001
            with _lock:
                job["error"] = str(exc)
        with _lock:
            job["status"] = "stopped" if job["cancel"] else ("failed" if job["error"] else "done")
            job["finished"] = time.time()
        if on_done:
            try:
                on_done(get_job(job["id"]) or {})
            except Exception:  # noqa: BLE001
                pass

    if os.environ.get("AUDIOTHECA_HEALTH_SYNC") == "1":
        work()
    else:
        threading.Thread(target=work, name=f"health-{job['id']}", daemon=True).start()
    return get_job(job["id"]) or {}


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        out = {k: v for k, v in job.items() if k != "cancel"}
        out["problems"] = list(job["problems"])
        out["counts"] = dict(job["counts"])
        return out


def cancel(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if job and job["status"] == "running":
            job["cancel"] = True
    return get_job(job_id)


# --------------------------------------------------------------------------- folder loudness report


def _energy(lufs: float | None) -> float | None:
    return 10 ** ((lufs + 0.691) / 10) if lufs is not None else None


def folder_report(folder: str | None = None, *, recursive: bool = True) -> dict[str, Any]:
    """One row per folder (album): loudness, range, true peak, DR and problem counts."""
    where, args = ("", ())
    if folder:
        clause, args = _under(folder)
        where = " WHERE " + clause
        if not recursive:
            where, args = " WHERE folder = ?", (folder.rstrip("/\\"),)
    groups: dict[str, dict[str, Any]] = {}
    with closing(_connect()) as conn:
        for record in conn.execute(f"SELECT * FROM results{where} ORDER BY folder, path", args):  # noqa: S608
            row = _row(record)
            m = row["metrics"]
            g = groups.setdefault(row["folder"], {
                "folder": row["folder"], "files": 0, "seconds": 0.0, "energy_time": 0.0, "measured_s": 0.0,
                "true_peak_db": None, "sample_peak": 0.0, "dr": [], "lra": [], "lufs": [], "problems": 0,
                "errors": 0, "fake_lossless": 0, "clipping": 0,
            })
            g["files"] += 1
            seconds = float(m.get("duration_s") or 0.0)
            g["seconds"] += seconds
            energy = _energy(m.get("integrated_lufs"))
            if energy is not None and seconds:
                g["energy_time"] += energy * seconds
                g["measured_s"] += seconds
                g["lufs"].append(m["integrated_lufs"])
            tp = m.get("true_peak_db")
            if tp is not None:
                g["true_peak_db"] = tp if g["true_peak_db"] is None else max(g["true_peak_db"], tp)
            g["sample_peak"] = max(g["sample_peak"], float(m.get("sample_peak") or 0.0))
            if m.get("dr") is not None:
                g["dr"].append(m["dr"])
            if m.get("lra") is not None:
                g["lra"].append(m["lra"])
            if row["status"] in {"warning", "error"}:
                g["problems"] += 1
            if row["status"] == "error":
                g["errors"] += 1
            codes = {i["code"] for i in row["issues"]}
            g["fake_lossless"] += int("fake_lossless" in codes or "upsampled" in codes)
            g["clipping"] += int("clipping" in codes)
    rows = []
    for g in groups.values():
        album_lufs = -0.691 + 10 * math.log10(g["energy_time"] / g["measured_s"]) if g["measured_s"] else None
        rows.append({
            "folder": g["folder"], "files": g["files"], "seconds": round(g["seconds"], 1),
            "album_lufs": round(album_lufs, 2) if album_lufs is not None else None,
            "quietest_lufs": min(g["lufs"]) if g["lufs"] else None,
            "loudest_lufs": max(g["lufs"]) if g["lufs"] else None,
            "lra_max": max(g["lra"]) if g["lra"] else None,
            "true_peak_db": g["true_peak_db"],
            "album_peak": round(g["sample_peak"], 6),
            "dr": round(sum(g["dr"]) / len(g["dr"])) if g["dr"] else None,
            "problems": g["problems"], "errors": g["errors"], "fake_lossless": g["fake_lossless"],
            "clipping": g["clipping"],
        })
    rows.sort(key=lambda r: r["folder"].lower())
    return {"folders": rows, "count": len(rows)}


# --------------------------------------------------------------------------- export


EXPORT_COLUMNS = ["path", "status", "issues", "duration_s", "integrated_lufs", "lra", "true_peak_db", "sample_peak_db",
                  "plr_db", "dr", "clipped_runs", "dc_offset", "cutoff_hz", "effective_bits", "codec", "sample_rate",
                  "channels", "checked_at"]


def export(fmt: str = "csv", *, folder: str | None = None, issue: str | None = None) -> tuple[str, str]:
    data = query(folder=folder, issue=issue, limit=5000)["rows"]
    total = query(folder=folder, issue=issue, limit=1)["total"]
    offset = len(data)
    while offset < total:
        more = query(folder=folder, issue=issue, limit=5000, offset=offset)["rows"]
        if not more:
            break
        data.extend(more)
        offset += len(more)
    if fmt == "json":
        return json.dumps({"exported_at": time.time(), "rows": data}, indent=1), "application/json"
    if fmt == "dr":
        return _dr_log(data), "text/plain"
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(EXPORT_COLUMNS)
    for row in data:
        m = row["metrics"]
        fmt_info = m.get("format") or {}
        writer.writerow([
            row["path"], row["status"], "; ".join(f"{i['label']}: {i['detail']}" for i in row["issues"]),
            m.get("duration_s"), m.get("integrated_lufs"), m.get("lra"), m.get("true_peak_db"), m.get("sample_peak_db"),
            m.get("plr_db"), m.get("dr"), m.get("clipped_runs"),
            max((abs(v) for v in m.get("dc_offset") or [0.0]), default=0.0),
            (m.get("spectrum") or {}).get("cutoff_hz"), m.get("effective_bits"), fmt_info.get("codec"),
            fmt_info.get("sample_rate"), fmt_info.get("channels"),
            time.strftime("%Y-%m-%d %H:%M", time.localtime(row["checked_at"])) if row.get("checked_at") else "",
        ])
    return buf.getvalue(), "text/csv"


def _dr_log(rows: list[dict[str, Any]]) -> str:
    """A plain-text dynamic range log per folder, in the familiar DR / Peak / RMS column layout."""
    lines: list[str] = []
    by_folder: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_folder.setdefault(row["folder"], []).append(row)
    for folder, items in sorted(by_folder.items()):
        lines.append(f"Folder: {folder}")
        lines.append("-" * 72)
        lines.append(f"{'DR':>5} {'Peak':>9} {'LUFS':>8} {'Duration':>9}  File")
        drs = []
        for row in sorted(items, key=lambda r: r["path"]):
            m = row["metrics"]
            dr = m.get("dr")
            if dr is not None:
                drs.append(dr)
            secs = int(m.get("duration_s") or 0)
            lines.append(f"{('DR' + str(round(dr))) if dr is not None else '-':>5} "
                         f"{(str(m.get('sample_peak_db')) + ' dB') if m.get('sample_peak_db') is not None else '-':>9} "
                         f"{m.get('integrated_lufs') if m.get('integrated_lufs') is not None else '-':>8} "
                         f"{secs // 60:>6}:{secs % 60:02d}  {Path(row['path']).name}")
        lines.append("-" * 72)
        lines.append(f"Number of files: {len(items)}")
        lines.append(f"Official DR value: {('DR' + str(round(sum(drs) / len(drs)))) if drs else 'n/a'}")
        lines.append("")
    return "\n".join(lines)
