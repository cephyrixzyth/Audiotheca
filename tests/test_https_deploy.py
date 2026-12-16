"""HTTPS for the Docker/Unraid web UI: certificate setup, nginx wiring and the session cookie."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api import security
from api.server import app

ROOT = Path(__file__).resolve().parent.parent
UNRAID = ROOT / "deploy" / "unraid"
SCRIPT = UNRAID / "tls-setup.sh"

needs_shell = pytest.mark.skipif(
    sys.platform == "win32" or not shutil.which("sh") or not shutil.which("openssl"),
    reason="needs a POSIX shell and the openssl CLI",
)


def _run(tmp_path: Path, **env: str) -> tuple[subprocess.CompletedProcess, Path, Path]:
    snippets = tmp_path / "nginx"
    tls = tmp_path / "tls"
    base = {k: v for k, v in os.environ.items() if not k.startswith("AUDIOTHECA_")}
    base.update({"AUDIOTHECA_NGINX_SNIPPETS": str(snippets), "AUDIOTHECA_TLS_DIR": str(tls), **env})
    result = subprocess.run(["sh", str(SCRIPT)], capture_output=True, text=True, env=base, check=False)
    return result, snippets, tls


def _san(cert: Path) -> str:
    return subprocess.run(
        ["openssl", "x509", "-in", str(cert), "-noout", "-ext", "subjectAltName"],
        capture_output=True, text=True, check=True,
    ).stdout


@needs_shell
def test_self_signed_certificate_covers_listed_names_and_is_reused(tmp_path):
    result, snippets, tls = _run(tmp_path, AUDIOTHECA_TLS_HOSTNAMES="192.168.1.10, tower.local")
    assert result.returncode == 0, result.stderr
    cert = tls / "audiotheca.crt"
    san = _san(cert)
    assert "IP Address:192.168.1.10" in san and "DNS:tower.local" in san and "DNS:localhost" in san
    assert (tls / "audiotheca.key").stat().st_mode & 0o077 == 0
    conf = (snippets / "server-tls.conf").read_text()
    assert "listen 443 ssl;" in conf and str(cert) in conf
    assert not (snippets / "server-redirect.conf").exists()

    first = cert.read_bytes()
    again, _, _ = _run(tmp_path, AUDIOTHECA_TLS_HOSTNAMES="192.168.1.10, tower.local")
    assert again.returncode == 0 and cert.read_bytes() == first  # no new browser warning on restart

    renamed, _, _ = _run(tmp_path, AUDIOTHECA_TLS_HOSTNAMES="192.168.1.11")
    assert renamed.returncode == 0 and "IP Address:192.168.1.11" in _san(cert)


@needs_shell
def test_a_certificate_the_user_dropped_in_is_never_replaced(tmp_path):
    tls = tmp_path / "tls"
    tls.mkdir()
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=mine",
         "-keyout", str(tls / "audiotheca.key"), "-out", str(tls / "audiotheca.crt")],
        capture_output=True, check=True,
    )
    mine = (tls / "audiotheca.crt").read_bytes()
    result, _, _ = _run(tmp_path, AUDIOTHECA_TLS_HOSTNAMES="other.local")
    assert result.returncode == 0, result.stderr
    assert (tls / "audiotheca.crt").read_bytes() == mine


@needs_shell
def test_redirect_and_off_switch(tmp_path):
    result, snippets, _ = _run(tmp_path, AUDIOTHECA_HTTPS_REDIRECT="1", AUDIOTHECA_HTTPS_PORT="4211")
    assert result.returncode == 0, result.stderr
    redirect = (snippets / "server-redirect.conf").read_text()
    assert "$audiotheca_redirect_https" in redirect and "https://$host:4211$request_uri" in redirect

    result, snippets, _ = _run(tmp_path, AUDIOTHECA_HTTPS_REDIRECT="1")
    assert "https://$host$request_uri" in (snippets / "server-redirect.conf").read_text()

    off, snippets, _ = _run(tmp_path, AUDIOTHECA_HTTPS="0", AUDIOTHECA_HTTPS_REDIRECT="1")
    assert off.returncode == 0
    assert not list(snippets.glob("server-*.conf"))


@needs_shell
def test_missing_user_certificate_stops_the_container(tmp_path):
    result, _, _ = _run(tmp_path, AUDIOTHECA_TLS_CERT=str(tmp_path / "nope.crt"),
                        AUDIOTHECA_TLS_KEY=str(tmp_path / "nope.key"))
    assert result.returncode != 0
    assert "AUDIOTHECA_TLS_CERT" in result.stderr


@pytest.mark.parametrize("name", ["nginx.conf.template", "nginx-local.conf.template"])
def test_nginx_templates_include_https_and_never_redirect_health_checks(name):
    text = (UNRAID / name).read_text(encoding="utf-8")
    assert "include /etc/nginx/audiotheca/server-*.conf;" in text
    assert "$audiotheca_redirect_https" in text
    assert '"~^http:(127\\.0\\.0\\.1|::1)$" 0;' in text
    assert "proxy_set_header X-Forwarded-Proto $audiotheca_forwarded_proto;" in text
    assert "map $http_x_forwarded_proto $audiotheca_forwarded_proto" in text


def test_images_and_template_publish_https():
    assert "EXPOSE 80 443" in (UNRAID / "Dockerfile").read_text(encoding="utf-8")
    assert "EXPOSE 80 443" in (UNRAID / "Dockerfile.ui").read_text(encoding="utf-8")
    assert "audiotheca-tls-setup" in (UNRAID / "entrypoint.sh").read_text(encoding="utf-8")
    template = (UNRAID / "my-audiotheca.xml").read_text(encoding="utf-8")
    assert "<WebUI>https://[IP]:[PORT:4211]/</WebUI>" in template
    assert 'Target="443"' in template


@pytest.fixture
def _clean_sessions():
    security._sessions.clear()
    security._tickets.clear()
    yield
    security._sessions.clear()
    security._tickets.clear()


def test_session_cookie_is_secure_behind_https_proxy(api_token, monkeypatch, _clean_sessions):
    monkeypatch.setenv("AUDIOTHECA_PROXY_SECRET", "proxy-secret-for-tests")
    monkeypatch.setenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", "1")
    monkeypatch.setattr(security, "is_localhost", lambda _request: False)
    client = TestClient(app)
    headers = {security.PROXY_SECRET_HEADER: "proxy-secret-for-tests"}

    plain = client.post("/api/auth/session", headers=headers)
    assert plain.status_code == 200 and "secure" not in plain.headers["set-cookie"].lower()

    tls = client.post("/api/auth/session", headers={**headers, "X-Forwarded-Proto": "https"})
    assert tls.status_code == 200 and "secure" in tls.headers["set-cookie"].lower()


def test_csrf_accepts_the_https_ui_port(api_token, monkeypatch, _clean_sessions):
    monkeypatch.delenv("AUDIOTHECA_DISABLE_TOKEN_BOOTSTRAP", raising=False)
    monkeypatch.setattr(security, "is_localhost", lambda _request: True)
    client = TestClient(app)
    assert client.post("/api/auth/session").status_code == 200
    res = client.post(
        "/api/auth/ticket",
        json={"scope": "/api/feedback/export"},
        headers={"Origin": "https://192.168.1.10:4211", "Host": "192.168.1.10:4211",
                 "X-Forwarded-Proto": "https"},
    )
    assert res.status_code == 200
