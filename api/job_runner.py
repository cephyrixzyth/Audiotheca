from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import secrets
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from api import engine_lock
from api import process_control
from api import report_loader
from api import service as api_service
from api.paths import code_root, engine_executable, engine_main_script, workspace_root
from api.security import ensure_library_path
from audiotheca.config import ROOT_DIR as DEFAULT_ROOT
from audiotheca.run_identity import new_stamp
from audiotheca.job_control import PARENT_PID_ENV, STOP_EXIT_CODE
from audiotheca.scan_options import ScanOptions
from audiotheca.system_metrics import collect_metrics

PROJECT_ROOT = workspace_root()
CODE_ROOT = code_root()

ENGINE_MAX_RUNTIME_S = int(os.environ.get("AUDIOTHECA_ENGINE_MAX_RUNTIME_S", "43200"))
MAX_STORED_JOB_EVENTS = int(os.environ.get("AUDIOTHECA_MAX_STORED_JOB_EVENTS", "8000"))
EPHEMERAL_EVENT_TYPES = frozenset({"system_metrics"})

# PhaseProgress counter lines, e.g. "  1,234 / 5,000 item  ( 25%)  |  elapsed ..."
_COUNTER_RE = re.compile(r"^\s+[\d,]+ / [\d,]+ \S+\s+")
# PhaseProgress.finish lines duplicate structured phase_finish events
_FINISH_RE = re.compile(r"^\[OK\] .+ finished in ")


@dataclass
class JobState:
    job_id: str
    status: str
    dry_run: bool
    root: str
    started_at: float
    auth_token: str = ""
    stamp: str | None = None
    exit_code: int | None = None
    error: str | None = None
    current_phase: str | None = None
    last_completed_phase: str | None = None
    worker_seen_at: float | None = None
    live_actions: str | None = None
    phase_states: dict[str, str] = field(default_factory=dict)
    scan_options: dict = field(default_factory=dict)
    events: list[dict] = field(default_factory=list)
    first_event_index: int = 0
    user_stopped: bool = False
    schedule_id: str | None = None
    schedule_name: str = ""
    schedule_notify: bool = True
    _queues: list[asyncio.Queue] = field(default_factory=list, repr=False)
    _run_id: str | None = field(default=None, repr=False)
    _control_path: Path | None = field(default=None, repr=False)
    _progress_path: Path | None = field(default=None, repr=False)
    _active_since: float | None = field(default_factory=time.monotonic, repr=False)
    _paused_since: float | None = field(default=None, repr=False)
    _active_seconds: float = field(default=0, repr=False)
    _paused_seconds: float = field(default=0, repr=False)

    def runtime(self, *, now: float | None = None) -> tuple[float, float]:
        now = time.monotonic() if now is None else now
        active = self._active_seconds + (now - self._active_since if self._active_since is not None else 0)
        paused = self._paused_seconds + (now - self._paused_since if self._paused_since is not None else 0)
        return active, paused

    def update_runtime(self, event: str, *, now: float | None = None) -> None:
        now = time.monotonic() if now is None else now
        if event == "phase_paused" and self._active_since is not None:
            self._active_seconds, self._paused_seconds = self.runtime(now=now)
            self._active_since, self._paused_since = None, now
        if event in {"phase_resumed", "phase_stopped"} and self._paused_since is not None:
            self._active_seconds, self._paused_seconds = self.runtime(now=now)
            self._active_since, self._paused_since = now, None
        if event in {"job_done", "job_stopped", "job_failed"}:
            self._active_seconds, self._paused_seconds = self.runtime(now=now)
            self._active_since = self._paused_since = None

    def snapshot(self) -> dict:
        active, paused = self.runtime()
        return {
            "job_id": self.job_id,
            "status": self.status,
            "dry_run": self.dry_run,
            "root": self.root,
            "stamp": self.stamp,
            "exit_code": self.exit_code,
            "error": self.error,
            "current_phase": self.current_phase,
            "last_completed_phase": self.last_completed_phase,
            "active_seconds": active,
            "paused_seconds": paused,
            "runtime_limit_seconds": ENGINE_MAX_RUNTIME_S,
            "worker_seen_at": self.worker_seen_at,
            "live_actions": self.live_actions,
            "phase_states": dict(self.phase_states),
            "scan_options": self.scan_options,
            "event_count": self.first_event_index + len(self.events),
            "schedule_id": self.schedule_id,
            "schedule_name": self.schedule_name,
        }


def _stop_process(proc) -> None:
    try:
        proc.terminate()
        proc.wait(timeout=10)
    except Exception:  # noqa: BLE001 - already gone, or kill below
        try:
            proc.kill()
        except Exception:  # noqa: BLE001
            pass


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str, JobState] = {}
        # The event loop keeps only weak references to tasks; hold the watchers here.
        self._watchers: set[asyncio.Task] = set()

    def get(self, job_id: str) -> JobState | None:
        return self._jobs.get(job_id)

    def get_events(self, job_id: str, *, after: int = 0) -> list[dict]:
        job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        start = max(0, after - job.first_event_index)
        return job.events[start:]

    def get_progress(self, job_id: str) -> dict:
        job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        last_ts: str | None = None
        last_progress: dict | None = None
        for ev in reversed(job.events):
            if not last_ts and ev.get("ts"):
                last_ts = str(ev["ts"])
            if ev.get("type") == "phase_progress":
                last_progress = ev
                if not last_ts and ev.get("ts"):
                    last_ts = str(ev["ts"])
                break
        stalled = False
        if job.status in {"running", "paused", "pause_pending", "stop_pending"} and last_ts:
            try:
                from datetime import datetime

                parsed = datetime.fromisoformat(last_ts.replace("Z", "+00:00"))
                age_s = time.time() - parsed.timestamp()
                stalled = age_s >= 600
            except (ValueError, OSError):
                stalled = False
        return {
            "job_id": job.job_id,
            "status": job.status,
            "current_phase": job.current_phase,
            "last_event_ts": last_ts,
            "last_progress": last_progress,
            "event_count": job.first_event_index + len(job.events),
            "stalled": stalled,
        }

    def _persist_job(self, job: JobState, *, finished: bool = False) -> None:
        try:
            from audiotheca.job_store import upsert_job

            snap = job.snapshot()
            snap["started_at"] = job.started_at
            snap["exit_code"] = job.exit_code
            snap["error"] = job.error
            upsert_job(snap, finished=finished)
        except Exception:
            pass

    def list_jobs(self) -> list[dict]:
        return [job.snapshot() for job in sorted(self._jobs.values(), key=lambda j: -j.started_at)]

    def running_job(self) -> JobState | None:
        for job in self._jobs.values():
            if job.status in {"running", "paused", "pause_pending", "stop_pending"}:
                return job
        return None

    def _prune_old_jobs(self) -> None:
        if len(self._jobs) <= api_service.MAX_RETAINED_JOBS:
            return
        finished = [
            (job_id, job)
            for job_id, job in self._jobs.items()
            if job.status not in {"running", "paused", "pause_pending", "stop_pending"}
        ]
        finished.sort(key=lambda pair: pair[1].started_at)
        while len(self._jobs) > api_service.MAX_RETAINED_JOBS and finished:
            job_id, _job = finished.pop(0)
            self._jobs.pop(job_id, None)

    async def subscribe(self, job_id: str, *, auth_token: str) -> asyncio.Queue:
        job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        if job.auth_token and not secrets.compare_digest(job.auth_token, auth_token):
            raise PermissionError("Job subscription token mismatch")
        queue: asyncio.Queue = asyncio.Queue()
        job._queues.append(queue)
        for event in job.events[-200:]:
            await queue.put(event)
        return queue

    async def _broadcast(self, job: JobState, event: dict) -> None:
        event_type = str(event.get("type", ""))
        job.update_runtime(event_type)
        if event_type not in EPHEMERAL_EVENT_TYPES:
            event = {**event, "sequence": job.first_event_index + len(job.events)}
            job.events.append(event)
            if len(job.events) > MAX_STORED_JOB_EVENTS:
                overflow = len(job.events) - MAX_STORED_JOB_EVENTS
                job.first_event_index += overflow
                del job.events[:overflow]
            process_control.append_session_event(job.job_id, event)
        if event.get("type") == "phase_start":
            job.current_phase = str(event.get("phase", ""))
        phase = event.get("phase")
        if isinstance(phase, str):
            if event_type == "phase_start":
                job.phase_states[phase] = "starting"
            elif event_type == "phase_progress":
                job.phase_states[phase] = "active"
            elif event_type == "phase_finish":
                job.phase_states[phase] = "done"
                job.last_completed_phase = phase
            elif event_type == "phase_skipped":
                job.phase_states[phase] = "skipped"
        if event_type == "live_preflight":
            job.live_actions = "awaiting_approval"
        elif event_type == "live_actions_started":
            job.live_actions = "applying"
        elif event_type == "live_actions_finished":
            job.live_actions = "finished"
        if event_type in {"live_preflight", "live_actions_started", "live_actions_finished"}:
            await asyncio.to_thread(self._persist_job, job)
        if event.get("type") == "phase_paused":
            if job.status != "stop_pending":
                job.status = "paused"
            job.current_phase = str(event.get("phase", job.current_phase or ""))
        if event.get("type") == "phase_resumed":
            if job.status != "stop_pending":
                job.status = "running"
        if event.get("type") == "phase_stopped":
            job.user_stopped = True
            job.status = "stop_pending"
            job.current_phase = str(event.get("phase", job.current_phase or ""))
        dead: list[asyncio.Queue] = []
        for queue in job._queues:
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                dead.append(queue)
        for queue in dead:
            if queue in job._queues:
                job._queues.remove(queue)

    async def control(self, job_id: str, action: str) -> dict:
        job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        if job.status not in {"running", "paused", "pause_pending", "stop_pending"}:
            raise RuntimeError(f"Job is not active (status={job.status})")
        if not job._control_path:
            raise RuntimeError("Control file missing for job")
        if job.status == "stop_pending" and action != "stop":
            raise RuntimeError("A stop is already pending")
        if action == "continue" and job.status != "paused":
            raise RuntimeError("Wait until the worker acknowledges the pause before continuing")

        payload = {
            "command": {"pause": "pause", "stop": "stop", "continue": "continue"}[action],
            "updated": time.time(),
        }
        job._control_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

        if action == "pause":
            job.status = "pause_pending"
        elif action == "stop":
            job.status = "stop_pending"
        elif action == "continue":
            job.status = "running"
        else:
            raise ValueError(f"Unknown control action: {action}")

        await self._broadcast(job, {"type": "control_ack", "action": action})
        return job.snapshot()

    async def start(
        self,
        *,
        dry_run: bool = True,
        root: str | None = None,
        scan_options: dict | None = None,
        auth_token: str = "",
        schedule_id: str | None = None,
        schedule_name: str = "",
        schedule_notify: bool = True,
    ) -> JobState:
        if self.running_job():
            raise RuntimeError("A scan is already running")
        job_id = uuid.uuid4().hex[:12]
        # Reserve the engine before the first await (the cooldown can take minutes), so a
        # second request in this or another API process sees it as busy.
        engine_lock.assert_engine_available()
        if not engine_lock.reserve(job_id=job_id, root=str(root or ""), dry_run=dry_run):
            raise RuntimeError("A scan engine is already running or starting. Wait for it to finish.")
        try:
            return await self._start_reserved(
                job_id, dry_run=dry_run, root=root, scan_options=scan_options, auth_token=auth_token,
                schedule_id=schedule_id, schedule_name=schedule_name, schedule_notify=schedule_notify)
        finally:
            if job_id not in self._jobs:
                # Cancellation or a failed launch: release only the reservation this job owns.
                engine_lock.clear_lock(job_id=job_id)

    async def _start_reserved(
        self,
        job_id: str,
        *,
        dry_run: bool,
        root: str | None,
        scan_options: dict | None,
        auth_token: str,
        schedule_id: str | None,
        schedule_name: str,
        schedule_notify: bool,
    ) -> JobState:
        root_dir = root or DEFAULT_ROOT
        try:
            root_path = ensure_library_path(str(root_dir), must_exist=True, label="root")
        except ValueError as exc:
            raise RuntimeError(str(exc)) from exc
        root_dir = str(root_path)
        options = ScanOptions.from_dict(scan_options or {})

        from audiotheca.drv_cooldwn import apply_cooldown_before_scan

        cooldown_s = options.cooldown_s if options.cooldown_s > 0 else None
        if cooldown_s is None:
            raw = os.environ.get("AUDIOTHECA_SCAN_COOLDOWN_S", "").strip()
            cooldown_s = float(raw) if raw else None
        if cooldown_s and cooldown_s > 0:
            await asyncio.to_thread(apply_cooldown_before_scan, root=root_dir, cooldown_s=cooldown_s)

        progress_file = report_loader.REPORT_DIR / f".progress_{job_id}.jsonl"
        control_file = report_loader.REPORT_DIR / f".control_{job_id}.json"
        progress_file.unlink(missing_ok=True)
        control_file.unlink(missing_ok=True)
        control_file.write_text(json.dumps({"command": "run"}, indent=2), encoding="utf-8")

        env = os.environ.copy()
        run_id = new_stamp()
        env["AUDIOTHECA_RUN_ID"] = run_id
        env["AUDIOTHECA_JOB_ID"] = job_id
        env["AUDIOTHECA_PROGRESS_FILE"] = str(progress_file)
        env["AUDIOTHECA_CONTROL_FILE"] = str(control_file)
        # Lets the engine stop itself at its next checkpoint if this process dies.
        env[PARENT_PID_ENV] = str(os.getpid())
        env["AUDIOTHECA_SCAN_OPTIONS"] = json.dumps(options.to_dict())
        env["PYTHONUNBUFFERED"] = "1"
        if options.verbose_log:
            env["AUDIOTHECA_VERBOSE_LOG"] = "1"

        cmd = _engine_command(root_dir, dry_run)

        stderr_log = report_loader.REPORT_DIR / f".engine_stderr_{job_id}.log"
        stderr_handle = stderr_log.open("w", encoding="utf-8")
        stdout_log = report_loader.REPORT_DIR / f".engine_stdout_{job_id}.log"
        stdout_handle = stdout_log.open("w", encoding="utf-8")

        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(CODE_ROOT),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=stdout_handle,
                stderr=stderr_handle,
                shell=False,
            )
        except OSError as exc:
            for handle in (stdout_handle, stderr_handle):
                handle.close()
            for leftover in (stdout_log, stderr_log, control_file):
                leftover.unlink(missing_ok=True)
            raise RuntimeError(f"The scan engine could not be started: {exc}") from exc
        try:
            if not engine_lock.register(job_id=job_id, pid=proc.pid, root=root_dir, dry_run=dry_run):
                holder = engine_lock.active_engine()
                if holder and str(holder.get("job_id")) != job_id:
                    raise RuntimeError(
                        f"The engine reservation was lost to another job ({holder.get('job_id')}); "
                        "the new engine was stopped")
                # Our reservation was cleared (for example by a forced shutdown) and nobody else
                # holds the engine: keep tracking the child.
                engine_lock.write_lock(job_id=job_id, pid=proc.pid, root=root_dir, dry_run=dry_run)
        except BaseException:
            # Never leave an engine running that no lock or job tracks.
            _stop_process(proc)
            for handle in (stdout_handle, stderr_handle):
                handle.close()
            raise

        job = JobState(
            job_id=job_id,
            status="running",
            dry_run=dry_run,
            root=root_dir,
            started_at=time.time(),
            auth_token=auth_token,
            scan_options=options.to_dict(),
            schedule_id=schedule_id,
            schedule_name=schedule_name,
            schedule_notify=schedule_notify,
            _run_id=run_id,
            _control_path=control_file,
            _progress_path=progress_file,
        )
        self._jobs[job_id] = job
        self._prune_old_jobs()
        watcher = asyncio.create_task(
            self._watch(
                job,
                proc,
                progress_file,
                control_file,
                root_dir,
                stderr_log,
                stderr_handle,
                stdout_log,
                stdout_handle,
            )
        )
        self._watchers.add(watcher)
        watcher.add_done_callback(self._watchers.discard)
        await self._broadcast(
            job,
            {
                "type": "job_start",
                "job_id": job_id,
                "dry_run": dry_run,
                "root": root_dir,
                "scan_options": options.to_dict(),
            },
        )
        return job

    async def _watch(
        self,
        job: JobState,
        proc: subprocess.Popen,
        progress_file: Path,
        control_file: Path,
        root_dir: str,
        stderr_log: Path,
        stderr_handle,
        stdout_log: Path,
        stdout_handle,
    ) -> None:
        offset = 0
        stdout_offset = 0
        last_metrics = 0.0
        last_net_check = 0.0
        net_pause_sent = False

        async def drain_progress(*, final: bool = False) -> None:
            nonlocal offset

            def read_tail() -> bytes:
                try:
                    with progress_file.open("rb") as stream:
                        stream.seek(offset)
                        return stream.read()
                except FileNotFoundError:
                    return b""

            tail = await asyncio.to_thread(read_tail)
            end = len(tail) if final else tail.rfind(b"\n") + 1
            offset += end
            for line in tail[:end].splitlines():
                try:
                    event = json.loads(line)
                except (UnicodeDecodeError, json.JSONDecodeError):
                    continue
                if isinstance(event, dict):
                    await self._broadcast(job, event)

        stdout_pending = b""

        async def drain_stdout(*, final: bool = False) -> None:
            """Forward new engine output. Reads only what was appended since the last call."""
            nonlocal stdout_offset, stdout_pending

            def read_tail() -> bytes:
                try:
                    with stdout_log.open("rb") as stream:
                        stream.seek(stdout_offset)
                        return stream.read()
                except OSError:
                    return b""

            tail = await asyncio.to_thread(read_tail)
            stdout_offset += len(tail)
            data = stdout_pending + tail
            # Keep a half-written last line until its newline arrives.
            end = len(data) if final else data.rfind(b"\n") + 1
            stdout_pending = data[end:]
            verbose = bool(job.scan_options.get("verbose_log"))
            for raw in data[:end].splitlines():
                line = raw.decode("utf-8", errors="replace").rstrip()
                if not line or set(line) <= {"-", "="}:
                    continue
                # Phase banners and counter lines already arrive as structured
                # phase_start / phase_progress / phase_finish events.
                if line.startswith(">>> ") or _COUNTER_RE.match(line) or _FINISH_RE.match(line):
                    continue
                level = _log_level(line)
                if not verbose and level == "detail":
                    continue
                await self._broadcast(
                    job,
                    {"type": "engine_log", "line": line[:400], "level": level},
                )

        try:
            while proc.poll() is None:
                job.worker_seen_at = time.time()
                await drain_progress()

                elapsed, _ = job.runtime()
                if job._active_since is not None and elapsed > ENGINE_MAX_RUNTIME_S:
                    proc.kill()
                    job.status = "failed"
                    phase = f" during {job.current_phase}" if job.current_phase else ""
                    job.error = f"Engine exceeded active runtime limit ({ENGINE_MAX_RUNTIME_S}s){phase}"
                    await asyncio.to_thread(proc.wait, timeout=10)
                    break

                now = time.monotonic()
                if now - last_net_check >= 5.0:
                    from audiotheca.net_safe import evaluate_job_network

                    net_status = await asyncio.to_thread(evaluate_job_network, root_dir)
                    last_net_check = now
                    if net_status.get("should_pause") and job.status == "running" and not net_pause_sent:
                        if control_file.is_file():
                            payload = {"command": "pause", "updated": time.time(), "reason": net_status.get("reason")}
                            # Keep control writes on the event loop so a later
                            # operator Stop always wins over this automatic pause.
                            control_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
                            net_pause_sent = True
                            job.status = "pause_pending"
                            await self._broadcast(
                                job,
                                {"type": "net_safe_pause", "reason": net_status.get("reason"), **net_status},
                            )
                    elif not net_status.get("should_pause"):
                        net_pause_sent = False

                if now - last_metrics >= 2.0:
                    metrics = await asyncio.to_thread(collect_metrics, path=Path(root_dir))
                    await self._broadcast(job, {"type": "system_metrics", **metrics})
                    last_metrics = now
                await drain_stdout()
                await asyncio.sleep(0.5)

            await drain_progress(final=True)
            await drain_stdout(final=True)

            job.exit_code = proc.returncode
            job.stamp = self._detect_stamp(job)
            stderr_tail = _read_log_tail(stderr_log)
            # Python exits 2 when the script path is missing or the arguments are
            # wrong, so a requested stop has its own code (STOP_EXIT_CODE).
            engine_start_failed = bool(
                stderr_tail
                and ("can't open file" in stderr_tail or "No such file or directory" in stderr_tail)
            )
            if job.error and job.error.startswith("Engine exceeded active runtime"):
                job.status = "failed"
                await self._broadcast(job, {
                    "type": "job_failed", "exit_code": job.exit_code, "error": job.error, "stamp": job.stamp,
                })
            elif engine_start_failed:
                job.status = "failed"
                job.error = f"Engine failed to start: {stderr_tail}"
                await self._broadcast(
                    job,
                    {
                        "type": "job_failed",
                        "exit_code": proc.returncode,
                        "error": job.error,
                        "stamp": job.stamp,
                    },
                )
            elif job.user_stopped or proc.returncode == STOP_EXIT_CODE:
                job.status = "stopped"
                job.error = job.error or "Scan stopped by user"
                await self._broadcast(
                    job,
                    {
                        "type": "job_stopped",
                        "exit_code": proc.returncode,
                        "error": job.error,
                        "stamp": job.stamp,
                    },
                )
            elif proc.returncode == 0 and job.stamp:
                job.status = "done"
                self._persist_reference_config(job)
                self._import_run_reports(job.stamp)
                await self._broadcast(
                    job,
                    {"type": "job_done", "stamp": job.stamp, "exit_code": proc.returncode},
                )
            elif proc.returncode == 0:
                job.status = "stopped"
                job.error = "Engine exited before reports were written"
                await self._broadcast(
                    job,
                    {
                        "type": "job_stopped",
                        "exit_code": proc.returncode,
                        "error": job.error,
                        "stamp": job.stamp,
                    },
                )
            elif proc.returncode != 0:
                job.status = "failed"
                exit_label = _format_exit_code(proc.returncode)
                if not job.error:
                    job.error = f"Engine exited with code {exit_label}"
                if stderr_tail:
                    job.error = f"{job.error}: {stderr_tail}"
                await self._broadcast(
                    job,
                    {
                        "type": "job_failed",
                        "exit_code": proc.returncode,
                        "error": job.error,
                        "stamp": job.stamp,
                    },
                )
        except Exception as exc:  # noqa: BLE001
            # The lock and control file are released below, so an engine that is still
            # running would be left changing the library with nothing tracking it.
            if proc.poll() is None:
                await asyncio.to_thread(_stop_process, proc)
            job.exit_code = proc.returncode
            job.status = "failed"
            job.error = job.error or f"Scan monitoring failed, so the engine was stopped: {exc}"
            logging.getLogger("audiotheca.api").exception("Job %s watcher failed", job.job_id)
            await self._broadcast(job, {"type": "job_failed", "error": job.error})
        finally:
            if job.status not in {"running", "paused", "pause_pending", "stop_pending"}:
                self._persist_job(job, finished=True)
                self._notify_finished(job)
            try:
                stderr_handle.close()
            except Exception:
                pass
            try:
                stdout_handle.close()
            except Exception:
                pass
            if stderr_log.is_file() and stderr_log.stat().st_size == 0:
                stderr_log.unlink(missing_ok=True)
            stdout_log.unlink(missing_ok=True)
            progress_file.unlink(missing_ok=True)
            control_file.unlink(missing_ok=True)
            engine_lock.clear_lock(job_id=job.job_id)

    def _notify_finished(self, job: JobState) -> None:
        """Send the run digest to notification targets without blocking the event loop."""

        if job.schedule_id is not None and not job.schedule_notify:
            return

        def deliver() -> None:
            try:
                from audiotheca.notify import notify_run_finished

                notify_run_finished(
                    stamp=job.stamp,
                    status=job.status,
                    scheduled=job.schedule_id is not None,
                    schedule_name=job.schedule_name,
                    error=job.error or "",
                )
            except Exception as exc:  # noqa: BLE001 - notifications must never break a job
                logging.getLogger("audiotheca.api").warning("Run notification failed: %s", exc)

        try:
            asyncio.get_running_loop().run_in_executor(None, deliver)
        except RuntimeError:
            deliver()

    def _import_run_reports(self, stamp: str | None) -> None:
        if not stamp:
            return
        try:
            from audiotheca.job_store import import_run_reports

            import_run_reports(stamp)
        except Exception:
            pass

    def _persist_reference_config(self, job: JobState) -> None:
        if not job.stamp:
            return
        opts = job.scan_options or {}
        roots = opts.get("reference_roots") or []
        mode = str(opts.get("reference_mode") or "").strip()
        if not roots or mode != "keep_reference":
            return
        try:
            from api.reference_config import save_reference_config

            save_reference_config(
                job.stamp,
                reference_roots=[str(root) for root in roots],
                reference_mode=mode,
            )
        except Exception:
            pass

    def _detect_stamp(self, job: JobState) -> str | None:
        if not job._run_id:
            return None
        manifest = report_loader.REPORT_DIR / f"Run_Manifest_{job._run_id}.json"
        try:
            data = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if data.get("job_id") != job.job_id or data.get("stamp") != job._run_id:
            return None
        summary = f"Run_Summary_{job._run_id}.txt"
        if summary in data.get("reports", []) and (manifest.parent / summary).is_file():
            return job._run_id
        return None


_ERROR_COUNT_ZERO_RE = re.compile(r"\berrors?\s*:\s*0\b")
_ERROR_WORD_RE = re.compile(r"\berror\b")
_FAILED_WORD_RE = re.compile(r"\bfailed\b")


def _log_level(line: str) -> str:
    """Classify a log line for the session UI.

    Ignore summary counters like ``Errors: 0`` so successful runs are not
    painted as error-level in the progress log.
    """
    lowered = line.lower()
    if "[!!]" in line or "traceback" in lowered:
        return "error"
    cleaned = _ERROR_COUNT_ZERO_RE.sub(" ", lowered)
    if _ERROR_WORD_RE.search(cleaned) or _FAILED_WORD_RE.search(cleaned):
        return "error"
    if "[!]" in line or "warn" in cleaned or "skipped" in cleaned:
        return "warn"
    if line.startswith(">>>") or "[OK]" in line:
        return "info"
    return "detail"


def _format_exit_code(code: int | None) -> str:
    if code is None:
        return "unknown"
    if code == 0:
        return "0"
    # Windows often surfaces SIGKILL / abrupt termination as unsigned -1.
    if code in {-1, 4294967295}:
        return "terminated unexpectedly"
    return str(code)


def _read_log_tail(path: Path, *, max_bytes: int = 4096, max_lines: int = 8) -> str:
    if not path.is_file():
        return ""
    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            if size > max_bytes:
                handle.seek(size - max_bytes)
            raw = handle.read()
    except OSError:
        return ""
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return ""
    lines = text.splitlines()
    if len(lines) > max_lines:
        lines = lines[-max_lines:]
    return " | ".join(line.strip() for line in lines if line.strip())


def _engine_command(root_dir: str, dry_run: bool) -> list[str]:
    engine = engine_executable()
    if engine:
        cmd = [str(engine), "--root", root_dir]
    else:
        cmd = [sys.executable, str(engine_main_script()), "--root", root_dir]
    if dry_run:
        cmd.append("--dry-run")
    else:
        cmd.append("--live")
    return cmd


job_manager = JobManager()
