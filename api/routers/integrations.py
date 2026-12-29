"""Integrations with other apps: the Noctiflux processing server and OSC out."""

from __future__ import annotations

from fastapi import APIRouter, Body, HTTPException, Query, Request

from api import security
from api.deps import require_live
from audiotheca import noctiflux, osc_out

router = APIRouter()
PREFIX = "/api/integrations/noctiflux"


def _bad(exc: Exception) -> HTTPException:
    if isinstance(exc, noctiflux.NoctifluxError):
        return HTTPException(status_code=502, detail=str(exc))
    if isinstance(exc, KeyError):
        return HTTPException(status_code=404, detail="Job not found")
    return HTTPException(status_code=400, detail=str(getattr(exc, "detail", None) or exc))


def _air_gap() -> bool:
    try:
        from audiotheca.runtime_policy import is_air_gap
    except ImportError:
        return False
    return bool(is_air_gap())


@router.get(PREFIX)
def get_noctiflux() -> dict[str, object]:
    return {**noctiflux.public_config(), "air_gap": _air_gap()}


@router.put(f"{PREFIX}/settings")
def put_settings(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change Noctiflux settings")
    try:
        result = noctiflux.update_settings(body)
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_settings", fields=sorted(k for k in body if k != "token"),
                   token_changed="token" in body)
    return result


@router.post(f"{PREFIX}/test")
def test_connection() -> dict[str, object]:
    security.rate_limiter.check("noctiflux_test", limit=10, window_s=60.0)
    try:
        return noctiflux.test_connection()
    except noctiflux.NoctifluxError as exc:
        return {"ok": False, "error": str(exc), "status": exc.status}


@router.get(f"{PREFIX}/blueprints")
def get_blueprints() -> dict[str, object]:
    try:
        return noctiflux.blueprint_status()
    except noctiflux.NoctifluxError as exc:
        raise _bad(exc) from exc


@router.get(f"{PREFIX}/blueprints/{{use_case}}/preview")
def preview_blueprint(use_case: str) -> dict[str, object]:
    try:
        return noctiflux.build_blueprint(use_case)
    except ValueError as exc:
        raise _bad(exc) from exc


@router.post(f"{PREFIX}/blueprints/install")
def install_blueprints(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    security.require_admin_role("install Noctiflux blueprints")
    use_cases = body.get("use_cases") or None
    if use_cases is not None and not isinstance(use_cases, list):
        raise HTTPException(status_code=400, detail="use_cases must be a list")
    try:
        result = noctiflux.install_blueprints([str(u) for u in use_cases] if use_cases else None)
    except (ValueError, noctiflux.NoctifluxError) as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_blueprints_installed", count=result["installed"])
    return result


@router.put(f"{PREFIX}/blueprints/{{use_case}}")
def choose_blueprint(use_case: str, body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("choose a Noctiflux blueprint")
    try:
        return noctiflux.set_blueprint(use_case, body.get("id") or None)
    except ValueError as exc:
        raise _bad(exc) from exc


@router.put(f"{PREFIX}/routes")
def put_routes(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change Noctiflux routes")
    routes = body.get("routes") or []
    if not isinstance(routes, list) or not all(isinstance(route, dict) for route in routes):
        raise HTTPException(status_code=400, detail="routes must be a list of objects")
    for route in routes:
        if not isinstance(route.get("match") or {}, dict):
            raise HTTPException(status_code=400, detail="match must be an object")
        for under in (route.get("match") or {}).get("under") or []:
            security.assert_library_path(str(under), label="route folder")
    try:
        result = noctiflux.save_routes(body.get("routes") or [])
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_routes", count=len(result["routes"]))
    return result


def _paths(body: dict) -> list[str]:
    paths = body.get("paths") or []
    if not isinstance(paths, list) or not paths:
        raise HTTPException(status_code=400, detail="paths must be a non-empty list")
    if len(paths) > 5000:
        raise HTTPException(status_code=400, detail="Send at most 5000 files at a time")
    return [str(p) for p in security.assert_library_paths([str(p) for p in paths], label="path")]


@router.post(f"{PREFIX}/plan")
def plan(body: dict = Body(...)) -> dict[str, object]:
    paths = _paths(body)
    try:
        return noctiflux.plan_routes(paths, routes=body.get("routes"))
    except ValueError as exc:
        raise _bad(exc) from exc


@router.post(f"{PREFIX}/send")
def send(body: dict = Body(...)) -> dict[str, object]:
    """Send files. Either ``items`` ([{path, use_case, mode?, worker?}]), ``paths`` with one
    ``use_case``, or ``paths`` with ``routed: true`` to follow the routing rules."""
    dry_run = body.get("dry_run", True) is not False
    require_live(body, "Noctiflux send", dry_run=dry_run)
    if body.get("items"):
        raw = body["items"]
        if not isinstance(raw, list) or len(raw) > 5000 or not all(isinstance(i, dict) for i in raw):
            raise HTTPException(status_code=400, detail="items must be a list of at most 5000 objects")
        checked = security.assert_library_paths([str(i.get("path") or "") for i in raw], label="path")
        items = [{**i, "path": str(p)} for i, p in zip(raw, checked)]
    elif body.get("routed"):
        planned = noctiflux.plan_routes(_paths(body))
        items = [{"path": p["path"], **s} for p in planned["planned"] for s in p["sends"]]
        if not items:
            raise HTTPException(status_code=400, detail="No routing rule matches these files")
    else:
        use_case = str(body.get("use_case") or "")
        items = [{"path": p, "use_case": use_case, "mode": body.get("mode"), "worker": body.get("worker")}
                 for p in _paths(body)]
    try:
        result = noctiflux.send(items, dry_run=dry_run)
    except (ValueError, noctiflux.NoctifluxError) as exc:
        raise _bad(exc) from exc
    if not dry_run:
        security.audit("noctiflux_send", files=len(items), sent=result.get("sent"))
    return result


@router.get(f"{PREFIX}/jobs")
def jobs(state: str | None = Query(default=None), limit: int = Query(default=200, ge=1, le=2000)) -> dict[str, object]:
    return noctiflux.list_jobs(state=state, limit=limit)


@router.post(f"{PREFIX}/jobs/refresh")
def refresh(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    security.rate_limiter.check("noctiflux_refresh", limit=30, window_s=60.0)
    try:
        return noctiflux.refresh(body.get("ids") or None)
    except noctiflux.NoctifluxError as exc:
        raise _bad(exc) from exc


@router.post(f"{PREFIX}/jobs/{{job_id}}/apply")
def apply(job_id: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "Noctiflux apply", dry_run=False)
    try:
        result = noctiflux.apply(job_id, mode=body.get("mode") or None)
    except (KeyError, ValueError) as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_apply", job_id=job_id, mode=result.get("mode"))
    return result


@router.post(f"{PREFIX}/jobs/{{job_id}}/discard")
def discard(job_id: str) -> dict[str, object]:
    try:
        result = noctiflux.discard(job_id)
    except (KeyError, ValueError) as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_discard", job_id=job_id)
    return result


@router.post(f"{PREFIX}/jobs/{{job_id}}/retry")
def retry(job_id: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "Noctiflux retry", dry_run=False)
    try:
        return noctiflux.retry(job_id)
    except (KeyError, ValueError, noctiflux.NoctifluxError) as exc:
        raise _bad(exc) from exc


@router.get(f"{PREFIX}/batches")
def batches(limit: int = Query(default=50, ge=1, le=500)) -> dict[str, object]:
    return {"batches": noctiflux.list_batches(limit)}


@router.put(f"{PREFIX}/automation")
def put_automation(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change Noctiflux automatic sends")
    if "folders" in body:
        folders = body.get("folders") or []
        if not isinstance(folders, list) or len(folders) > 50:
            raise HTTPException(status_code=400, detail="folders must be a list of at most 50")
        body = {**body, "folders": [str(p) for p in security.assert_library_paths(
            [str(f) for f in folders], must_exist=True, label="watch folder")]}
    try:
        result = noctiflux.update_automation(body)
    except ValueError as exc:
        raise _bad(exc) from exc
    security.audit("noctiflux_automation", fields=sorted(body), enabled=result["automation"]["enabled"])
    return result


@router.post(f"{PREFIX}/automation/run")
def run_automation(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Run the watch-folder pass now. Dry run by default: shows what would be sent."""
    security.require_admin_role("run Noctiflux automatic sends")
    dry_run = body.get("dry_run", True) is not False
    require_live(body, "Noctiflux automatic send", dry_run=dry_run)
    security.rate_limiter.check("noctiflux_auto_run", limit=10, window_s=60.0)
    folders = (noctiflux.load_config().get("automation") or {}).get("folders") or []
    security.assert_library_paths([str(f) for f in folders], must_exist=True, label="watch folder")
    result = noctiflux.auto_pass(dry_run=dry_run, force=True)
    if not dry_run and result.get("sent"):
        security.audit("noctiflux_auto_send", sent=result["sent"], batch=result.get("batch"), trigger="manual")
    return result


@router.post(f"{PREFIX}/ask")
def ask(request: Request, body: dict = Body(...)) -> dict[str, object]:
    """Read-only questions from the Audiotheca element plugin running inside Noctiflux.
    The path is the one Noctiflux sees; it is mapped back and must be inside a library folder."""
    from api import accounts
    from audiotheca import noctiflux_ask

    security.rate_limiter.check("noctiflux_ask", limit=600, window_s=60.0)
    raw = str(body.get("path") or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="path is required")
    checks = body.get("checks") or list(noctiflux_ask.CHECKS)
    if not isinstance(checks, list):
        raise HTTPException(status_code=400, detail="checks must be a list")
    keep_tags = body.get("keep_tags")
    if keep_tags is not None and (not isinstance(keep_tags, list) or len(keep_tags) > 50):
        raise HTTPException(status_code=400, detail="keep_tags must be a list")
    try:
        keep_rating = int(body.get("keep_rating", 4))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="keep_rating must be 0 to 5") from None
    local = noctiflux.to_local(raw, noctiflux.load_config().get("mappings") or [])
    path = security.assert_library_path(local, label="path")
    identity = getattr(request.state, "identity", None)
    if not isinstance(identity, accounts.Identity):
        identity = accounts.current_identity()
    try:
        answer = noctiflux_ask.ask(path, [str(c) for c in checks], owner=identity.storage_key,
                                   keep_rating=max(0, min(5, keep_rating)),
                                   keep_tags=[str(t) for t in keep_tags] if keep_tags is not None else None)
    except ValueError as exc:
        raise _bad(exc) from exc
    return {**answer, "asked_path": raw}


@router.post(noctiflux.CALLBACK_PATH + "/{secret}")
def callback(secret: str, request: Request, job: str = Query(default="")) -> dict[str, object]:
    """Called by the last step of an Audiotheca blueprint. Public, but needs the per-install
    secret in the path; it only triggers a status check, so its contents are never trusted."""
    security.rate_limiter.check(f"noctiflux_callback:{security._client_host(request)}", limit=120, window_s=60.0)
    if not noctiflux.check_callback_secret(secret):
        security.audit("noctiflux_callback_rejected", client=security._client_host(request))
        raise HTTPException(status_code=404, detail="Not found")
    job_id = "".join(ch for ch in job if ch.isalnum())[:32]
    if not job_id:
        return {"ok": True, "refreshed": False}
    try:
        return noctiflux.nudge(job_id)
    except noctiflux.NoctifluxError as exc:
        return {"ok": False, "error": str(exc)}


# ── OSC out (Eidolarium and other OSC apps) ─────────────────────────────────
OSC_PREFIX = "/api/integrations/osc"


@router.get(OSC_PREFIX)
def get_osc() -> dict[str, object]:
    return {**osc_out.load_config(), "air_gap": _air_gap()}


@router.put(f"{OSC_PREFIX}/settings")
def put_osc_settings(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change OSC out settings")
    try:
        result = osc_out.update_settings(body)
    except osc_out.OscError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("osc_out_settings", fields=sorted(body))
    return result


@router.post(f"{OSC_PREFIX}/send")
def post_osc_send(body: dict = Body(...)) -> dict[str, object]:
    # Continuous mixer movement can post one batch per 20 ms tick. Bound
    # bursts while leaving room for scheduling jitter during live playback.
    security.rate_limiter.check("osc_out_send", limit=60, window_s=1.0)
    try:
        return osc_out.send(body.get("messages"), local_only=_air_gap())
    except osc_out.OscError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post(f"{OSC_PREFIX}/loopback")
def osc_loopback() -> dict[str, int]:
    security.rate_limiter.check("osc_loopback", limit=10, window_s=60.0)
    try:
        return osc_out.loopback_test()
    except (OSError, osc_out.OscError) as exc:
        raise HTTPException(status_code=503, detail="Server UDP self-test failed.") from exc


# ── OSC in (controller apps on a tablet or phone) ───────────────────────────
OSC_IN_PREFIX = "/api/integrations/osc-in"


@router.get(OSC_IN_PREFIX)
def get_osc_in() -> dict[str, object]:
    from audiotheca import osc_in

    return {**osc_in.load_config(), **osc_in.status}


@router.put(f"{OSC_IN_PREFIX}/settings")
def put_osc_in_settings(body: dict = Body(...)) -> dict[str, object]:
    from audiotheca import osc_in

    security.require_admin_role("change OSC in settings")
    try:
        result = osc_in.save_config(body)
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("osc_in_settings", fields=sorted(body))
    return result


@router.get(f"{OSC_IN_PREFIX}/messages")
async def get_osc_in_messages(after: int = 0, wait: float = 20.0) -> dict[str, object]:
    import asyncio

    from audiotheca import osc_in

    return await asyncio.to_thread(osc_in.messages_after, after, wait)
