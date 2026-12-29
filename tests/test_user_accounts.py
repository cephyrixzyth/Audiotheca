"""User accounts: first-run setup, sign-in, roles and per-user saved work."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api import accounts, login_limits, security
from api.deps import require_live
from api.server import app

PROXY = {security.PROXY_SECRET_HEADER: "proxy-secret-for-tests"}
SETUP_CODE = "ABCDE-FGH23"


@pytest.fixture(autouse=True)
def _web_proxy(monkeypatch, api_token):
    """Look like the Docker web UI: requests arrive through nginx with the proxy secret."""
    monkeypatch.setenv("AUDIOTHECA_PROXY_SECRET", "proxy-secret-for-tests")
    monkeypatch.setenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", "1")
    monkeypatch.setattr(security, "is_localhost", lambda _request: True)
    security._sessions.clear()
    security._local_sessions.clear()
    security._tickets.clear()
    security.rate_limiter._hits.clear()
    login_limits.reset()
    monkeypatch.setenv("AUDIOTHECA_SETUP_CODE", SETUP_CODE)
    yield
    security._sessions.clear()
    security._local_sessions.clear()


def web() -> TestClient:
    client = TestClient(app)
    client.headers.update(PROXY)
    return client


def setup_admin(client: TestClient, username="chris", password="correct horse 1") -> None:
    res = client.post(
        "/api/auth/setup", json={"username": username, "password": password, "setup_code": SETUP_CODE}
    )
    assert res.status_code == 200, res.text


def test_open_workspace_until_first_account():
    client = web()
    state = client.get("/api/auth/state").json()
    assert state["accounts_enabled"] is False
    assert state["login_required"] is False
    assert state["setup_allowed"] is True
    assert client.post("/api/auth/session").status_code == 200
    assert client.get("/api/runs").status_code == 200


def test_setup_creates_admin_and_then_login_is_required():
    admin = web()
    setup_admin(admin)
    state = admin.get("/api/auth/state").json()
    assert state["signed_in"] is True
    assert state["user"]["role"] == "admin"
    assert state["user"]["owner"] is True
    assert admin.get("/api/runs").status_code == 200

    stranger = web()
    assert stranger.get("/api/auth/state").json()["login_required"] is True
    # An anonymous proxy session is no longer handed out.
    assert stranger.post("/api/auth/session").status_code == 401
    assert stranger.get("/api/runs").status_code == 401
    # Setup can't be run a second time.
    assert stranger.post("/api/auth/setup", json={"username": "evil", "password": "12345678x"}).status_code == 409


def test_old_anonymous_proxy_session_stops_working_once_accounts_exist():
    old = web()
    assert old.post("/api/auth/session").status_code == 200
    assert old.get("/api/runs").status_code == 200
    setup_admin(web())
    assert old.get("/api/runs").status_code == 401


def test_bearer_token_still_works_with_accounts(api_token):
    setup_admin(web())
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})
    assert client.get("/api/runs").status_code == 200
    assert client.get("/api/me").json()["user"]["kind"] == "local"


def test_login_logout_and_wrong_password():
    setup_admin(web())
    client = web()
    bad = client.post("/api/auth/login", json={"username": "chris", "password": "nope nope"})
    assert bad.status_code == 401
    unknown = client.post("/api/auth/login", json={"username": "ghost", "password": "nope nope"})
    assert unknown.status_code == 401
    ok = client.post("/api/auth/login", json={"username": "CHRIS", "password": "correct horse 1"})
    assert ok.status_code == 200
    assert ok.json()["user"]["username"] == "chris"
    cookie = client.cookies.get(security.SESSION_COOKIE)
    assert cookie and cookie.startswith("u.")
    assert client.get("/api/runs").status_code == 200
    assert client.post("/api/auth/logout").status_code == 200
    client.cookies.set(security.SESSION_COOKIE, cookie)
    assert client.get("/api/runs").status_code == 401


def test_login_rejects_cross_site_form():
    setup_admin(web())
    client = web()
    res = client.post(
        "/api/auth/login",
        json={"username": "chris", "password": "correct horse 1"},
        headers={"Origin": "https://evil.example"},
    )
    assert res.status_code == 403


def test_session_ids_are_stored_hashed():
    admin = web()
    setup_admin(admin)
    cookie = admin.cookies.get(security.SESSION_COOKIE)
    raw = accounts.db_path().read_bytes()
    assert cookie.encode() not in raw
    assert b"correct horse 1" not in raw


def test_admin_manages_members_and_members_cannot():
    admin = web()
    setup_admin(admin)
    created = admin.post("/api/users", json={"username": "sam", "password": "sam-password", "role": "member"})
    assert created.status_code == 200, created.text
    sam_id = created.json()["id"]
    assert admin.post("/api/users", json={"username": "sam", "password": "another-pw"}).status_code == 409
    assert admin.post("/api/users", json={"username": "x", "password": "another-pw"}).status_code == 400
    assert admin.post("/api/users", json={"username": "shorty", "password": "short"}).status_code == 400

    sam = web()
    assert sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"}).status_code == 200
    assert sam.get("/api/users").status_code == 403
    assert sam.post("/api/users", json={"username": "eve", "password": "eve-password"}).status_code == 403
    # Members can't change the shared library.
    assert sam.put("/api/security/library-roots", json={"roots": ["Z:\\lib"]}).status_code == 403

    # Disabling signs Sam out straight away.
    assert admin.patch(f"/api/users/{sam_id}", json={"disabled": True}).status_code == 200
    assert sam.get("/api/runs").status_code == 401
    assert web().post("/api/auth/login", json={"username": "sam", "password": "sam-password"}).status_code == 401

    assert admin.delete(f"/api/users/{sam_id}").status_code == 200
    assert [u["username"] for u in admin.get("/api/users").json()["users"]] == ["chris"]


def test_last_admin_is_protected():
    admin = web()
    setup_admin(admin)
    me = admin.get("/api/me").json()["user"]
    assert admin.patch(f"/api/users/{me['id']}", json={"role": "member"}).status_code == 409
    assert admin.patch(f"/api/users/{me['id']}", json={"disabled": True}).status_code == 409
    assert admin.delete(f"/api/users/{me['id']}").status_code == 409


def test_member_live_action_refused():
    admin = web()
    setup_admin(admin)
    admin.post("/api/users", json={"username": "sam", "password": "sam-password"})
    sam = web()
    sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"})
    accounts.current_identity_var.set(accounts.resolve_session(sam.cookies.get(security.SESSION_COOKIE)))
    with pytest.raises(Exception) as info:
        require_live({"confirm_live": True}, "restructure", dry_run=False)
    assert getattr(info.value, "status_code", None) == 403
    from audiotheca import ctx_prof
    with pytest.raises(PermissionError):
        ctx_prof.require_permission("delete")
    accounts.current_identity_var.set(None)


def test_change_password_keeps_this_browser_signed_in():
    admin = web()
    setup_admin(admin)
    other = web()
    other.post("/api/auth/login", json={"username": "chris", "password": "correct horse 1"})
    wrong = admin.put("/api/me/password", json={"current": "bad", "new": "brand new pass"})
    assert wrong.status_code == 403
    ok = admin.put("/api/me/password", json={"current": "correct horse 1", "new": "brand new pass"})
    assert ok.status_code == 200
    assert admin.get("/api/runs").status_code == 200
    assert other.get("/api/runs").status_code == 401


def test_prefs_are_per_user():
    admin = web()
    setup_admin(admin)
    admin.post("/api/users", json={"username": "sam", "password": "sam-password"})
    sam = web()
    sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"})

    assert admin.put("/api/me/prefs", json={"values": {"audiotheca.theme": "nord", "other": "x"}}).status_code == 200
    assert admin.get("/api/me/prefs").json()["values"] == {"audiotheca.theme": "nord"}
    assert sam.get("/api/me/prefs").json()["values"] == {}


def test_projects_are_private_to_each_user():
    admin = web()
    setup_admin(admin)
    admin.post("/api/users", json={"username": "sam", "password": "sam-password"})
    sam = web()
    sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"})

    body = b"Audiotheca spatial project\n" + b"\x00" * 64
    saved = sam.post("/api/me/projects?name=My%20Song", content=body)
    assert saved.status_code == 200, saved.text
    project = saved.json()
    assert project["name"] == "My Song"
    assert project["size"] == len(body)

    listed = sam.get("/api/me/projects").json()["projects"]
    assert [p["id"] for p in listed] == [project["id"]]
    assert sam.get(f"/api/me/projects/{project['id']}/file").content == body

    # Another person can't see, read, overwrite or delete it.
    assert admin.get("/api/me/projects").json()["projects"] == []
    assert admin.get(f"/api/me/projects/{project['id']}/file").status_code == 404
    assert admin.put(f"/api/me/projects/{project['id']}", content=b"x").status_code == 404
    assert admin.delete(f"/api/me/projects/{project['id']}").status_code == 404

    replaced = sam.put(f"/api/me/projects/{project['id']}", content=body + b"more")
    assert replaced.json()["size"] == len(body) + 4
    assert sam.patch(f"/api/me/projects/{project['id']}", json={"name": "Renamed"}).json()["name"] == "Renamed"
    assert sam.delete(f"/api/me/projects/{project['id']}").status_code == 200
    assert sam.get("/api/me/projects").json()["projects"] == []


def test_project_stream_limits_and_interruption(monkeypatch):
    import asyncio
    from starlette.requests import ClientDisconnect, Request
    from api.routers.accounts_routes import _store_project

    user = web()
    setup_admin(user)
    monkeypatch.setenv("AUDIOTHECA_MAX_PROJECT_MB", "34")
    body = b"a" * (33 * 1024 * 1024)
    response = user.post("/api/me/projects", content=body)
    assert response.status_code == 200, response.text
    path = "/api/me/projects/" + response.json()["id"]
    assert user.get("/api/me/projects").json()["max_bytes"] == 34 * 1024 * 1024
    monkeypatch.setenv("AUDIOTHECA_MAX_PROJECT_MB", "1")
    assert user.put(path, content=b"b" * (1024 * 1024 + 1)).status_code == 413
    assert user.put(path, content=iter([b"b" * 1048576, b"x"])).status_code == 413
    assert user.get(path + "/file").content == body

    # A real ASGI disconnect while receiving a replacement must remove staging
    # and leave the previous file and metadata intact.
    owner = accounts.LOCAL_OWNER
    saved = accounts.save_project(owner, None, "Keep", iter([b"original"]))
    events = iter([{"type": "http.request", "body": b"partial", "more_body": True}, {"type": "http.disconnect"}])

    async def receive():
        return next(events)

    request = Request({"type": "http", "headers": [], "query_string": b"", "state": {"identity": owner}}, receive)
    with pytest.raises(ClientDisconnect):
        asyncio.run(_store_project(request, str(saved["id"])))
    original, meta = accounts.project_file(owner, str(saved["id"]))
    assert meta == saved and original.read_bytes() == b"original"
    assert not list(original.parent.glob(".upload-*"))


def test_project_commit_failure_preserves_previous_file_and_index(monkeypatch):
    from contextlib import contextmanager
    from sqlite3 import OperationalError

    owner = accounts.LOCAL_OWNER
    saved = accounts.save_project(owner, None, "Original", iter([b"old"]))
    connect = accounts._connect

    @contextmanager
    def failed_commit():
        with connect() as conn:
            yield conn
            raise OperationalError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(accounts, "_connect", failed_commit)
        with pytest.raises(OperationalError):
            accounts.save_project(owner, saved["id"], "Changed", iter([b"new data"]))
    current, meta = accounts.project_file(owner, saved["id"])
    assert meta == saved
    assert current.read_bytes() == b"old"
    assert list(current.parent.iterdir()) == [current]


def test_project_upload_limit(monkeypatch):
    admin = web()
    setup_admin(admin)
    monkeypatch.setenv("AUDIOTHECA_MAX_PROJECT_MB", "1")
    res = admin.post("/api/me/projects?name=big", content=b"x" * (1024 * 1024 + 1))
    assert res.status_code == 413
    assert admin.get("/api/me/projects").json()["projects"] == []


def test_cross_site_project_upload_refused():
    admin = web()
    setup_admin(admin)
    res = admin.post("/api/me/projects?name=x", content=b"abc", headers={"Origin": "https://evil.example"})
    assert res.status_code == 403


def test_require_login_env_before_any_account(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_REQUIRE_LOGIN", "1")
    client = web()
    state = client.get("/api/auth/state").json()
    assert state["login_required"] is True
    assert state["setup_allowed"] is True
    assert client.post("/api/auth/session").status_code == 401
    setup_admin(client)
    assert client.get("/api/runs").status_code == 200


def test_seed_admin_from_env(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_ADMIN_USERNAME", "owner")
    monkeypatch.setenv("AUDIOTHECA_ADMIN_PASSWORD", "seeded-password")
    accounts.seed_admin_from_env()
    assert accounts.accounts_enabled()
    client = web()
    assert client.post("/api/auth/login", json={"username": "owner", "password": "seeded-password"}).status_code == 200


def test_setup_needs_web_ui_or_localhost(monkeypatch):
    monkeypatch.setattr(security, "is_localhost", lambda _request: False)
    client = TestClient(app)  # straight to the API port, no proxy secret
    res = client.post("/api/auth/setup", json={"username": "chris", "password": "correct horse 1"})
    assert res.status_code == 403


def test_ticket_acts_as_the_user_who_asked():
    admin = web()
    setup_admin(admin)
    res = admin.post("/api/auth/ticket", json={"scope": "/api/me/projects"})
    assert res.status_code == 200
    ticket = res.json()["ticket"]
    anon = TestClient(app)
    got = anon.get(f"/api/me/projects?ticket={ticket}")
    assert got.status_code == 200


def _fake_scan_start(monkeypatch):
    from api.routers import jobs as jobs_router

    started: list[dict] = []

    class Job:
        job_id = "job-1"

        def snapshot(self):
            return {"job_id": self.job_id}

    async def start(**kwargs):
        started.append(kwargs)
        return Job()

    monkeypatch.setattr(jobs_router.job_manager, "start", start)
    return started


def test_member_cannot_start_a_live_scan(monkeypatch):
    """A live scan moves library files, so it takes the same checks as every other live action."""
    started = _fake_scan_start(monkeypatch)
    admin = web()
    setup_admin(admin)
    admin.post("/api/users", json={"username": "sam", "password": "sam-password"})
    sam = web()
    sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"})

    assert sam.post("/api/jobs", json={"dry_run": False, "confirm_live": True}).status_code == 403
    assert started == []
    assert sam.post("/api/jobs", json={"dry_run": True}).status_code == 200
    assert started[-1]["dry_run"] is True

    assert admin.post("/api/jobs", json={"dry_run": False}).status_code == 400
    assert admin.post("/api/jobs", json={"dry_run": False, "confirm_live": True}).status_code == 200
    assert started[-1]["dry_run"] is False


def test_live_scan_needs_the_admin_gate(monkeypatch):
    started = _fake_scan_start(monkeypatch)
    monkeypatch.setenv("AUDIOTHECA_REQUIRE_ADMIN", "1")
    monkeypatch.setenv("AUDIOTHECA_ADMIN_TOKEN", "gate-token")
    admin = web()
    setup_admin(admin)
    body = {"dry_run": False, "confirm_live": True}
    assert admin.post("/api/jobs", json=body).status_code == 403
    assert started == []
    assert admin.post("/api/jobs", json=body, headers={"X-Audiotheca-Admin": "gate-token"}).status_code == 200


def test_project_versions_and_sharing():
    admin = web()
    setup_admin(admin)
    admin.post("/api/users", json={"username": "sam", "password": "sam-password"})
    admin.post("/api/users", json={"username": "ola", "password": "ola-password"})
    sam = web()
    sam.post("/api/auth/login", json={"username": "sam", "password": "sam-password"})
    ola = web()
    ola.post("/api/auth/login", json={"username": "ola", "password": "ola-password"})

    pid = sam.post("/api/me/projects?name=Song", content=b"v1").json()["id"]
    sam.put(f"/api/me/projects/{pid}", content=b"v2")
    sam.put(f"/api/me/projects/{pid}", content=b"v3")
    versions = sam.get(f"/api/me/projects/{pid}/versions").json()["versions"]
    assert [v["size"] for v in versions] == [2, 2]
    oldest = versions[-1]["id"]
    assert sam.get(f"/api/me/projects/{pid}/versions/{oldest}/file").content == b"v1"
    assert sam.patch(f"/api/me/projects/{pid}/versions/{oldest}", json={"label": "First mix"}).json()["ok"]
    sam.post(f"/api/me/projects/{pid}/versions/{oldest}/restore")
    assert sam.get(f"/api/me/projects/{pid}/file").content == b"v1"
    assert len(sam.get(f"/api/me/projects/{pid}/versions").json()["versions"]) == 3

    # Not shared yet: others can't see it.
    assert ola.get(f"/api/me/projects/{pid}/versions").status_code == 404
    names = [a["username"] for a in sam.get("/api/me/share-targets").json()["accounts"]]
    assert "ola" in names and "sam" not in names
    shares = sam.put(f"/api/me/projects/{pid}/shares", json={"shares": [{"username": "ola", "access": "view"}]}).json()["shares"]
    assert shares == [{"username": "ola", "display_name": "ola", "access": "view"}]
    listed = ola.get("/api/me/projects").json()["projects"]
    assert listed[0]["id"] == pid and listed[0]["shared"] is True and listed[0]["access"] == "view"
    assert ola.get(f"/api/me/projects/{pid}/file").content == b"v1"
    assert ola.put(f"/api/me/projects/{pid}", content=b"ola").status_code == 403
    assert ola.delete(f"/api/me/projects/{pid}").status_code == 403
    assert ola.put(f"/api/me/projects/{pid}/shares", json={"shares": []}).status_code == 403

    sam.put(f"/api/me/projects/{pid}/shares", json={"shares": [{"username": "ola", "access": "edit"}]})
    assert ola.put(f"/api/me/projects/{pid}", content=b"from ola").status_code == 200
    assert sam.get(f"/api/me/projects/{pid}/file").content == b"from ola"
    assert sam.put(f"/api/me/projects/{pid}/shares", json={"shares": [{"username": "nobody"}]}).status_code == 404
    assert sam.delete(f"/api/me/projects/{pid}").status_code == 200
    assert ola.get("/api/me/projects").json()["projects"] == []


def test_default_language_is_public_and_only_admins_change_it(monkeypatch):
    monkeypatch.delenv("AUDIOTHECA_DEFAULT_LANGUAGE", raising=False)
    anyone = web()
    assert anyone.get("/api/auth/state").json()["default_language"] == "en-US"

    admin = web()
    setup_admin(admin)
    res = admin.put("/api/settings/language", json={"default_language": "es_mx"})
    assert res.status_code == 200, res.text
    assert res.json()["default_language"] == "es-MX"
    assert admin.put("/api/settings/language", json={"default_language": "xx-YY"}).status_code == 400
    # The sign-in page sees the new default before anyone signs in.
    assert web().get("/api/auth/state").json()["default_language"] == "es-MX"

    assert admin.post("/api/users", json={"username": "sam", "password": "member pass 1"}).status_code == 200
    member = web()
    assert member.post("/api/auth/login", json={"username": "sam", "password": "member pass 1"}).status_code == 200
    assert member.get("/api/settings/language").json()["default_language"] == "es-MX"
    assert member.put("/api/settings/language", json={"default_language": "de-DE"}).status_code == 403


def test_default_language_from_env(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_DEFAULT_LANGUAGE", "ja-jp")
    assert web().get("/api/auth/state").json()["default_language"] == "ja-JP"
