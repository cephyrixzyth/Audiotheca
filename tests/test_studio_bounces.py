"""Saving Studio bounces into the library."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.server import app


@pytest.fixture
def studio_client(api_token, monkeypatch, tmp_path):
    library = tmp_path / "library"
    library.mkdir()
    from api import security

    monkeypatch.setattr(security, "library_roots", lambda: [library])
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})
    return client, library


def test_saves_into_default_folder(studio_client):
    client, library = studio_client
    res = client.post("/api/studio/bounces", params={"name": "My mix.wav"}, content=b"RIFFdata")
    assert res.status_code == 200, res.text
    saved = library / "Studio Bounces" / "My mix.wav"
    assert saved.read_bytes() == b"RIFFdata"
    assert res.json()["path"] == str(saved)


def test_never_overwrites(studio_client):
    client, library = studio_client
    for _ in range(3):
        assert client.post("/api/studio/bounces", params={"name": "a.flac"}, content=b"x").status_code == 200
    names = sorted(p.name for p in (library / "Studio Bounces").iterdir())
    assert names == ["a (2).flac", "a (3).flac", "a.flac"]


def test_custom_folder_inside_library(studio_client):
    client, library = studio_client
    folder = library / "Mixes" / "2026"
    res = client.post("/api/studio/bounces", params={"name": "stems.zip", "folder": str(folder)}, content=b"PK")
    assert res.status_code == 200
    assert (folder / "stems.zip").is_file()


def test_rejects_outside_library(studio_client, tmp_path):
    client, _library = studio_client
    outside = tmp_path / "elsewhere"
    res = client.post("/api/studio/bounces", params={"name": "a.wav", "folder": str(outside)}, content=b"x")
    assert res.status_code == 403
    assert not outside.exists()


@pytest.mark.parametrize("name", ["evil.exe", "noext", "../x.wav/..", ""])
def test_rejects_bad_names(studio_client, name):
    client, library = studio_client
    res = client.post("/api/studio/bounces", params={"name": name}, content=b"x")
    assert res.status_code in (400, 415, 422)
    assert not any((library / "Studio Bounces").glob("*")) if (library / "Studio Bounces").exists() else True


def test_path_separators_are_flattened(studio_client):
    client, library = studio_client
    res = client.post("/api/studio/bounces", params={"name": "../../escape.wav"}, content=b"x")
    assert res.status_code == 200
    assert res.json()["path"].startswith(str(library / "Studio Bounces"))


def test_rejects_empty_body(studio_client):
    client, _library = studio_client
    assert client.post("/api/studio/bounces", params={"name": "a.wav"}, content=b"").status_code == 400


def test_requires_auth(studio_client):
    client, _library = studio_client
    client.headers.pop("Authorization", None)
    assert client.post("/api/studio/bounces", params={"name": "a.wav"}, content=b"x").status_code == 401
