from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

try:
    import encodings.idna  # noqa: F401 — register codec on Python 3.13 Windows store builds
except ImportError:
    pass

# Windows-style library roots used in tests and CI (logical validation on Linux).
os.environ["AUDIOTHECA_LIBRARY_ROOTS"] = r"Z:\_software\_audio,Z:\test,Z:\lib,Z:\a"

# TestClient sends Host: testserver; allow it past the DNS-rebinding host check.
os.environ.setdefault("AUDIOTHECA_ALLOWED_HOSTS", "testserver")

from api import security
from api.server import app


@pytest.fixture(autouse=True)
def _not_elevated(monkeypatch):
    """Run every test as an unprivileged process, even in root containers/CI."""
    from audiotheca import ctx_prof
    monkeypatch.setattr(ctx_prof, "_process_elevated", lambda: False)
    monkeypatch.delenv("AUDIOTHECA_ADMIN_TOKEN", raising=False)


@pytest.fixture(autouse=True)
def _isolated_accounts(monkeypatch, tmp_path_factory):
    """Each test starts with no user accounts, in its own accounts folder."""
    from api import accounts

    monkeypatch.setenv("AUDIOTHECA_ACCOUNTS_DIR", str(tmp_path_factory.mktemp("accounts")))
    monkeypatch.delenv("AUDIOTHECA_REQUIRE_LOGIN", raising=False)
    accounts._invalidate_enabled()
    accounts.current_identity_var.set(None)
    yield
    accounts._invalidate_enabled()


@pytest.fixture
def api_token(monkeypatch, tmp_path):
    token = "test-token-for-pytest-only"
    monkeypatch.setattr(security, "TOKEN_PATH", tmp_path / ".api_token")
    monkeypatch.setenv("AUDIOTHECA_API_TOKEN", token)
    return token


@pytest.fixture
def client(api_token):
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})
    return client
