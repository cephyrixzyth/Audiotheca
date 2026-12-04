"""The generic spec invoke route must not bypass the checks of the dedicated endpoints."""

from __future__ import annotations

import zipfile


def _library(tmp_path, monkeypatch):
    import api.security as sec

    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(sec, "library_roots", lambda: [library.resolve()])
    return library


def test_spec_invoke_refuses_shred(client, tmp_path, monkeypatch):
    library = _library(tmp_path, monkeypatch)
    victim = library / "keep.wav"
    victim.write_bytes(b"RIFF" + b"\x00" * 64)
    res = client.post("/api/spec/SHRED-ERASE/invoke", json={"path": str(victim), "passes": 1})
    assert res.status_code == 403
    assert victim.read_bytes().startswith(b"RIFF")


def test_spec_invoke_refuses_file_writers(client, tmp_path, monkeypatch):
    _library(tmp_path, monkeypatch)
    out = tmp_path / "elsewhere" / "bundle.zip"
    for code, body in (
        ("XFER-BNDL", {"output": str(out), "files": [str(tmp_path)]}),
        ("PROP-INJ", {"path": str(tmp_path / "a.wav"), "tags": {"x": "y"}}),
        ("TAG-PROP", {"paths": [str(tmp_path / "a.wav")], "tags": {"x": "y"}}),
        ("DAW-SIDE", {"home": str(tmp_path / "anywhere")}),
    ):
        res = client.post(f"/api/spec/{code}/invoke", json=body)
        assert res.status_code == 403, code
    assert not out.exists()
    assert not (tmp_path / "anywhere").exists()


def test_spec_invoke_reads_only_inside_the_library(client, tmp_path, monkeypatch):
    library = _library(tmp_path, monkeypatch)
    outside = tmp_path / "secret.txt"
    outside.write_text("api-token-value", encoding="utf-8")
    res = client.post("/api/spec/CARVE-STR/invoke", json={"path": str(outside)})
    assert res.status_code == 403
    inside = library / "readme.txt"
    inside.write_text("hello strings here", encoding="utf-8")
    res = client.post("/api/spec/CARVE-STR/invoke", json={"path": str(inside)})
    assert res.status_code == 200


def test_spec_invoke_text_only_codes_still_work(client):
    res = client.post("/api/spec/PTH-NRM/invoke", json={"path": r"C:\Users\Test\verylongpath"})
    assert res.status_code == 200


def test_bundle_export_stays_in_workspace(client, tmp_path, monkeypatch):
    home = tmp_path / "home"
    reports = home / "dedupe_reports"
    reports.mkdir(parents=True)
    (reports / "transaction_ledger.jsonl").write_text('{"x":1}\n', encoding="utf-8")
    (reports / "security_audit.jsonl").write_text('{"event":"x"}\n', encoding="utf-8")
    monkeypatch.setenv("AUDIOTHECA_HOME", str(home))
    escape = tmp_path / "outside" / "evil.zip"
    res = client.post("/api/tools/bundle/export", json={"output": str(escape), "home": str(tmp_path)})
    assert res.status_code == 200
    assert not escape.exists()
    written = home / "exports" / "evil.zip"
    assert res.json()["output"] == str(written)
    with zipfile.ZipFile(written) as zf:
        names = zf.namelist()
    assert "transaction_ledger.jsonl" in names
    assert "security_audit.jsonl" in names


def test_quarantine_analyze_rejects_paths_outside_the_library(client, tmp_path, monkeypatch):
    _library(tmp_path, monkeypatch)
    outside = tmp_path / "tool.exe"
    outside.write_bytes(b"MZ" + b"\x00" * 64)
    res = client.post("/api/security/quarantine/analyze", json={"path": str(outside)})
    assert res.status_code == 403
