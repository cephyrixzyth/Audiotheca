"""Sign-in, the signed-in person's own settings and projects, and user management."""

from __future__ import annotations

from urllib.parse import quote, urlparse

from anyio import open_file
from starlette.concurrency import run_in_threadpool
from fastapi import APIRouter, Body, HTTPException, Request, Response
from fastapi.responses import FileResponse

from api import accounts, login_limits, security, server_settings, setup_code

router = APIRouter()


def _raise(exc: accounts.AccountError) -> None:
    raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


def _identity(request: Request) -> accounts.Identity:
    identity = getattr(request.state, "identity", None)
    if not isinstance(identity, accounts.Identity):
        raise HTTPException(status_code=401, detail="Sign in to continue")
    return identity


def _secure(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"


def set_session_cookie(request: Request, response: Response, value: str) -> None:
    response.set_cookie(
        key=security.SESSION_COOKIE,
        value=value,
        httponly=True,
        samesite="lax",
        secure=_secure(request),
        path="/",
        max_age=int(max(300.0, security._SESSION_TTL_S)),
    )


def _same_origin(request: Request) -> bool:
    """Sign-in forms must come from this app's own pages (no login CSRF)."""
    for header in ("origin", "referer"):
        raw = request.headers.get(header) or ""
        if not raw:
            continue
        try:
            netloc = urlparse(raw).netloc.lower()
        except ValueError:
            return False
        if not netloc:
            continue
        return security._netloc_matches_hosts(netloc, security._csrf_host_candidates(request))
    return True


def _client(request: Request) -> str:
    return security.client_address(request) or "unknown"


def _local_owner_allowed(request: Request) -> bool:
    """The desktop app / local dev talking to the API directly, not a web visitor."""
    return (
        security.is_localhost(request)
        and not security.has_proxy_secret(request)
        and security.can_bootstrap_token(request)
    )


def _setup_code_required(request: Request) -> bool:
    """The web UI needs the one-time code from the log; the desktop app does not."""
    if accounts.accounts_enabled() or _local_owner_allowed(request):
        return False
    return setup_code.current() is not None


def state_payload(request: Request) -> dict[str, object]:
    enabled = accounts.accounts_enabled()
    required = accounts.login_required()
    identity = security.request_identity(request)
    if identity is None and _local_owner_allowed(request):
        identity = accounts.LOCAL_OWNER
    if identity is None and not required:
        identity = accounts.LOCAL_OWNER
    return {
        "accounts_enabled": enabled,
        "login_required": required,
        "setup_allowed": not enabled and security.can_establish_session(request),
        "setup_code_required": _setup_code_required(request),
        "signed_in": identity is not None and identity.kind == "user",
        "user": accounts.identity_payload(identity) if identity is not None else None,
        # The sign-in page needs it too, before anyone has signed in.
        "default_language": server_settings.default_language(),
    }


@router.get("/api/auth/state")
def auth_state(request: Request) -> dict[str, object]:
    return state_payload(request)


def _start_user_session(request: Request, response: Response, identity: accounts.Identity) -> dict[str, object]:
    # Drop any older session this browser held before handing out a new one.
    old = request.cookies.get(security.SESSION_COOKIE)
    if old:
        accounts.end_session(old)
    session_id = accounts.create_session(
        identity, client=_client(request), user_agent=request.headers.get("user-agent", "")
    )
    set_session_cookie(request, response, session_id)
    return {"ok": True, "user": accounts.identity_payload(identity)}


@router.post("/api/auth/setup")
def setup_first_admin(request: Request, response: Response, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    """Create the first (admin) account. Only possible while no account exists."""
    if not _same_origin(request):
        raise HTTPException(status_code=403, detail="CSRF check failed")
    if accounts.accounts_enabled():
        raise HTTPException(status_code=409, detail="Accounts are already set up. Sign in instead.")
    if not security.can_establish_session(request):
        raise HTTPException(status_code=403, detail="Set up accounts from the Audiotheca web UI.")
    security.rate_limiter.check(f"setup:{_client(request)}", limit=10, window_s=60.0)
    if _setup_code_required(request) and not setup_code.check(body.get("setup_code")):
        security.audit("account_setup_bad_code", client=_client(request))
        raise HTTPException(
            status_code=403,
            detail=(
                "That setup code is not right. Find it in the server log: "
                "docker logs audiotheca 2>&1 | grep -i \"setup code\""
            ),
        )
    try:
        user = accounts.create_user(
            str(body.get("username") or ""),
            str(body.get("password") or ""),
            role="admin",
            display_name=str(body.get("display_name") or "") or None,
            first_admin=True,
        )
    except accounts.AccountError as exc:
        _raise(exc)
    setup_code.forget()
    security.audit("account_setup", username=user["username"], client=_client(request))
    identity = accounts.authenticate(str(body.get("username")), str(body.get("password")))
    assert identity is not None
    return _start_user_session(request, response, identity)


@router.post("/api/auth/login")
def login(request: Request, response: Response, body: dict = Body(default_factory=dict)) -> dict[str, object]:
    if not _same_origin(request):
        raise HTTPException(status_code=403, detail="CSRF check failed")
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")
    client = _client(request)
    # Pauses count failed passwords per account (and, far more loosely, per
    # address), so one person's typos never lock anyone else out.
    wait = login_limits.check(username, client)
    if wait:
        security.audit("login_paused", username=username[:64], client=client, retry_after=wait)
        raise HTTPException(
            status_code=429,
            detail=login_limits.paused_message(wait),
            headers={"Retry-After": str(wait)},
        )
    identity = accounts.authenticate(username, password)
    if identity is None:
        security.audit("login_failed", username=username[:64], client=client)
        raise HTTPException(status_code=401, detail=login_limits.failed(username, client))
    login_limits.succeeded(username)
    security.audit("login", username=identity.username, client=client)
    return _start_user_session(request, response, identity)


@router.post("/api/auth/logout")
def logout(request: Request, response: Response) -> dict[str, object]:
    cookie = request.cookies.get(security.SESSION_COOKIE)
    if cookie:
        accounts.end_session(cookie)
        with security._session_lock:
            security._sessions.pop(cookie, None)
            security._local_sessions.discard(cookie)
    response.delete_cookie(security.SESSION_COOKIE, path="/")
    return {"ok": True}


# --------------------------------------------------------------------------- me


@router.get("/api/me")
def me(request: Request) -> dict[str, object]:
    identity = _identity(request)
    return {
        "user": accounts.identity_payload(identity),
        "accounts_enabled": accounts.accounts_enabled(),
        "max_project_bytes": accounts.max_project_bytes(),
    }


@router.put("/api/me/profile")
def update_profile(request: Request, body: dict = Body(...)) -> dict[str, object]:
    identity = _identity(request)
    if identity.user_id is None:
        raise HTTPException(status_code=400, detail="Sign in to an account to change its name.")
    try:
        return accounts.update_user(identity.user_id, display_name=str(body.get("display_name") or ""))
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.put("/api/me/password")
def change_password(request: Request, response: Response, body: dict = Body(...)) -> dict[str, object]:
    identity = _identity(request)
    try:
        accounts.change_own_password(identity, str(body.get("current") or ""), str(body.get("new") or ""))
    except accounts.AccountError as exc:
        _raise(exc)
    security.audit("password_changed", username=identity.username)
    # Changing the password signs every session out, so sign this browser back in.
    refreshed = accounts.authenticate(identity.username, str(body.get("new") or ""))
    if refreshed is not None:
        session_id = accounts.create_session(refreshed, client=_client(request), user_agent=request.headers.get("user-agent", ""))
        set_session_cookie(request, response, session_id)
    return {"ok": True}


@router.post("/api/me/sessions/sign-out-others")
def sign_out_others(request: Request) -> dict[str, object]:
    identity = _identity(request)
    ended = accounts.end_other_sessions(identity, request.cookies.get(security.SESSION_COOKIE))
    return {"ok": True, "ended": ended}


@router.get("/api/me/prefs")
def get_prefs(request: Request) -> dict[str, object]:
    return accounts.read_prefs(_identity(request))


@router.put("/api/me/prefs")
def put_prefs(request: Request, body: dict = Body(...)) -> dict[str, object]:
    try:
        return accounts.write_prefs(_identity(request), body.get("values"))
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.get("/api/me/projects")
def my_projects(request: Request) -> dict[str, object]:
    return {"projects": accounts.list_projects(_identity(request)), "max_bytes": accounts.max_project_bytes()}


async def _store_project(request: Request, project_id: str | None) -> dict[str, object]:
    identity = _identity(request)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > accounts.max_project_bytes():
        raise HTTPException(status_code=413, detail="This project is larger than the upload limit.")
    name = request.query_params.get("name")
    limit = accounts.max_project_bytes()
    tmp = None
    try:
        pending = await run_in_threadpool(accounts.new_upload, identity)
        async with await open_file(pending, "xb") as handle:
            tmp = pending
            total = 0
            async for chunk in request.stream():
                total += len(chunk)
                if total > limit:
                    raise HTTPException(status_code=413, detail="This project is larger than the upload limit.")
                if chunk:
                    await handle.write(chunk)
        return await run_in_threadpool(accounts.publish_project, identity, project_id, name, tmp)
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    except OSError as exc:
        raise HTTPException(status_code=500, detail="Could not write this project. Check available disk space.") from exc
    finally:
        if tmp is not None:
            await run_in_threadpool(tmp.unlink, missing_ok=True)


@router.post("/api/me/projects")
async def create_project(request: Request) -> dict[str, object]:
    return await _store_project(request, None)


@router.put("/api/me/projects/{project_id}")
async def replace_project(project_id: str, request: Request) -> dict[str, object]:
    return await _store_project(request, project_id)


@router.get("/api/me/projects/{project_id}/file")
def project_download(project_id: str, request: Request) -> FileResponse:
    try:
        path, meta = accounts.project_file(_identity(request), project_id)
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    filename = f"{meta['name']}.audiotheca"
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}", "Cache-Control": "no-store"},
    )


@router.get("/api/me/projects/{project_id}/versions")
def project_versions(project_id: str, request: Request) -> dict[str, object]:
    try:
        return {"versions": accounts.list_versions(_identity(request), project_id)}
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.get("/api/me/projects/{project_id}/versions/{version_id}/file")
def project_version_download(project_id: str, version_id: str, request: Request) -> FileResponse:
    try:
        path, meta = accounts.version_file(_identity(request), project_id, version_id)
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    filename = f"{meta['name']} ({meta['label'] or version_id}).audiotheca"
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}", "Cache-Control": "no-store"},
    )


@router.patch("/api/me/projects/{project_id}/versions/{version_id}")
def project_version_label(project_id: str, version_id: str, request: Request, body: dict = Body(...)) -> dict[str, object]:
    try:
        return accounts.label_version(_identity(request), project_id, version_id, str(body.get("label") or ""))
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.post("/api/me/projects/{project_id}/versions/{version_id}/restore")
def project_version_restore(project_id: str, version_id: str, request: Request) -> dict[str, object]:
    try:
        return accounts.restore_version(_identity(request), project_id, version_id)
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.get("/api/me/share-targets")
def project_share_targets(request: Request) -> dict[str, object]:
    return {"accounts": accounts.share_targets(_identity(request))}


@router.get("/api/me/projects/{project_id}/shares")
def project_shares(project_id: str, request: Request) -> dict[str, object]:
    try:
        return {"shares": accounts.list_shares(_identity(request), project_id)}
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.put("/api/me/projects/{project_id}/shares")
def project_set_shares(project_id: str, request: Request, body: dict = Body(...)) -> dict[str, object]:
    try:
        return {"shares": accounts.set_shares(_identity(request), project_id, body.get("shares") or [])}
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.patch("/api/me/projects/{project_id}")
def rename_project(project_id: str, request: Request, body: dict = Body(...)) -> dict[str, object]:
    try:
        return accounts.rename_project(_identity(request), project_id, str(body.get("name") or ""))
    except accounts.AccountError as exc:
        _raise(exc)
        raise


@router.delete("/api/me/projects/{project_id}")
def remove_project(project_id: str, request: Request) -> dict[str, object]:
    try:
        accounts.delete_project(_identity(request), project_id)
    except accounts.AccountError as exc:
        _raise(exc)
    return {"ok": True}


# --------------------------------------------------------------------------- admin


def _admin(request: Request) -> accounts.Identity:
    identity = _identity(request)
    if not identity.is_admin:
        raise HTTPException(status_code=403, detail="Only an admin can manage accounts.")
    return identity


@router.get("/api/settings/language")
def language_settings(request: Request) -> dict[str, object]:
    _identity(request)
    return {"default_language": server_settings.default_language(), "languages": list(server_settings.LANGUAGES)}


@router.put("/api/settings/language")
def set_language_settings(request: Request, body: dict = Body(...)) -> dict[str, object]:
    identity = _identity(request)
    if not identity.is_admin:
        raise HTTPException(status_code=403, detail="Only an admin can set the default language.")
    try:
        code = server_settings.set_default_language(body.get("default_language"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    security.audit("default_language_set", language=code, by=identity.username or "local")
    return {"default_language": code, "languages": list(server_settings.LANGUAGES)}


@router.get("/api/users")
def users(request: Request) -> dict[str, object]:
    _admin(request)
    return {"users": accounts.list_users()}


@router.post("/api/users")
def add_user(request: Request, body: dict = Body(...)) -> dict[str, object]:
    admin = _admin(request)
    if not accounts.accounts_enabled():
        raise HTTPException(status_code=409, detail="Create the first admin account before adding people.")
    try:
        user = accounts.create_user(
            str(body.get("username") or ""),
            str(body.get("password") or ""),
            role=str(body.get("role") or "member"),
            display_name=str(body.get("display_name") or "") or None,
        )
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    security.audit("account_created", username=user["username"], role=user["role"], by=admin.username)
    return user


@router.patch("/api/users/{user_id}")
def edit_user(user_id: int, request: Request, body: dict = Body(...)) -> dict[str, object]:
    admin = _admin(request)
    try:
        user = accounts.update_user(
            user_id,
            role=str(body["role"]) if "role" in body else None,
            disabled=bool(body["disabled"]) if "disabled" in body else None,
            display_name=str(body["display_name"]) if "display_name" in body else None,
            password=str(body["password"]) if body.get("password") else None,
        )
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    security.audit(
        "account_updated",
        username=user["username"],
        by=admin.username,
        fields=sorted(k for k in body if k != "password") + (["password"] if body.get("password") else []),
    )
    return user


@router.delete("/api/users/{user_id}")
def remove_user(user_id: int, request: Request) -> dict[str, object]:
    admin = _admin(request)
    if admin.user_id == user_id:
        raise HTTPException(status_code=409, detail="You can't delete the account you are signed in with.")
    try:
        user = accounts.get_user(user_id)
        accounts.delete_user(user_id)
    except accounts.AccountError as exc:
        _raise(exc)
        raise
    security.audit("account_deleted", username=user["username"], by=admin.username)
    return {"ok": True}
