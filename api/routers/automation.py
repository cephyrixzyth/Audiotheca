"""Automation endpoints: scheduled scans, backups, notifications, import pipeline, naming templates,
vendor release monitoring and extensions."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.responses import FileResponse, PlainTextResponse

from api import security
from api.deps import require_ctx_permission, require_live
from audiotheca import backups, extensions, import_pipeline, naming_template, notify, release_monitor, scheduler

router = APIRouter()


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status_code=400, detail=str(getattr(exc, "detail", None) or exc))


# ── Scheduled scans ─────────────────────────────────────────────────────────


def _check_root(body: dict) -> None:
    root = str(body.get("root") or "").strip()
    if root:
        body["root"] = str(security.assert_library_path(root, label="root"))


@router.get("/api/schedules")
def get_schedules() -> dict[str, object]:
    from api.schedule_runner import scheduler_enabled

    return {"enabled": scheduler_enabled(), "schedules": scheduler.list_schedules(),
            "aliases": ["@hourly", "@daily", "@nightly", "@weekly", "@monthly"]}


@router.post("/api/schedules")
def create_schedule(body: dict = Body(...)) -> dict[str, object]:
    _check_root(body)
    try:
        schedule = scheduler.create_schedule(body)
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("schedule_create", schedule_id=schedule["id"], cron=schedule["cron"])
    return schedule


@router.put("/api/schedules/{schedule_id}")
def update_schedule(schedule_id: str, body: dict = Body(...)) -> dict[str, object]:
    if "root" in body:
        _check_root(body)
    try:
        schedule = scheduler.update_schedule(schedule_id, body)
    except ValueError as exc:
        raise _bad(exc) from exc
    if schedule is None:
        raise HTTPException(status_code=404, detail="Schedule not found")
    security.audit("schedule_update", schedule_id=schedule_id)
    return schedule


@router.delete("/api/schedules/{schedule_id}")
def delete_schedule(schedule_id: str) -> dict[str, object]:
    if not scheduler.delete_schedule(schedule_id):
        raise HTTPException(status_code=404, detail="Schedule not found")
    security.audit("schedule_delete", schedule_id=schedule_id)
    return {"ok": True}


@router.post("/api/schedules/{schedule_id}/run")
async def run_schedule_now(schedule_id: str) -> dict[str, object]:
    from api.schedule_runner import run_schedule

    schedule = next((s for s in scheduler.list_schedules() if s["id"] == schedule_id), None)
    if schedule is None:
        raise HTTPException(status_code=404, detail="Schedule not found")
    security.rate_limiter.check("start_job", limit=4, window_s=60.0)
    result = await run_schedule(schedule)
    if result["outcome"] != "started":
        raise HTTPException(status_code=409, detail=result["detail"] or result["outcome"])
    return result


@router.post("/api/schedules/preview")
def preview_cron(body: dict = Body(...)) -> dict[str, object]:
    from datetime import datetime

    expr = str(body.get("cron") or "")
    try:
        runs = []
        when = datetime.now()
        for _ in range(5):
            nxt = scheduler.next_run(expr, when)
            if nxt is None:
                break
            runs.append(nxt.astimezone().isoformat(timespec="minutes"))
            when = nxt
    except ValueError as exc:
        raise _bad(exc) from exc
    return {"cron": expr, "next_runs": runs, "server_zone": datetime.now().astimezone().tzname()}


# ── Notifications ───────────────────────────────────────────────────────────


@router.get("/api/notifications")
def get_notifications() -> dict[str, object]:
    from audiotheca.runtime_policy import is_air_gap

    return {**notify.public_config(), "air_gap": is_air_gap(), "history": notify.history(20)}


@router.put("/api/notifications/settings")
def put_notification_settings(body: dict = Body(...)) -> dict[str, object]:
    try:
        return notify.set_settings(notify_on=body.get("notify_on"), only_when_changed=body.get("only_when_changed"))
    except ValueError as exc:
        raise _bad(exc) from exc


@router.post("/api/notifications/targets")
def add_notification_target(body: dict = Body(...)) -> dict[str, object]:
    try:
        target = notify.add_target(str(body.get("name") or ""), str(body.get("url") or ""))
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("notification_target_add", target_id=target["id"], url=target["url_masked"])
    return target


@router.put("/api/notifications/targets/{target_id}")
def update_notification_target(target_id: str, body: dict = Body(...)) -> dict[str, object]:
    if not notify.update_target(target_id, enabled=body.get("enabled"), name=body.get("name")):
        raise HTTPException(status_code=404, detail="Target not found")
    return {"ok": True}


@router.delete("/api/notifications/targets/{target_id}")
def delete_notification_target(target_id: str) -> dict[str, object]:
    if not notify.remove_target(target_id):
        raise HTTPException(status_code=404, detail="Target not found")
    security.audit("notification_target_delete", target_id=target_id)
    return {"ok": True}


@router.post("/api/notifications/test")
async def test_notifications(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    security.rate_limiter.check("notify_test", limit=6, window_s=60.0)
    ids = body.get("target_ids")
    target_ids = [str(i) for i in ids] if isinstance(ids, list) else None
    from audiotheca.run_items import latest_stamp

    stamp = latest_stamp()
    title, text, _changed = notify.compose_run_digest(stamp) if stamp else (
        "Audiotheca test notification", "Notifications are working. Scan digests will look like this.", True)
    return await asyncio.to_thread(notify.send, f"[Test] {title}", text, target_ids=target_ids)


# ── Events: webhooks, MQTT, Home Assistant ──────────────────────────────────
# Admins only: webhooks carry signing secrets and the broker password.


@router.get("/api/events")
def get_events() -> dict[str, object]:
    from audiotheca import events
    from audiotheca.runtime_policy import is_air_gap

    security.require_admin_role("view event settings")
    return {**events.public_config(), "air_gap": is_air_gap()}


@router.post("/api/events/webhooks")
def add_event_webhook(body: dict = Body(...)) -> dict[str, object]:
    from audiotheca import events

    security.require_admin_role("add webhooks")
    try:
        hook = events.add_webhook(str(body.get("name") or ""), str(body.get("url") or ""), body.get("events"))
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("event_webhook_add", hook_id=hook["id"])
    # The secret is shown once, when the webhook is made.
    return {"id": hook["id"], "name": hook["name"], "events": hook["events"], "secret": hook["secret"]}


@router.put("/api/events/webhooks/{hook_id}")
def update_event_webhook(hook_id: str, body: dict = Body(...)) -> dict[str, object]:
    from audiotheca import events

    security.require_admin_role("change webhooks")
    if not events.update_webhook(hook_id, body):
        raise HTTPException(status_code=404, detail="Webhook not found")
    out: dict[str, object] = {"ok": True}
    if body.get("new_secret"):
        out["secret"] = events.webhook_secret(hook_id)
    return out


@router.delete("/api/events/webhooks/{hook_id}")
def delete_event_webhook(hook_id: str) -> dict[str, object]:
    from audiotheca import events

    security.require_admin_role("remove webhooks")
    if not events.remove_webhook(hook_id):
        raise HTTPException(status_code=404, detail="Webhook not found")
    security.audit("event_webhook_delete", hook_id=hook_id)
    return {"ok": True}


@router.put("/api/events/mqtt")
def put_event_mqtt(body: dict = Body(...)) -> dict[str, object]:
    from audiotheca import events

    security.require_admin_role("change MQTT settings")
    try:
        return events.save_mqtt(body)
    except (ValueError, TypeError) as exc:
        raise _bad(exc) from exc


@router.post("/api/events/test")
async def test_events() -> dict[str, object]:
    from audiotheca import events

    security.require_admin_role("send test events")
    security.rate_limiter.check("events_test", limit=6, window_s=60.0)
    results = await asyncio.to_thread(events.send_test)
    return {"results": results}


# ── Local AI models ─────────────────────────────────────────────────────────


@router.get("/api/ai-models")
def get_ai_models(refresh_gpu: bool = False) -> dict[str, object]:
    from audiotheca import ai_models

    security.require_admin_role("manage AI models")
    return ai_models.overview(refresh_gpu=refresh_gpu)


@router.put("/api/ai-models/settings")
def put_ai_model_settings(body: dict = Body(...)) -> dict[str, object]:
    from audiotheca import ai_models

    security.require_admin_role("change AI model settings")
    try:
        return ai_models.save_settings(body)
    except ValueError as exc:
        raise _bad(exc) from exc


@router.post("/api/ai-models/{model_id}/download")
def download_ai_model(model_id: str) -> dict[str, object]:
    from audiotheca import ai_models

    security.require_admin_role("download AI models")
    try:
        job = ai_models.download(model_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Unknown model") from exc
    except (LookupError, PermissionError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    security.audit("ai_model_download", model=model_id)
    return job


@router.delete("/api/ai-models/{model_id}")
def delete_ai_model(model_id: str) -> dict[str, object]:
    from audiotheca import ai_models

    security.require_admin_role("delete AI models")
    try:
        freed = ai_models.delete(model_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Unknown model") from exc
    security.audit("ai_model_delete", model=model_id, freed=freed)
    return {"freed_bytes": freed}


# ── Import pipeline ─────────────────────────────────────────────────────────


def _incoming_allowed(raw: str) -> str:
    """Incoming must be inside a library root or listed in AUDIOTHECA_INCOMING_DIRS."""
    path = Path(raw).expanduser()
    allowed = [p.strip() for p in os.environ.get("AUDIOTHECA_INCOMING_DIRS", "").split(",") if p.strip()]
    for item in allowed:
        if security.is_path_under(path, Path(item)):
            return str(security.canonical_path(path))
    return str(security.assert_library_path(raw, label="incoming"))


def _import_root(body: dict | None = None) -> Path:
    raw = str((body or {}).get("library_root") or import_pipeline.load_config().get("library_root") or "")
    if raw:
        return security.assert_library_path(raw, must_exist=True, label="library_root")
    roots = security.library_roots()
    if not roots:
        raise HTTPException(status_code=400, detail="No library root configured")
    return roots[0]


@router.get("/api/import")
async def get_import() -> dict[str, object]:
    listing = await asyncio.to_thread(import_pipeline.list_incoming)
    return {"settings": import_pipeline.public_config(), **listing}


@router.put("/api/import/settings")
def put_import_settings(body: dict = Body(...)) -> dict[str, object]:
    incoming = body.get("incoming")
    if incoming:
        incoming = _incoming_allowed(str(incoming))
    library_root = body.get("library_root")
    if library_root:
        library_root = str(security.assert_library_path(str(library_root), label="library_root"))
    threshold = body.get("auto_apply_threshold", "unset")
    enabling = threshold not in ("unset", None)
    turning_off = "auto_apply_threshold" in body and threshold is None
    redirecting = (not turning_off and import_pipeline.load_config().get("auto_apply_threshold") is not None
                   and any(body.get(key) is not None for key in ("incoming", "library_root", "default_bin")))
    # Turning auto-apply on, or changing where it files items while on, authorizes future live moves.
    if enabling:
        require_live(body, "auto-apply import", dry_run=False)
    elif redirecting:
        require_ctx_permission("live_execute")
    try:
        result = import_pipeline.save_settings(
            incoming=incoming if incoming is not None else None,
            library_root=library_root if library_root is not None else None,
            default_bin=body.get("default_bin"),
            auto_apply_threshold=threshold,
        )
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("import_settings_update", incoming=result.get("incoming"),
                   auto_apply=result.get("auto_apply_threshold"))
    return result


@router.post("/api/import/apply")
def apply_import(body: dict = Body(...)) -> dict[str, object]:
    dry_run = require_live(body, "import")
    decisions = body.get("items")
    if not isinstance(decisions, list) or not decisions:
        raise HTTPException(status_code=400, detail="items must be a list of {path, action, destination?}")
    if len(decisions) > 500:
        raise HTTPException(status_code=400, detail="At most 500 import decisions per batch. No items were processed.")
    if not all(isinstance(row, dict) for row in decisions):
        raise HTTPException(status_code=400, detail="Every import decision must be an object")
    root = _import_root(body)
    from audiotheca import transaction_ledger as ledger

    batch = ledger.new_batch_id()
    results = []
    needs_index = any(row.get("action") != "skip" and not row.get("destination") for row in decisions)
    index = import_pipeline.ScanIndex() if needs_index else None
    for row in decisions:
        try:
            results.append(import_pipeline.apply(
                str(row.get("path") or ""), str(row.get("action") or ""), library_root=root, dry_run=dry_run,
                destination=(str(row["destination"]) if row.get("destination") else None), batch_id=batch,
                index=index, revision=row.get("revision"),
            ))
        except Exception as exc:  # noqa: BLE001 - report per item
            results.append({"ok": False, "path": row.get("path"), "action": row.get("action"),
                            "error": str(getattr(exc, "detail", None) or exc)})
    skipped = sum(1 for r in results if r["ok"] and r["action"] == "skip")
    failed = sum(1 for r in results if not r["ok"])
    moves = len(results) - failed - skipped
    if not dry_run:
        security.audit("import_apply", batch_id=batch, count=moves, skipped=skipped, failed=failed)
    return {"dry_run": dry_run, "batch_id": None if dry_run or not moves else batch,
            "moves": moves, "skipped": skipped, "failed": failed, "results": results}


@router.post("/api/import/auto")
async def run_import_auto() -> dict[str, object]:
    require_ctx_permission("live_execute")
    root = _import_root()
    result = await asyncio.to_thread(import_pipeline.auto_apply, library_root=root)
    if result.get("applied"):
        security.audit("import_auto_apply", count=result["applied"], trigger="manual")
    return result


# ── Naming templates ────────────────────────────────────────────────────────


@router.get("/api/naming-template")
def get_naming_template() -> dict[str, object]:
    return {**naming_template.load_config(), "fields": list(naming_template.FIELDS),
            "presets": naming_template.PRESETS, "default": naming_template.DEFAULT_TEMPLATE}


@router.put("/api/naming-template")
def put_naming_template(body: dict = Body(...)) -> dict[str, object]:
    try:
        config = naming_template.save_config(template=str(body.get("template") or ""),
                                             enabled=bool(body.get("enabled")))
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("naming_template_update", enabled=config["enabled"], template=config["template"])
    return config


@router.post("/api/naming-template/preview")
def preview_naming_template(body: dict = Body(...)) -> dict[str, object]:
    from audiotheca.run_items import latest_stamp, load_items

    stamp = body.get("stamp") or latest_stamp()
    if stamp:
        try:
            stamp = security.normalize_stamp(str(stamp))
        except ValueError as exc:
            raise _bad(exc) from exc
    try:
        return {"stamp": stamp, **naming_template.preview(str(body.get("template") or ""),
                                                          load_items(stamp) if stamp else [])}
    except ValueError as exc:
        raise _bad(exc) from exc


# ── Vendor release monitoring ───────────────────────────────────────────────


@router.get("/api/releases")
def get_releases(include_owned: bool = Query(default=False),
                 include_dismissed: bool = Query(default=False)) -> dict[str, object]:
    return release_monitor.wanted_list(include_owned=include_owned, include_dismissed=include_dismissed)


@router.post("/api/releases/feeds")
def add_release_feed(body: dict = Body(...)) -> dict[str, object]:
    url = str(body.get("url") or "")
    security.validate_harvest_url(url)
    try:
        feed = release_monitor.add_feed(str(body.get("vendor") or ""), url)
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("release_feed_add", vendor=feed["vendor"])
    return feed


@router.delete("/api/releases/feeds/{feed_id}")
def delete_release_feed(feed_id: str) -> dict[str, object]:
    if not release_monitor.remove_feed(feed_id):
        raise HTTPException(status_code=404, detail="Feed not found")
    return {"ok": True}


@router.post("/api/releases/check")
async def check_release_feeds() -> dict[str, object]:
    from audiotheca.runtime_policy import is_air_gap

    if is_air_gap():
        raise HTTPException(status_code=403, detail="Air-gap mode active — release monitoring is disabled")
    security.rate_limiter.check("release_check", limit=4, window_s=60.0)
    return await asyncio.to_thread(release_monitor.check_feeds)


@router.put("/api/releases/entries/{entry_id}")
def mark_release_entry(entry_id: str, body: dict = Body(...)) -> dict[str, object]:
    try:
        ok = release_monitor.mark(entry_id, str(body.get("state") or ""))
    except ValueError as exc:
        raise _bad(exc) from exc
    if not ok:
        raise HTTPException(status_code=404, detail="Entry not found")
    return {"ok": True}


# ── Backups ─────────────────────────────────────────────────────────────────
# Admins only: a backup holds password hashes, the API token and signing keys.


def _backup_admin(action: str) -> None:
    from api import accounts

    who = accounts.current_identity()
    if not who.is_admin:
        security.audit("role_denied", denied_action=action, user=who.username)
        raise HTTPException(status_code=403, detail="Only an admin can manage backups. Ask an admin of this Audiotheca.")


@router.get("/api/backups")
def get_backups() -> dict[str, object]:
    from api.schedule_runner import scheduler_enabled

    _backup_admin("see backups")
    return {**backups.status(), "scheduler_enabled": scheduler_enabled()}


@router.put("/api/backups/settings")
def put_backup_settings(body: dict = Body(...)) -> dict[str, object]:
    _backup_admin("change backup settings")
    try:
        result = backups.save_settings(body)
    except (ValueError, backups.BackupError) as exc:
        raise _bad(exc) from exc
    security.audit("backup_settings", enabled=result["enabled"], cron=result["cron"], keep=result["keep"],
                   folder=result["folder_in_use"])
    return result


@router.post("/api/backups/run")
async def run_backup_now() -> dict[str, object]:
    _backup_admin("run a backup")
    try:
        result = await asyncio.to_thread(backups.create_backup, trigger="manual")
    except backups.BackupError as exc:
        raise HTTPException(status_code=409 if "already running" in str(exc) else 500, detail=str(exc)) from exc
    security.audit("backup_run", name=result["name"], size=result["size"], trigger="manual")
    return result


def _backup_file(name: str) -> Path:
    try:
        return backups.backup_path(name)
    except backups.BackupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Backup not found") from exc


@router.post("/api/backups/{name}/verify")
async def verify_backup(name: str) -> dict[str, object]:
    _backup_admin("verify a backup")
    path = _backup_file(name)
    try:
        return await asyncio.to_thread(backups.verify_backup, path)
    except backups.BACKUP_ERRORS as exc:
        raise _bad(exc) from exc


@router.get("/api/backups/{name}/download")
def download_backup(name: str) -> FileResponse:
    _backup_admin("download a backup")
    path = _backup_file(name)
    security.audit("backup_download", name=name)
    return FileResponse(path, filename=path.name, media_type="application/zip")


@router.delete("/api/backups/{name}")
def delete_backup(name: str) -> dict[str, object]:
    _backup_admin("delete a backup")
    _backup_file(name).unlink()
    security.audit("backup_delete", name=name)
    return {"ok": True}


# ── Extensions ──────────────────────────────────────────────────────────────


@router.get("/api/extensions")
def get_extensions() -> dict[str, object]:
    return extensions.describe()


@router.get("/api/extensions/catalog")
def get_extension_catalog() -> dict[str, object]:
    security.require_admin_role("browse the extension catalog")
    return extensions.catalog()


@router.post("/api/extensions/catalog")
def add_extension_catalog(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("add extension catalogs")
    try:
        return {"catalogs": extensions.add_catalog(str(body.get("url") or ""))}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 — a catalog that won't load
        raise _bad(ValueError(f"Could not load that catalog: {exc}")) from exc


@router.delete("/api/extensions/catalog")
def remove_extension_catalog(url: str) -> dict[str, object]:
    security.require_admin_role("remove extension catalogs")
    return {"catalogs": extensions.remove_catalog(url)}


@router.post("/api/extensions/install")
def install_extension(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("install extensions")
    try:
        result = extensions.install(str(body.get("id") or ""), str(body.get("source") or "builtin"))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="No such extension in that catalog") from exc
    except (PermissionError, FileExistsError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("extension_install", file=result["file"], source=result["source"], sha256=result["sha256"])
    return result


@router.put("/api/extensions/{file}")
def toggle_extension(file: str, body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("switch extensions on or off")
    try:
        extensions.set_disabled(file, not bool(body.get("enabled", True)))
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("extension_toggle", file=file, enabled=bool(body.get("enabled", True)))
    return extensions.describe()


@router.delete("/api/extensions/{file}")
def uninstall_extension(file: str) -> dict[str, object]:
    security.require_admin_role("remove extensions")
    try:
        extensions.uninstall(file)
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("extension_uninstall", file=file)
    return extensions.describe()


@router.get("/api/extensions/{name}/export/{stamp}")
def run_extension_export(name: str, stamp: str) -> PlainTextResponse:
    try:
        filename, text = extensions.run_export(name, security.normalize_stamp(stamp))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="No exporter with that name") from exc
    except ValueError as exc:
        raise _bad(exc) from exc
    except Exception as exc:  # noqa: BLE001 - extension code
        raise HTTPException(status_code=500, detail=f"Exporter failed: {exc}") from exc
    return PlainTextResponse(text, headers={"Content-Disposition": f'attachment; filename="{filename}"'})
