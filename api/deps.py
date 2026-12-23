"""Shared helpers for API routers."""
from __future__ import annotations

from fastapi import HTTPException

from api import security

# Shared mutable state for library watcher (set by server lifespan).
library_watcher = None


def require_ctx_permission(action: str) -> None:
    """The admin role and the install's admin gate (AUDIOTHECA_REQUIRE_ADMIN), without a confirmation.

    Only for the few live steps that have nothing to confirm. Everything else uses require_live."""
    from audiotheca.ctx_prof import require_permission

    try:
        require_permission(action)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


def require_live(
    body: dict,
    action: str,
    *,
    gate: str = "live_execute",
    dry_run: bool | None = None,
    default_dry_run: bool = True,
    writable: bool = True,
) -> bool:
    """The one check for a request that can change files. Returns whether it is a dry run.

    A dry run passes. A live run needs all of: ``confirm_live: true`` in the body, an
    admin account, the install's admin gate, and (unless the action writes outside the
    library) a library that is not mounted read-only.

    ``dry_run`` forces the mode for routes that are always live; otherwise it is read
    from the body's ``dry_run`` and defaults to a dry run.
    """
    if dry_run is None:
        dry_run = security.parse_dry_run(body.get("dry_run"), default=default_dry_run)
    if dry_run:
        return True
    if body.get("confirm_live") is not True:
        raise HTTPException(status_code=400, detail=f"Live {action} requires confirm_live: true in request body")
    security.require_admin_role(f"live {action}")
    require_ctx_permission(gate)
    if writable:
        security.require_writable_library()
    return False


def parse_live_execute(body: dict, *, action: str) -> tuple[bool, str | None]:
    dry_run = require_live(body, action)
    root_raw = body.get("root")
    root = str(security.assert_library_path(root_raw, label="root")) if root_raw else None
    return dry_run, root


def run_items_from_sqlite(stamp: str) -> bool:
    try:
        from audiotheca.job_store import run_has_sqlite_data

        return run_has_sqlite_data(stamp)
    except Exception:
        return False
