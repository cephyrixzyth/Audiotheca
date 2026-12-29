"""Play counts and scrobbling, offsite library copies with rclone, and per-product update checks."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Body, HTTPException, Query, Request

from api import scrobble, security
from api.deps import require_live
from audiotheca import license_vault, offsite_sync, product_updates

router = APIRouter()


def _owner(request: Request) -> str:
    from api.routers.library_marks import _owner as marks_owner

    return marks_owner(request)


def _guard(call):  # type: ignore[no-untyped-def]
    try:
        return call()
    except (scrobble.ScrobbleError, offsite_sync.SyncError, product_updates.UpdateError, ValueError,
            license_vault.VaultUnavailable) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# --------------------------------------------------------------------------- plays and scrobbling


@router.get("/api/scrobble")
def scrobble_status(request: Request) -> dict[str, object]:
    return scrobble.accounts(_owner(request))


@router.put("/api/scrobble/listenbrainz")
def scrobble_listenbrainz(request: Request, body: dict = Body(...)) -> dict[str, object]:
    result = _guard(lambda: scrobble.connect_listenbrainz(_owner(request), str(body.get("token") or "")))
    security.audit("scrobble_connect", service="listenbrainz")
    return result


@router.post("/api/scrobble/lastfm/start")
def scrobble_lastfm_start(request: Request, body: dict = Body(...)) -> dict[str, object]:
    return _guard(lambda: scrobble.lastfm_start(_owner(request), str(body.get("api_key") or "").strip(),
                                                str(body.get("api_secret") or "").strip()))


@router.post("/api/scrobble/lastfm/finish")
def scrobble_lastfm_finish(request: Request) -> dict[str, object]:
    result = _guard(lambda: scrobble.lastfm_finish(_owner(request)))
    security.audit("scrobble_connect", service="lastfm")
    return result


@router.delete("/api/scrobble/{service}")
def scrobble_disconnect(request: Request, service: str) -> dict[str, object]:
    if service not in {"listenbrainz", "lastfm", "lastfm_pending"}:
        raise HTTPException(status_code=404, detail="Unknown service")
    security.audit("scrobble_disconnect", service=service)
    return scrobble.disconnect(_owner(request), service)


@router.post("/api/scrobble/now-playing")
async def scrobble_now_playing(request: Request, body: dict = Body(...)) -> dict[str, object]:
    path = str(security.assert_library_path(str(body.get("path") or ""), label="path"))
    owner = _owner(request)
    return await asyncio.to_thread(scrobble.now_playing, owner, path, duration=body.get("duration"),
                                   meta=body.get("meta") if isinstance(body.get("meta"), dict) else None)


@router.post("/api/scrobble/play")
async def scrobble_play(request: Request, body: dict = Body(...)) -> dict[str, object]:
    """The player calls this when a track stops or ends, with how long it actually played."""
    path = str(security.assert_library_path(str(body.get("path") or ""), label="path"))
    owner = _owner(request)
    try:
        played = float(body.get("played") or 0)
        duration = float(body["duration"]) if body.get("duration") else None
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="played and duration are seconds") from exc
    return await asyncio.to_thread(scrobble.record_play, owner, path, played=played, duration=duration,
                                   started_at=body.get("started_at"),
                                   meta=body.get("meta") if isinstance(body.get("meta"), dict) else None)


@router.post("/api/scrobble/flush")
async def scrobble_flush(request: Request) -> dict[str, object]:
    owner = _owner(request)
    return await asyncio.to_thread(scrobble.flush, owner)


@router.get("/api/plays")
def plays_history(request: Request, order: str = "recent", limit: int = Query(200, ge=1, le=2000)) -> dict[str, object]:
    return {"plays": scrobble.history(_owner(request), limit=limit, order=order)}


@router.post("/api/plays/lookup")
def plays_lookup(request: Request, body: dict = Body(...)) -> dict[str, object]:
    return {"items": scrobble.play_counts(_owner(request), [str(p) for p in (body.get("paths") or [])][:2000])}


# --------------------------------------------------------------------------- offsite copies


@router.get("/api/offsite")
def offsite_status() -> dict[str, object]:
    security.require_admin_role()
    return offsite_sync.status()


@router.put("/api/offsite/targets")
def offsite_save(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role()

    def check(raw: str) -> str:
        return str(security.assert_library_path(raw, must_exist=True, label="source folder"))

    target = _guard(lambda: offsite_sync.save_target(body, check_source=check))
    security.audit("offsite_target_save", target=target["id"], dest=target["dest"], mode=target["mode"])
    return target


@router.delete("/api/offsite/targets/{target_id}")
def offsite_delete(target_id: str) -> dict[str, object]:
    security.require_admin_role()
    security.audit("offsite_target_delete", target=target_id)
    return {"deleted": offsite_sync.delete_target(target_id)}


@router.post("/api/offsite/targets/{target_id}/run")
def offsite_run(target_id: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    security.require_admin_role()
    dry = body.get("dry_run", True) is not False
    if not dry:
        require_live(body, "offsite copy", dry_run=False)
    job = _guard(lambda: offsite_sync.start(target_id, dry_run=dry))
    security.audit("offsite_run", target=target_id, dry_run=dry)
    return job


@router.get("/api/offsite/jobs/{job_id}")
def offsite_job(job_id: str) -> dict[str, object]:
    security.require_admin_role()
    job = offsite_sync.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="No such job")
    return job


@router.post("/api/offsite/jobs/{job_id}/cancel")
def offsite_cancel(job_id: str) -> dict[str, object]:
    security.require_admin_role()
    return {"cancelled": offsite_sync.cancel(job_id)}


# --------------------------------------------------------------------------- update checks


@router.get("/api/product-updates")
def updates_overview() -> dict[str, object]:
    return product_updates.overview()


@router.put("/api/product-updates/source")
def updates_source(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role()
    key = str(body.get("key") or "")
    if not key or len(key) > 300:
        raise HTTPException(status_code=400, detail="key is required")
    source = body.get("source")
    return _guard(lambda: product_updates.set_source(key, source if isinstance(source, dict) else None))


@router.put("/api/product-updates/schedule")
def updates_schedule(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role()
    return _guard(lambda: product_updates.save_schedule(bool(body.get("enabled")), str(body.get("cron") or "0 9 * * 1")))


@router.post("/api/product-updates/check")
async def updates_check(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    keys = [str(k) for k in (body.get("keys") or [])] or None
    return await asyncio.to_thread(product_updates.check, keys)
