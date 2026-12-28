"""Background loop that starts scheduled dry-run scans, backups, checksum checks, offsite copies and update checks,
and files confident imports."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from pathlib import Path

from audiotheca import backups, integrity_watch, offsite_sync, product_updates, scheduler

TICK_S = float(os.environ.get("AUDIOTHECA_SCHEDULER_TICK_S", "30"))
log = logging.getLogger("audiotheca.scheduler")


def scheduler_enabled() -> bool:
    return os.environ.get("AUDIOTHECA_SCHEDULER", "1").strip().lower() not in {"0", "false", "no", "off"}


async def run_schedule(schedule: dict, *, started: datetime | None = None) -> dict:
    """Start one schedule now. Returns {outcome, job_id?, detail}."""
    from api import security
    from api.job_runner import job_manager

    started = started or datetime.now()
    root = schedule.get("root") or None
    try:
        if root:
            root = str(security.assert_library_path(root, label="root"))
        job = await job_manager.start(
            dry_run=True,
            root=root,
            scan_options=scheduler.scan_options_for(schedule),
            auth_token=security.get_api_token(),
            schedule_id=schedule["id"],
            schedule_name=schedule.get("name", ""),
            schedule_notify=schedule.get("notify", True),
        )
    except RuntimeError as exc:
        # Most often "A scan is already running" — skip this slot rather than queueing.
        detail = str(exc)
        scheduler.record_run(schedule["id"], started_at=started, outcome="skipped", detail=detail)
        security.audit("scheduled_scan_skipped", schedule_id=schedule["id"], detail=detail)
        return {"outcome": "skipped", "detail": detail}
    except Exception as exc:  # noqa: BLE001 - HTTPException from path validation, etc.
        detail = getattr(exc, "detail", None) or str(exc)
        scheduler.record_run(schedule["id"], started_at=started, outcome="error", detail=str(detail))
        return {"outcome": "error", "detail": str(detail)}
    scheduler.record_run(schedule["id"], started_at=started, outcome="started", job_id=job.job_id)
    security.audit("scheduled_scan_started", schedule_id=schedule["id"], job_id=job.job_id)
    return {"outcome": "started", "job_id": job.job_id, "detail": ""}


def auto_import_pass() -> dict:
    """File confident items from the Incoming folder when auto-apply is on.

    Runs in a worker thread. Returns the auto-apply result, or ``{"skipped": reason}``
    without touching anything when auto-apply is off or not allowed.
    """
    from api import security
    from audiotheca import import_pipeline

    config = import_pipeline.load_config()
    if config.get("auto_apply_threshold") is None or not config.get("incoming"):
        return {"skipped": "auto-apply is off"}
    try:
        from audiotheca.ctx_prof import require_permission

        require_permission("live_execute")
    except PermissionError as exc:
        result = {"applied": 0, "skipped": f"Not filed automatically: {exc}"}
        import_pipeline.record_auto_run(result, trigger="background")
        return result
    try:
        raw = config.get("library_root") or ""
        if raw:
            root = security.assert_library_path(raw, must_exist=True, label="library_root")
        else:
            roots = security.library_roots()
            if not roots:
                raise ValueError("No library root configured")
            root = roots[0]
    except Exception as exc:  # noqa: BLE001 - HTTPException from path validation
        result = {"applied": 0, "skipped": str(getattr(exc, "detail", None) or exc)}
        import_pipeline.record_auto_run(result, trigger="background")
        return result
    result = import_pipeline.auto_apply(library_root=Path(root))
    if result.get("applied"):
        security.audit("import_auto_apply", count=result["applied"], trigger="background")
        names = [Path(row["path"]).name for row in result.get("results", [])]
        body = "\n".join(f"- {name}" for name in names[:20])
        if len(names) > 20:
            body += f"\n…and {len(names) - 20} more"
        try:
            from audiotheca import notify

            notify.send(f"Audiotheca filed {len(names)} new download{'s' if len(names) != 1 else ''}", body)
        except Exception as exc:  # noqa: BLE001 - a notifier outage must not stop imports
            log.warning("Import notification failed: %s", exc)
    return result


_background: set[asyncio.Task] = set()


async def _backup_task() -> None:
    result = await asyncio.to_thread(backups.scheduled_pass)
    log.info("Scheduled backup: %s %s", result.get("outcome"), result.get("name") or result.get("detail"))


async def scheduler_loop() -> None:
    last_tick = datetime.now()
    last_import = 0.0
    while True:
        await asyncio.sleep(TICK_S)
        now = datetime.now()
        try:
            due = await asyncio.to_thread(scheduler.due_schedules, last_tick, now)
            for schedule in due:
                result = await run_schedule(schedule, started=now)
                log.info("Schedule %s (%s): %s", schedule.get("name"), schedule.get("id"), result["outcome"])
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Scheduler tick failed: %s", exc)
        try:
            if await asyncio.to_thread(backups.is_due, last_tick, now):
                # Its own task, so a large backup does not hold up scans and imports.
                task = asyncio.create_task(_backup_task())
                _background.add(task)
                task.add_done_callback(_background.discard)
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Scheduled backup failed: %s", exc)
        try:
            if await asyncio.to_thread(integrity_watch.is_due, last_tick, now):
                # Starts its own thread; a big library can take hours.
                result = await asyncio.to_thread(integrity_watch.scheduled_pass)
                log.info("Scheduled checksum check: %s %s", result.get("outcome"), result.get("detail") or "")
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Scheduled checksum check failed: %s", exc)
        try:
            for started in await asyncio.to_thread(offsite_sync.scheduled_pass, last_tick, now):
                log.info("Scheduled offsite copy %s: %s", started.get("name") or started.get("target"),
                         started.get("state"))
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Scheduled offsite copy failed: %s", exc)
        try:
            if await asyncio.to_thread(product_updates.is_due, last_tick, now):
                result = await asyncio.to_thread(product_updates.scheduled_pass)
                log.info("Scheduled update check: %s product(s), %s update(s)", result["checked"], result["updates"])
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Scheduled update check failed: %s", exc)
        last_tick = now
        try:
            await asyncio.to_thread(noctiflux_pass)
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            log.warning("Noctiflux refresh failed: %s", exc)
        interval = import_interval()
        if interval and time.monotonic() - last_import >= interval:
            last_import = time.monotonic()
            try:
                result = await asyncio.to_thread(auto_import_pass)
                if result.get("applied"):
                    log.info("Auto-import filed %s item(s)", result["applied"])
            except Exception as exc:  # noqa: BLE001 - keep the loop alive
                log.warning("Auto-import pass failed: %s", exc)


def import_interval() -> int:
    from audiotheca.import_pipeline import auto_interval_s

    return auto_interval_s()


def noctiflux_pass() -> dict:
    """Check active Noctiflux jobs so results are verified and settled without the UI open."""
    from audiotheca import noctiflux

    config = noctiflux.load_config()
    if not noctiflux.is_configured(config):
        return {"skipped": "not configured"}
    result: dict = {}
    if noctiflux.automation_due():
        result["auto"] = noctiflux_auto_pass()
    if not config.get("auto_refresh", True):
        return {**result, "skipped": "auto refresh off"}
    if not any(j.get("state") in noctiflux.ACTIVE_STATES for j in noctiflux.list_jobs(limit=2000)["jobs"]):
        return {**result, "skipped": "no active jobs"}
    try:
        return {**result, **noctiflux.refresh()}
    except noctiflux.NoctifluxError as exc:
        return {**result, "skipped": str(exc)}


def noctiflux_auto_pass() -> dict:
    """Automatic sends from the watch folders. Folders are re-checked against the library roots
    each time, and the pass stops if live changes are not allowed on this install."""
    from api import security
    from audiotheca import noctiflux

    try:
        from audiotheca.ctx_prof import require_permission

        require_permission("live_execute")
    except PermissionError as exc:
        return {"skipped": f"Automatic sends are paused: {exc}"}
    auto = noctiflux.load_config().get("automation") or {}
    try:
        security.assert_library_paths([str(f) for f in auto.get("folders") or []], must_exist=True,
                                      label="watch folder")
    except Exception as exc:  # noqa: BLE001 - HTTPException from path validation
        return {"skipped": str(getattr(exc, "detail", None) or exc)}
    result = noctiflux.auto_pass(force=True)
    if result.get("sent"):
        security.audit("noctiflux_auto_send", sent=result["sent"], batch=result.get("batch"))
    return result
