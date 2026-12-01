"""Role policy for live operations: import enablement and execution, startup recovery, UCS apply and undo.

Previews stay open. With AUDIOTHECA_REQUIRE_ADMIN=1 and an admin token, every file-changing or
recovery-committing branch needs the X-Audiotheca-Admin header; without the policy, the existing
confirmation is enough.
"""

from __future__ import annotations

import json
import os
import struct
from pathlib import Path

import pytest

import api.security as sec
from audiotheca import import_pipeline, transaction_ledger, ucs_writeback

ADMIN = {"X-Audiotheca-Admin": "s3cret"}


def make_wav(path: Path) -> None:
    fmt = struct.pack("<HHIIHH", 1, 1, 44100, 88200, 2, 16)
    frames = b"\x01\x02" * 50
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + struct.pack("<I", len(frames)) + frames
    path.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)


@pytest.fixture
def env(tmp_path, monkeypatch):
    lib = tmp_path / "lib"
    (lib / "incoming").mkdir(parents=True)
    reports = tmp_path / "reports"
    reports.mkdir()
    monkeypatch.setattr(sec, "library_roots", lambda: [sec.canonical_path(lib)])
    monkeypatch.setattr(import_pipeline, "CONFIG_PATH", reports / "import_pipeline.json")
    monkeypatch.setattr(ucs_writeback, "BACKUP_ROOT", reports / "ucs_backups")
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", reports / "transaction_ledger.jsonl")
    return {"lib": sec.canonical_path(lib), "reports": reports}


@pytest.fixture(params=["default", "admin_required"])
def policy(request, monkeypatch):
    if request.param == "admin_required":
        monkeypatch.setenv("AUDIOTHECA_REQUIRE_ADMIN", "1")
        monkeypatch.setenv("AUDIOTHECA_ADMIN_TOKEN", "s3cret")
    else:
        monkeypatch.delenv("AUDIOTHECA_REQUIRE_ADMIN", raising=False)
    return request.param


def _expect(policy, response, *, mutation: bool):
    if mutation and policy == "admin_required":
        assert response.status_code == 403, response.text
        assert "admin token" in response.json()["detail"]
    else:
        assert response.status_code == 200, response.text


def _ucs_body(path: Path, **extra):
    return {"paths": [str(path)], "cat_id": "IMPTMetal", "creator_id": "JD", "source_id": "Lib", **extra}


def test_ucs_apply_and_undo_policy(client, env, policy):
    wav = env["lib"] / "hit.wav"
    make_wav(wav)
    before = wav.read_bytes()
    # Preview is always permitted.
    assert client.post("/api/ucs/plan", json=_ucs_body(wav)).status_code == 200
    body = _ucs_body(wav, rename=False, metadata=True, confirm_live=True)
    denied_or_ok = client.post("/api/ucs/apply", json=body)
    _expect(policy, denied_or_ok, mutation=True)
    if policy == "admin_required":
        assert wav.read_bytes() == before and not ucs_writeback.list_metadata_batches()
        res = client.post("/api/ucs/apply", json=body, headers=ADMIN)
        assert res.status_code == 200
    batch = ucs_writeback.list_metadata_batches()[0]["batch"]
    assert wav.read_bytes() != before
    tagged = wav.read_bytes()
    assert client.get("/api/ucs/metadata-batches").status_code == 200
    undo = client.post(f"/api/ucs/metadata-batches/{batch}/undo", json={"confirm_live": True})
    _expect(policy, undo, mutation=True)
    if policy == "admin_required":
        assert wav.read_bytes() == tagged
        undo = client.post(f"/api/ucs/metadata-batches/{batch}/undo", json={"confirm_live": True}, headers=ADMIN)
        assert undo.status_code == 200
    assert wav.read_bytes() == before


def _pending_move(src: Path, dst: Path) -> str:
    from audiotheca.cross_volume import object_id
    from audiotheca.file_integrity import content_identity

    return transaction_ledger.log_move(batch_id="b1", src=src, dst=dst,
                                       meta={"identity": content_identity(src), "object_id": object_id(src)})


@pytest.mark.parametrize("action", ["restore", "finish", "dismiss", "resolved"])
def test_recovery_policy(client, env, policy, action, monkeypatch):
    from api.routers import library_ops

    monkeypatch.setattr(library_ops, "_engine_busy", lambda: None)
    src, dst = env["lib"] / "a.wav", env["lib"] / "dest" / "a.wav"
    src.write_bytes(b"payload")
    if action == "dismiss":
        entry = _pending_move(src, dst)
    else:
        entry = _pending_move(src, dst)
        dst.parent.mkdir()
        os.rename(src, dst)
    assert client.get("/api/recovery").json()["count"] == 1  # inspection stays open
    ledger_before = transaction_ledger.LEDGER_PATH.read_bytes()
    body = {"action": action, "confirm_live": True}
    res = client.post(f"/api/recovery/{entry}", json=body)
    _expect(policy, res, mutation=True)
    if policy == "admin_required":
        assert transaction_ledger.LEDGER_PATH.read_bytes() == ledger_before
        assert client.get("/api/recovery").json()["count"] == 1
        res = client.post(f"/api/recovery/{entry}", json=body, headers=ADMIN)
        assert res.status_code == 200, res.text
    assert client.get("/api/recovery").json()["count"] == 0


def test_import_enablement_and_execution_policy(client, env, policy):
    incoming = env["lib"] / "incoming"
    item = incoming / "pack.zip"
    item.write_bytes(b"zip")
    # Preview and dry runs are open.
    assert client.get("/api/import").status_code in {200, 400}
    dry = client.post("/api/import/apply", json={"items": [{"path": str(item), "action": "skip"}], "dry_run": True})
    assert dry.status_code == 200
    # Settings that do not enable automatic moves stay open.
    plain = client.put("/api/import/settings", json={"incoming": str(incoming)})
    assert plain.status_code == 200
    config_before = import_pipeline.CONFIG_PATH.read_bytes()
    enable = {"auto_apply_threshold": 0.9, "confirm_live": True}
    res = client.put("/api/import/settings", json=enable)
    _expect(policy, res, mutation=True)
    if policy == "admin_required":
        assert import_pipeline.CONFIG_PATH.read_bytes() == config_before
        assert client.put("/api/import/settings", json=enable, headers=ADMIN).status_code == 200
    assert json.loads(import_pipeline.CONFIG_PATH.read_text())["auto_apply_threshold"] == 0.9
    # While auto-apply is on, redirecting where it files things is a live change too.
    move_root = client.put("/api/import/settings", json={"default_bin": "elsewhere"})
    _expect(policy, move_root, mutation=True)
    # Running auto-apply and a live apply are executions.
    _expect(policy, client.post("/api/import/auto"), mutation=True)
    live = {"items": [{"path": str(item), "action": "skip"}], "dry_run": False, "confirm_live": True}
    _expect(policy, client.post("/api/import/apply", json=live), mutation=True)
    assert item.exists()
    # Turning auto-apply off is always allowed.
    assert client.put("/api/import/settings", json={"auto_apply_threshold": None}).status_code == 200
