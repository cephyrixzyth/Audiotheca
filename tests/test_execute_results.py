"""API execute endpoints return per-path rows for the UI results panel."""

from __future__ import annotations

import csv
from pathlib import Path

import pytest

from api import report_loader


@pytest.mark.parametrize("scene", [False, True])
@pytest.mark.parametrize("change", ["nested", "replace", "override", "collision", "legacy"])
def test_changed_approvals_require_review(scene, change, client, tmp_path, monkeypatch):
    from audiotheca import restructure_feedback, scene_feedback, transaction_ledger
    feedback = scene_feedback if scene else restructure_feedback
    lib = tmp_path / "lib"
    src = lib / "a" / "1234"
    dest = src.with_name("product")
    child = src / "nested" / "a.wav"
    child.parent.mkdir(parents=True)
    child.write_bytes(b"old")
    stamp = "20261226_1200"
    monkeypatch.setattr(report_loader, "REPORT_DIR", tmp_path)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(lib))
    monkeypatch.setattr(transaction_ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    monkeypatch.setattr(feedback, "FEEDBACK_DIR", tmp_path)
    monkeypatch.setattr(feedback, "GLOBAL_PATH", tmp_path / "feedback.json")
    monkeypatch.setattr(feedback, "HINTS_PATH", tmp_path / "hints.json")
    base = f"/api/runs/{stamp}/"
    if scene:
        base += "scene-renames/"
        _write_scene_plan(tmp_path, stamp, [{"source_path": str(src), "scene_id": src.name,
                                             "proposed_name": dest.name, "destination_path": str(dest)}])
        assert client.post(base + "approve", json={"source_path": str(src)}).status_code == 200
    else:
        base += "restructure/"
        _write_restructure_plan(tmp_path, stamp, [{"Current Path": str(src), "Section": "a",
                                                  "Planned Destination": str(dest), "Status": "READY"}])
        assert client.post(base + "approve-section", json={"section": "a"}).status_code == 200
    assert client.post(base + "execute", json={"dry_run": True}).json()["ok"]
    if change == "replace":
        src.rename(src.with_name("original"))
        child.parent.mkdir(parents=True)
        child.write_bytes(b"new")
    elif change == "nested":
        child.write_bytes(b"new")
    elif change == "override":
        if scene:
            feedback.override_name(stamp=stamp, source_path=str(src), proposed_name="different")
        else:
            feedback.apply_dest_override(stamp=stamp, path=str(src), relative_dest="a/different")
    elif change == "collision":
        dest.write_bytes(b"other")
    else:
        store = feedback.load_store()
        store.reviewed_moves.clear()
        feedback.save_store(store)
    for dry_run in (True, False):
        result = client.post(base + "execute", json={"dry_run": dry_run, "confirm_live": True}).json()
        assert not result["ok"] and "review again" in result["results"][0]["error"]
    assert child.is_file()
    assert not src.with_name("different").exists()
    if change == "collision":
        assert dest.read_bytes() == b"other"
    else:
        assert not dest.exists()


def _write_restructure_plan(report_dir: Path, stamp: str, rows: list[dict[str, str]]) -> None:
    fieldnames = [
        "Section",
        "Item Name",
        "Current Path",
        "Planned Destination",
        "Vendor",
        "ID Method",
        "ID Confidence",
        "Clean Display Name",
        "Size MB",
        "Status",
        "Investigation Bucket",
    ]
    path = report_dir / f"Restructure_Plan_{stamp}.csv"
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def _write_scene_plan(report_dir: Path, stamp: str, rows: list[dict[str, str]]) -> None:
    fieldnames = [
        "scene_id",
        "source_path",
        "proposed_name",
        "destination_path",
        "inferred_product",
        "multipart_diagnosis",
    ]
    path = report_dir / f"Scene_Rename_Plan_{stamp}.csv"
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def test_restructure_execute_api_returns_result_rows(client, tmp_path, monkeypatch):
    from audiotheca import restructure_feedback as rst
    library = tmp_path / "library"
    src = library / "a" / "OldVendor" / "Product"
    dest = library / "a" / "NewVendor" / "Product"
    src.mkdir(parents=True)
    (src / "clip.wav").write_text("audio", encoding="utf-8")

    stamp = "20260704_1600"
    report_dir = tmp_path / "reports"
    report_dir.mkdir()
    monkeypatch.setattr(report_loader, "REPORT_DIR", report_dir)
    monkeypatch.setattr(rst, "FEEDBACK_DIR", tmp_path)
    monkeypatch.setattr(rst, "GLOBAL_PATH", tmp_path / "restructure_feedback.json")
    monkeypatch.setattr(rst, "HINTS_PATH", tmp_path / "restructure_hints.json")

    _write_restructure_plan(
        report_dir,
        stamp,
        [
            {
                "Section": "a",
                "Item Name": "Product",
                "Current Path": str(src),
                "Planned Destination": str(dest),
                "Vendor": "OldVendor",
                "ID Method": "folder",
                "ID Confidence": "HIGH",
                "Clean Display Name": "Product",
                "Size MB": "1.0",
                "Status": "READY",
                "Investigation Bucket": "",
            }
        ],
    )
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr("api.security.library_roots", lambda: [library])
    rst.approve_section(stamp=stamp, section="a")

    res = client.post(
        f"/api/runs/{stamp}/restructure/execute",
        json={"dry_run": True, "root": str(library)},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["moved"] == 1
    assert len(body["results"]) == 1
    row = body["results"][0]
    assert row["ok"] is True
    assert row["path"] == str(src)
    assert "destination" in row


def test_scene_execute_live_hides_plan_row_until_undo(client, tmp_path, monkeypatch):
    from audiotheca import scene_feedback as scene
    from audiotheca import transaction_ledger as ledger
    monkeypatch.setattr(ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    library = tmp_path / "library"
    src = library / "a" / "294336"
    src.mkdir(parents=True)
    (src / "part01.wav").write_text("audio", encoding="utf-8")

    stamp = "20260704_1601"
    report_dir = tmp_path / "reports"
    report_dir.mkdir()
    monkeypatch.setattr(report_loader, "REPORT_DIR", report_dir)
    monkeypatch.setattr(scene, "FEEDBACK_DIR", tmp_path)
    monkeypatch.setattr(scene, "GLOBAL_PATH", tmp_path / "scene_feedback.json")
    monkeypatch.setattr(scene, "HINTS_PATH", tmp_path / "scene_hints.json")

    proposed = "RenamedProduct"
    _write_scene_plan(
        report_dir,
        stamp,
        [
            {
                "scene_id": "294336",
                "source_path": str(src),
                "proposed_name": proposed,
                "destination_path": str(src.parent / proposed),
                "inferred_product": proposed,
                "multipart_diagnosis": "",
            }
        ],
    )
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr("api.security.library_roots", lambda: [library])
    scene.approve_rename(stamp=stamp, source_path=str(src), scene_id="294336")
    plan = report_dir / f"Scene_Rename_Plan_{stamp}.csv"
    original = plan.read_bytes()

    res = client.post(
        f"/api/runs/{stamp}/scene-renames/execute",
        json={"dry_run": False, "confirm_live": True},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["renamed"] == 1
    assert not (src).exists()
    assert (src.parent / proposed).is_dir()

    remaining = report_loader.load_scene_renames(stamp)
    assert remaining == []
    assert scene.normalize_path(str(src)) in scene.load_store().executed_renames
    assert plan.read_bytes() == original
    assert ledger.rollback_batch(body["batch_id"])["rolled_back"] == 1
    assert report_loader.load_scene_renames(stamp)[0].source_path == str(src)
    assert not scene.get_approved_paths(stamp)
    assert not scene.get_executed_paths(stamp)


def test_scene_execute_api_returns_result_rows(client, tmp_path, monkeypatch):
    from audiotheca import scene_feedback as scene
    library = tmp_path / "library"
    src = library / "a" / "294335"
    src.mkdir(parents=True)
    (src / "part01.wav").write_text("audio", encoding="utf-8")

    stamp = "20260704_1600"
    report_dir = tmp_path / "reports"
    report_dir.mkdir()
    monkeypatch.setattr(report_loader, "REPORT_DIR", report_dir)
    monkeypatch.setattr(scene, "FEEDBACK_DIR", tmp_path)
    monkeypatch.setattr(scene, "GLOBAL_PATH", tmp_path / "scene_feedback.json")
    monkeypatch.setattr(scene, "HINTS_PATH", tmp_path / "scene_hints.json")

    proposed = "CoolProduct"
    _write_scene_plan(
        report_dir,
        stamp,
        [
            {
                "scene_id": "294335",
                "source_path": str(src),
                "proposed_name": proposed,
                "destination_path": str(src.parent / proposed),
                "inferred_product": proposed,
                "multipart_diagnosis": "",
            }
        ],
    )
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr("api.security.library_roots", lambda: [library])
    scene.approve_rename(stamp=stamp, source_path=str(src), scene_id="294335")

    res = client.post(
        f"/api/runs/{stamp}/scene-renames/execute",
        json={"dry_run": True},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["renamed"] == 1
    assert len(body["results"]) == 1
    row = body["results"][0]
    assert row["ok"] is True
    assert row["path"] == str(src)
    assert row.get("proposed_name") == proposed
    assert "destination" in row
