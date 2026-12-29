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


def test_saves_lossy_bounces(studio_client):
    client, library = studio_client
    for name in ("mix.mp3", "mix.m4a", "mix.opus"):
        assert client.post("/api/studio/bounces", params={"name": name}, content=b"x").status_code == 200
    assert sorted(p.suffix for p in (library / "Studio Bounces").iterdir()) == [".m4a", ".mp3", ".opus"]


def test_transcode_command_maps_tags():
    from api.routers.studio import transcode_command

    cmd = transcode_command("ffmpeg", "in.wav", "out.mp3", "mp3", 192, {"title": "Song", "albumArtist": "Band", "evil": "x"})
    assert cmd[-1] == "out.mp3"
    assert "title=Song" in cmd and "album_artist=Band" in cmd
    assert not any(part.startswith("evil") for part in cmd)
    assert cmd[cmd.index("-b:a") + 1] == "192k"


def test_transcode_rejects_unknown_format(studio_client):
    client, _library = studio_client
    assert client.post("/api/studio/transcode", params={"format": "exe"}, content=b"x" * 100).status_code == 400


def test_transcode_without_ffmpeg(studio_client, monkeypatch):
    from audiotheca import convert

    client, _library = studio_client
    monkeypatch.setattr(convert, "_ffmpeg", lambda: None)
    res = client.post("/api/studio/transcode", params={"format": "aac"}, content=b"x" * 100)
    assert res.status_code == 501
    assert client.get("/api/studio/transcode/status").json()["available"] is False


def test_transcode_with_ffmpeg(studio_client, tmp_path):
    import io
    import shutil
    import struct
    import wave

    from audiotheca import convert

    if not convert._ffmpeg() or not shutil.which(convert._ffmpeg() or ""):
        pytest.skip("ffmpeg not installed")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(48000)
        w.writeframes(b"".join(struct.pack("<hh", (i * 37) % 2000 - 1000, 0) for i in range(48000)))
    client, _library = studio_client
    res = client.post("/api/studio/transcode", params={"format": "mp3", "bitrate": 128, "tags": '{"title": "Test"}'}, content=buf.getvalue())
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "audio/mpeg"
    assert res.content[:3] == b"ID3" or res.content[0] == 0xFF
