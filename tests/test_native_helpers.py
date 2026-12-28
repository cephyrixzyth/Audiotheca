"""Native parity. Set AUDIOTHECA_TEST_NATIVE_PROFILE to require a Cargo build in CI."""

import hashlib
import json
import os
import subprocess
import sys
from types import SimpleNamespace

import pytest

from audiotheca import environment, sidecar_tools as helpers


@pytest.fixture
def native(monkeypatch):
    profile = os.environ.get("AUDIOTHECA_TEST_NATIVE_PROFILE")
    suffix = ".exe" if sys.platform == "win32" else ""
    for crate in ("rolling_hash", "parallel_walk"):
        name = "audiotheca-" + crate.replace("_", "-")
        path = helpers.ROOT / "sidecars" / crate / "target" / (profile or "debug") / (name + suffix)
        if not path.is_file() and not profile:
            pytest.skip("Optional native binaries have not been built")
        assert path.is_file(), path
        monkeypatch.setenv(f"AUDIOTHECA_{crate.upper()}_PATH", str(path))


def test_native_hash_large_buffer_and_unsupported_algorithm(native, tmp_path):
    path = tmp_path / "sample.bin"
    content = b"sample" * 500000
    path.write_bytes(content)
    result = helpers.rolling_hash_file(path)
    assert result["backend"] == "rust", result
    assert result["hash"] == hashlib.md5(content).hexdigest()
    assert result["size"] == len(content)
    native_exe = helpers._sidecar_binary("audiotheca-rolling-hash")
    failed = subprocess.run([str(native_exe), "--json", str(path), "--algo", "sha256"],
                            capture_output=True, timeout=10)
    assert failed.returncode != 0 and not failed.stdout
    result = helpers.rolling_hash_file(path, algorithm="sha256")
    assert result["algorithm"] == "sha256" and result["backend"] == "python"
    assert result["hash"] == hashlib.sha256(content).hexdigest()
    assert "MD5" in result["fallback_reason"]


@pytest.mark.parametrize("depth", [0, 1, 8])
def test_native_depth_parity(native, tmp_path, depth):
    root = tmp_path
    for n in range(1, 10):
        (root / f"{n}.wav").write_bytes(b"x" * n)
        root = root / "child"
        root.mkdir()
    result = helpers.parallel_walk(tmp_path, max_depth=depth)
    fallback = helpers._parallel_walk_python(tmp_path, max_depth=depth, follow_symlinks=False)
    assert result["backend"] == "rust", result
    assert result["count"] == fallback["count"] == depth
    assert sorted(result["entries"], key=lambda row: row["path"]) == sorted(
        fallback["entries"], key=lambda row: row["path"])


def test_hash_mismatch_and_walk_failure_visible_in_diagnostics(tmp_path, monkeypatch):
    file = tmp_path / "f"
    file.write_bytes(b"content")
    monkeypatch.setattr(helpers, "_LAST_FALLBACK", {})
    monkeypatch.setattr(helpers, "_sidecar_binary", lambda name: file)
    payload = {"ok": True, "backend": "rust", "algorithm": "sha256", "hash": "incorrect"}
    monkeypatch.setattr(helpers.subprocess, "run", lambda *a, **k: SimpleNamespace(
        returncode=0, stdout=json.dumps(payload)))
    result = helpers.rolling_hash_file(file)
    assert result["backend"] == "python" and result["hash"] == hashlib.md5(b"content").hexdigest()
    assert "mismatched" in result["fallback_reason"]
    status = environment._probe_native_helper("audiotheca-rolling-hash", "Rolling hash")
    assert status.status == "degraded" and "mismatched" in status.detail
    monkeypatch.setattr(helpers.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=22))
    fallback = helpers.parallel_walk(tmp_path)
    assert fallback["backend"] == "python" and "code 22" in fallback["fallback_reason"]


def test_helper_routes_keep_depth_zero_and_sha256(client, tmp_path, monkeypatch):
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(tmp_path))
    monkeypatch.setattr(helpers, "_sidecar_binary", lambda name: None)
    file = tmp_path / "sample"
    file.write_bytes(b"fixture")
    response = client.post("/api/tools/rolling-hash", json={"path": str(file), "algorithm": "sha256"})
    assert response.json()["hash"] == hashlib.sha256(b"fixture").hexdigest()
    for depth in (0, 1, 8, -1):
        response = client.post("/api/tools/parallel-walk", json={"root": str(tmp_path), "max_depth": depth})
        if depth == -1:
            assert response.status_code == 400
        else:
            assert response.json()["count"] == min(depth, 1)
            assert response.json()["backend"] == "python"
