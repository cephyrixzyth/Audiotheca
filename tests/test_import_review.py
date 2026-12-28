"""Import batches must account for each decision and recheck live downloads."""

import os
import time
from pathlib import Path

import pytest

from audiotheca import import_pipeline as pipeline, run_items, transaction_ledger as ledger


def _age(path):
    old = time.time() - 3600
    os.utime(path, (old, old))


@pytest.fixture
def incoming(tmp_path, monkeypatch):
    library = tmp_path / "library"
    folder = library / "Incoming"
    folder.mkdir(parents=True)
    monkeypatch.setenv("AUDIOTHECA_LIBRARY_ROOTS", str(library))
    monkeypatch.setattr(pipeline, "CONFIG_PATH", tmp_path / "import.json")
    monkeypatch.setattr(ledger, "LEDGER_PATH", tmp_path / "ledger.jsonl")
    monkeypatch.setattr(run_items, "reports_dir", lambda: tmp_path)
    pipeline.save_settings(incoming=str(folder), library_root=str(library),
                           default_bin="a", auto_apply_threshold=0.5)
    return folder


def test_auto_waits_for_complete_tree(incoming, monkeypatch):
    pack = incoming / "Native Instruments Kontakt 9.9"
    nested = pack / "disc"
    nested.mkdir(parents=True)
    for i in range(500):
        file = nested / f"{i:03}.wav"
        file.touch()
        _age(file)
    last = nested / "zzz.wav"
    last.touch()
    _age(nested)
    _age(pack)

    def waiting(reason):
        result = pipeline.auto_apply(library_root=incoming.parent)
        assert result["applied"] == 0
        assert reason in result["waiting_reasons"][pack.name]
        assert pack.exists()

    waiting("Recently changed")
    _age(last)
    partial = nested / "disk1.PART"
    partial.touch()
    _age(partial)
    _age(nested)
    waiting("Unfinished download")
    partial.unlink()
    _age(nested)
    original = Path.iterdir

    def inaccessible(path):
        if path == nested:
            raise PermissionError("Cannot list nested files")
        return original(path)

    monkeypatch.setattr(Path, "iterdir", inaccessible)
    waiting("Cannot list nested files")


def test_auto_rechecks_after_verifying_content(incoming, monkeypatch):
    pack = incoming / "Native Instruments Kontakt 9.9"
    pack.mkdir()
    _age(pack)
    original = ledger.content_identity

    def write_during_verification(path):
        digest = original(path)
        (pack / "late.part").write_bytes(b"downloading")
        _age(pack)
        return digest

    monkeypatch.setattr(ledger, "content_identity", write_during_verification)
    result = pipeline.auto_apply(library_root=incoming.parent)
    assert result["applied"] == 0
    assert "late.part" in result["errors"][0]["error"]
    assert (pack / "late.part").is_file()
    assert not ledger.LEDGER_PATH.exists()


def test_import_decisions_follow_content_and_undo_requires_a_person(incoming, client):
    first = incoming / "Native Instruments Kontakt 9.9.zip"
    second = incoming / "Native Instruments Massive 5.7.zip"
    for entry in [first, second]:
        entry.write_bytes(b"one")
        _age(entry)
    body = {"items": [{"path": str(first), "action": "apply"}, {"path": str(second), "action": "skip"},
                      {"path": str(incoming / "gone"), "action": "skip"}], "dry_run": False, "confirm_live": True}
    result = client.post("/api/import/apply", json=body).json()
    assert (result["moves"], result["skipped"], result["failed"]) == (1, 1, 1)
    assert len(result["results"]) == 3
    assert not pipeline.list_incoming()["items"]
    assert ledger.rollback_batch(result["batch_id"])["rolled_back"] == 1
    restored, = client.get("/api/import").json()["items"]
    assert restored["restored"] and restored["path"] == str(first)
    assert pipeline.auto_apply(library_root=incoming.parent)["applied"] == 0
    assert first.exists() and second.exists()
    for entry in [first, second]:
        entry.write_bytes(b"two")
        _age(entry)
    proposals = pipeline.list_incoming()["items"]
    assert len(proposals) == 2 and not any(i["restored"] for i in proposals)
    with pytest.raises(ValueError, match="review again"):
        pipeline.apply(str(first), "apply", library_root=incoming.parent, dry_run=False,
                       revision=restored["revision"])


def test_import_oversize_rejected_before_work(incoming, client):
    item = incoming / "entry.wav"
    item.write_bytes(b"audio")
    _age(item)
    decisions = [{"path": str(item), "action": "skip"}] * 501
    before = pipeline.CONFIG_PATH.read_bytes()
    for dry in (True, False):
        result = client.post("/api/import/apply", json={"items": decisions, "dry_run": dry, "confirm_live": True})
        assert result.status_code == 400 and "500" in result.json()["detail"]
        assert pipeline.CONFIG_PATH.read_bytes() == before
    result = client.post("/api/import/apply", json={"items": decisions[:500], "dry_run": True})
    assert len(result.json()["results"]) == result.json()["skipped"] == 500


def test_one_scan_index_for_each_manual_or_automatic_batch(incoming, client, monkeypatch):
    loads = []
    monkeypatch.setattr(run_items, "latest_stamp", lambda: "20261227_1200")

    def load(stamp):
        loads.append(stamp)
        return [{"item_name": "Native Instruments Kontakt 7.1", "section": "b", "vendor": ""}]

    monkeypatch.setattr(run_items, "load_items", load)
    decisions = []
    for version in ["7.2", "7.3"]:
        entry = incoming / f"Native Instruments Kontakt {version}.zip"
        entry.write_bytes(b"audio")
        _age(entry)
        decisions.append({"path": str(entry), "action": "apply"})
    result = client.post("/api/import/apply", json={"items": decisions, "dry_run": True}).json()
    assert result["moves"] == 2 and len(loads) == 1
    assert all((incoming.parent / "b") in Path(r["destination"]).parents for r in result["results"])
    result = pipeline.auto_apply(library_root=incoming.parent)
    assert result["applied"] == 2 and len(loads) == 2
    assert len({r["batch_id"] for r in result["results"]}) == 1
