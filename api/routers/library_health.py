"""Library health: decode checks, QC, loudness reports, fake-lossless detection, volume tags and checksum watch."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, Body, HTTPException, Query
from fastapi.responses import Response

from api import security
from api.deps import require_live
from audiotheca import integrity_watch, library_health, replaygain

router = APIRouter()


def _targets(body: dict, *, label: str = "path") -> list[Path]:
    paths = body.get("paths") or ([body["root"]] if body.get("root") else [])
    if not isinstance(paths, list) or not paths:
        paths = [str(r) for r in security.library_roots()]
    if len(paths) > 5000:
        raise HTTPException(status_code=400, detail="Choose at most 5,000 files or folders at once.")
    return [security.assert_library_path(str(p), must_exist=True, label=label) for p in paths]


def _folder(raw: str | None) -> str | None:
    if not raw:
        return None
    return str(security.assert_library_path(raw, label="folder"))


# --------------------------------------------------------------------------- health checks


@router.get("/api/library-health/status")
def health_status() -> dict[str, object]:
    return library_health.status()


@router.post("/api/library-health/jobs")
def health_start(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    try:
        options = library_health.clean_options(body)
        targets = _targets(body)
        job = library_health.start(targets, options, label=str(body.get("label") or "")[:80])
    except library_health.HealthError as exc:
        raise HTTPException(status_code=409 if "already running" in str(exc) else 400, detail=str(exc)) from exc
    security.audit("library_health_start", targets=len(targets))
    return job


@router.get("/api/library-health/jobs/{job_id}")
def health_job(job_id: str) -> dict[str, object]:
    job = library_health.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That health check is no longer known.")
    return job


@router.post("/api/library-health/jobs/{job_id}/cancel")
def health_cancel(job_id: str) -> dict[str, object]:
    job = library_health.cancel(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That health check is no longer known.")
    return job


@router.get("/api/library-health/results")
def health_results(
    folder: str | None = Query(default=None),
    issue: str | None = Query(default=None),
    status: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
) -> dict[str, object]:
    if issue and issue not in library_health.ISSUES:
        raise HTTPException(status_code=400, detail="Unknown issue")
    if status and status not in library_health.SEVERITY_ORDER:
        raise HTTPException(status_code=400, detail="Unknown status")
    return library_health.query(folder=_folder(folder), issue=issue, status=status, search=search, limit=limit,
                                offset=offset)


@router.get("/api/library-health/file")
def health_file(path: str = Query(...)) -> dict[str, object]:
    target = security.assert_library_path(path, label="path")
    return {"path": str(target), "result": library_health.stored(target)}


@router.post("/api/library-health/check-file")
async def health_check_now(body: dict = Body(...)) -> dict[str, object]:
    target = security.assert_library_path(str(body.get("path") or ""), must_exist=True, label="path")
    if not target.is_file():
        raise HTTPException(status_code=400, detail="Choose a file")
    try:
        options = library_health.clean_options(body)
    except library_health.HealthError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    result = await asyncio.to_thread(library_health.check_file, target, options)
    library_health._save([result])
    return result


@router.get("/api/library-health/folders")
def health_folders(folder: str | None = Query(default=None), recursive: bool = Query(default=True)) -> dict[str, object]:
    return library_health.folder_report(_folder(folder), recursive=recursive)


@router.get("/api/library-health/export")
def health_export(
    format: str = Query(default="csv", pattern="^(csv|json|dr)$"),  # noqa: A002 - query name
    folder: str | None = Query(default=None),
    issue: str | None = Query(default=None),
) -> Response:
    text, media = library_health.export(format, folder=_folder(folder), issue=issue)
    name = {"csv": "library-health.csv", "json": "library-health.json", "dr": "dynamic-range-log.txt"}[format]
    return Response(text, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/api/library-health/forget")
def health_forget(body: dict = Body(...)) -> dict[str, object]:
    paths = [str(security.assert_library_path(str(p), label="path")) for p in (body.get("paths") or [])]
    return {"removed": library_health.forget(paths)}


# --------------------------------------------------------------------------- volume tags


@router.get("/api/replaygain/presets")
def rg_presets() -> dict[str, object]:
    return {"presets": replaygain.PRESETS, "formats": sorted(replaygain.WRITABLE_EXTS)}


@router.post("/api/replaygain/plan")
async def rg_plan(body: dict = Body(...)) -> dict[str, object]:
    try:
        options = replaygain.clean_options(body)
    except replaygain.ReplayGainError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    targets = _targets(body)
    return await asyncio.to_thread(replaygain.plan, targets, options)


@router.post("/api/replaygain/apply")
async def rg_apply(body: dict = Body(...)) -> dict[str, object]:
    require_live(body, "volume tag write", dry_run=False)
    try:
        options = replaygain.clean_options(body)
    except replaygain.ReplayGainError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    targets = _targets(body)
    for target in targets:
        if security.path_is_read_only(target if target.is_dir() else target.parent):
            raise HTTPException(status_code=409, detail=f"{target} is read-only, so tags cannot be written. "
                                + security.READ_ONLY_LIBRARY_HINT)
    planned = await asyncio.to_thread(replaygain.plan, targets, options)
    result = await asyncio.to_thread(replaygain.apply, planned)
    security.audit("replaygain_apply", written=result["written"], failed=len(result["failed"]), batch=result["batch"],
                   mode=options["mode"], target=options["target_lufs"])
    return {**result, "summary": planned["summary"]}


@router.get("/api/replaygain/batches")
def rg_batches() -> dict[str, object]:
    return {"batches": replaygain.list_batches()}


@router.post("/api/replaygain/batches/{batch}/undo")
def rg_undo(batch: str, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    require_live(body, "volume tag undo", dry_run=False)
    try:
        result = replaygain.undo(batch)
    except (replaygain.ReplayGainError, OSError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("replaygain_undo", batch=batch, restored=result["restored"], conflicts=len(result["conflicts"]))
    return result


# --------------------------------------------------------------------------- checksum watch (bit rot)


@router.get("/api/integrity")
def integrity_summary() -> dict[str, object]:
    from api.schedule_runner import scheduler_enabled

    return {**integrity_watch.summary(), "scheduler_enabled": scheduler_enabled()}


@router.put("/api/integrity/settings")
def integrity_settings(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change checksum watch settings")
    if body.get("roots"):
        body = {**body, "roots": [str(security.assert_library_path(str(r), must_exist=True, label="folder"))
                                  for r in body["roots"]]}
    try:
        settings = integrity_watch.save_settings(body)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("integrity_settings", enabled=settings["enabled"], cron=settings["cron"])
    return integrity_watch.summary()


@router.post("/api/integrity/run")
def integrity_run(body: dict = Body(default_factory=dict)) -> dict[str, object]:
    security.require_admin_role("run a checksum check")
    settings = integrity_watch.load_settings()
    if body.get("paths") or body.get("root"):
        roots = _targets(body, label="folder")
    else:
        roots = integrity_watch.scheduled_roots(settings)
    roots = [r for r in roots if r.is_dir()]
    try:
        job = integrity_watch.start(roots, trigger="manual", settings=settings)
    except integrity_watch.IntegrityError as exc:
        raise HTTPException(status_code=409 if "already" in str(exc) else 400, detail=str(exc)) from exc
    security.audit("integrity_run", roots=len(roots))
    return job


@router.get("/api/integrity/jobs/{job_id}")
def integrity_job(job_id: str) -> dict[str, object]:
    job = integrity_watch.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That checksum run is no longer known.")
    return job


@router.post("/api/integrity/jobs/{job_id}/cancel")
def integrity_cancel(job_id: str) -> dict[str, object]:
    security.require_admin_role("stop a checksum check")
    job = integrity_watch.cancel(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="That checksum run is no longer known.")
    return job


@router.get("/api/integrity/problems")
def integrity_problems(kind: str | None = Query(default=None), limit: int = Query(default=500, ge=1, le=5000)
                       ) -> dict[str, object]:
    kinds = [kind] if kind else None
    return {"problems": integrity_watch.problems(kinds=kinds, limit=limit)}


@router.post("/api/integrity/resolve")
async def integrity_resolve(body: dict = Body(...)) -> dict[str, object]:
    security.require_admin_role("change checksum records")
    paths = body.get("paths") or []
    if not isinstance(paths, list) or not paths:
        raise HTTPException(status_code=400, detail="paths list required")
    checked = [str(security.assert_library_path(str(p), label="path")) for p in paths[:5000]]
    try:
        result = await asyncio.to_thread(integrity_watch.resolve, checked, str(body.get("action") or ""))
    except integrity_watch.IntegrityError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("integrity_resolve", choice=body.get("action"), files=result["done"])
    return result


@router.get("/api/integrity/manifest")
def integrity_manifest(root: str = Query(...), algo: str = Query(default="sha256", pattern="^(sha256|md5|sfv)$")
                       ) -> Response:
    folder = security.assert_library_path(root, must_exist=True, label="folder")
    text = integrity_watch.export_manifest(folder, algo)
    ext = {"sha256": "sha256", "md5": "md5", "sfv": "sfv"}[algo]
    name = (folder.name or "library") + "." + ext
    return Response(text, media_type="text/plain", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.post("/api/integrity/verify-file")
async def integrity_verify_file(body: dict = Body(...)) -> dict[str, object]:
    target = security.assert_library_path(str(body.get("path") or ""), must_exist=True, label="path")
    try:
        return await asyncio.to_thread(integrity_watch.verify_checksum_file, target)
    except (integrity_watch.IntegrityError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
