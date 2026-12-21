"""Sign-in pauses, the first-admin setup code, visitor addresses and security headers."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api import accounts, login_limits, security, setup_code
from api.server import app

PROXY = {security.PROXY_SECRET_HEADER: "proxy-secret-for-tests"}


@pytest.fixture(autouse=True)
def _web_proxy(monkeypatch, api_token):
    monkeypatch.setenv("AUDIOTHECA_PROXY_SECRET", "proxy-secret-for-tests")
    monkeypatch.setenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", "1")
    monkeypatch.delenv("AUDIOTHECA_SETUP_CODE", raising=False)
    monkeypatch.delenv("AUDIOTHECA_SETUP_CODE_REQUIRED", raising=False)
    monkeypatch.delenv("AUDIOTHECA_TRUSTED_PROXIES", raising=False)
    monkeypatch.setattr(security, "is_localhost", lambda _request: True)
    security._sessions.clear()
    security._local_sessions.clear()
    security.rate_limiter._hits.clear()
    login_limits.reset()
    yield
    login_limits.reset()
    security._sessions.clear()
    security._local_sessions.clear()


def web(address: str = "203.0.113.5") -> TestClient:
    client = TestClient(app)
    client.headers.update({**PROXY, "X-Real-IP": address})
    return client


def make_admin(username="chris", password="correct horse 1") -> None:
    accounts.create_user(username, password, role="admin", first_admin=True)


# --- setup code -------------------------------------------------------------


def test_web_setup_needs_the_code_from_the_log(capsys):
    client = web()
    state = client.get("/api/auth/state").json()
    assert state["setup_code_required"] is True
    code = setup_code.current()
    assert code and len(code) == 10
    assert "0" not in code and "O" not in code and "1" not in code

    body = {"username": "chris", "password": "correct horse 1"}
    assert client.post("/api/auth/setup", json=body).status_code == 403
    assert client.post("/api/auth/setup", json={**body, "setup_code": "WRONG-CODE1"}).status_code == 403
    assert not accounts.accounts_enabled()

    typed = setup_code.display(code).lower()  # dashes and lower case are fine
    res = client.post("/api/auth/setup", json={**body, "setup_code": typed})
    assert res.status_code == 200, res.text
    assert not (accounts.accounts_dir() / "setup-code").exists()
    assert setup_code.current() is None


def test_code_is_printed_once_and_kept_across_restarts(capsys):
    first = setup_code.current(announce=True)
    out = capsys.readouterr().out
    assert setup_code.display(first) in out
    assert setup_code.current() == first
    assert capsys.readouterr().out == ""
    assert (accounts.accounts_dir() / "setup-code").read_text().strip() == first


def test_setup_code_from_env_and_switch_off(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_SETUP_CODE", "my-own-code")
    assert setup_code.check("MYOWNCODE")
    assert not setup_code.check("")
    monkeypatch.setenv("AUDIOTHECA_SETUP_CODE_REQUIRED", "0")
    client = web()
    assert client.get("/api/auth/state").json()["setup_code_required"] is False
    res = client.post("/api/auth/setup", json={"username": "chris", "password": "correct horse 1"})
    assert res.status_code == 200, res.text


def test_desktop_app_never_needs_a_setup_code(monkeypatch):
    monkeypatch.delenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", raising=False)
    client = TestClient(app)  # straight to the API from this computer, no proxy
    assert client.get("/api/auth/state").json()["setup_code_required"] is False
    res = client.post("/api/auth/setup", json={"username": "chris", "password": "correct horse 1"})
    assert res.status_code == 200, res.text


# --- sign-in pauses -----------------------------------------------------------


def test_failed_sign_ins_warn_then_pause_with_a_wait(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "5")
    monkeypatch.setenv("AUDIOTHECA_LOGIN_LOCKOUT_SECONDS", "300")
    make_admin()
    client = web()
    bad = {"username": "chris", "password": "wrong password"}
    details = [client.post("/api/auth/login", json=bad).json()["detail"] for _ in range(5)]
    assert "more failed" not in details[0]
    assert "3 more failed tries will pause sign-in for 5 minutes" in details[1]
    assert "1 more failed try" in details[3]
    assert "Sign-in is paused; try again in 5 minutes" in details[4]

    res = client.post("/api/auth/login", json={"username": "chris", "password": "correct horse 1"})
    assert res.status_code == 429
    assert int(res.headers["retry-after"]) > 0
    assert "try again in" in res.json()["detail"]


def test_one_account_paused_never_blocks_another(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "3")
    make_admin()
    accounts.create_user("sam", "sam password 1", role="member")
    # Everyone shares the address of the household router.
    for _ in range(3):
        web().post("/api/auth/login", json={"username": "chris", "password": "nope nope"})
    assert web().post("/api/auth/login", json={"username": "chris", "password": "correct horse 1"}).status_code == 429
    assert web().post("/api/auth/login", json={"username": "sam", "password": "sam password 1"}).status_code == 200


def test_success_clears_the_count(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "3")
    make_admin()
    client = web()
    for _ in range(2):
        client.post("/api/auth/login", json={"username": "chris", "password": "nope nope"})
    assert client.post("/api/auth/login", json={"username": "chris", "password": "correct horse 1"}).status_code == 200
    assert login_limits.attempts_left(login_limits.account_key("chris")) == 3


def test_address_guard_stops_guessing_across_accounts(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "2")
    make_admin()
    attacker = web("198.51.100.9")
    for i in range(2 * login_limits.ADDRESS_GUARD_SCALE):
        attacker.post("/api/auth/login", json={"username": f"user{i}", "password": "guess guess"})
    res = attacker.post("/api/auth/login", json={"username": "chris", "password": "correct horse 1"})
    assert res.status_code == 429
    # Somebody else, elsewhere, still signs in.
    assert web("203.0.113.77").post(
        "/api/auth/login", json={"username": "chris", "password": "correct horse 1"}
    ).status_code == 200


def test_pause_expires():
    key = login_limits.account_key("chris")
    for t in range(10):
        login_limits.record_failure(key, now=100.0 + t)
    assert login_limits.retry_after(key, now=110.0) == 290
    assert login_limits.retry_after(key, now=401.0) == 0


def test_pauses_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LOGIN_LOCKOUT", "0")
    monkeypatch.setenv("AUDIOTHECA_LOGIN_ATTEMPTS", "1")
    make_admin()
    client = web()
    for _ in range(3):
        assert client.post("/api/auth/login", json={"username": "chris", "password": "nope nope"}).status_code == 401


# --- visitor address ---------------------------------------------------------


def _request(headers: dict[str, str], peer: str = "127.0.0.1"):
    from starlette.requests import Request

    raw = [(k.lower().encode(), v.encode()) for k, v in headers.items()]
    return Request({"type": "http", "headers": raw, "client": (peer, 1234), "method": "GET", "path": "/"})


def test_client_address_uses_nginx_only_with_the_proxy_secret():
    assert security.client_address(_request({"X-Real-IP": "6.6.6.6"})) == "127.0.0.1"
    assert security.client_address(_request({**PROXY, "X-Real-IP": "192.0.2.4"})) == "192.0.2.4"


def test_client_address_looks_past_a_trusted_reverse_proxy(monkeypatch):
    headers = {**PROXY, "X-Real-IP": "172.17.0.5", "X-Forwarded-For": "6.6.6.6, 198.51.100.20, 172.17.0.5"}
    assert security.client_address(_request(headers)) == "172.17.0.5"
    monkeypatch.setenv("AUDIOTHECA_TRUSTED_PROXIES", "172.16.0.0/12")
    assert security.client_address(_request(headers)) == "198.51.100.20"


# --- headers and body cap -------------------------------------------------------


def test_direct_api_responses_carry_security_headers():
    res = TestClient(app).get("/api/auth/state")
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "SAMEORIGIN"
    assert "microphone=(self)" in res.headers["permissions-policy"]
    # nginx adds them for the web UI, so they are not sent twice.
    assert "x-frame-options" not in web().get("/api/auth/state").headers


def test_oversized_sign_in_body_is_refused():
    res = web().post(
        "/api/auth/login",
        content=b'{"username": "' + b"a" * 70_000 + b'"}',
        headers={"Content-Type": "application/json"},
    )
    assert res.status_code == 413


def test_nginx_configs_send_the_same_headers():
    from pathlib import Path

    from api.security_headers import BASELINE_HEADERS

    root = Path(__file__).resolve().parent.parent / "deploy" / "unraid"
    for name in ("nginx.conf", "nginx.conf.template", "nginx-local.conf", "nginx-local.conf.template"):
        text = (root / name).read_text(encoding="utf-8")
        for header, value in BASELINE_HEADERS.items():
            assert f'add_header {header} "{value}" always;' in text, (name, header)
