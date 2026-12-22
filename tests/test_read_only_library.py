"""Live actions say up front that a read-only library cannot be changed."""

from __future__ import annotations


def _read_only(monkeypatch, tmp_path):
    import api.security as sec

    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(sec, "library_roots", lambda: [library.resolve()])
    monkeypatch.setattr(sec, "path_is_read_only", lambda path: True)
    return library


def test_library_roots_report_read_only(client, tmp_path, monkeypatch):
    library = _read_only(monkeypatch, tmp_path)
    body = client.get("/api/security/library-roots").json()
    assert body["read_only"] == [str(library.resolve())]
    assert "Read/Write" in body["read_only_hint"]


def test_live_action_refused_with_clear_message(client, tmp_path, monkeypatch):
    _read_only(monkeypatch, tmp_path)
    res = client.post("/api/import/apply", json={
        "dry_run": False, "confirm_live": True, "items": [{"path": "x", "action": "skip"}],
    })
    assert res.status_code == 409
    assert "read-only" in res.json()["detail"]


def test_dry_runs_still_allowed(tmp_path, monkeypatch):
    import api.security as sec

    _read_only(monkeypatch, tmp_path)
    from api.deps import require_live

    assert require_live({}, "restructure") is True


def test_quarantine_refused_on_read_only_library(client, tmp_path, monkeypatch):
    library = _read_only(monkeypatch, tmp_path)
    target = library / "setup.exe"
    target.write_bytes(b"MZ")
    res = client.post("/api/security/quarantine", json={
        "confirm_live": True, "paths": [str(target)], "root": str(library),
    })
    assert res.status_code == 409


def test_writable_library_is_not_flagged(tmp_path):
    import api.security as sec

    assert sec.path_is_read_only(tmp_path) is False
