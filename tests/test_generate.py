"""Sound generation and voice conversion through extensions."""

from __future__ import annotations

from pathlib import Path

import pytest

from api import security
from audiotheca import generate


@pytest.fixture
def library(monkeypatch, tmp_path):
    root = tmp_path / "library"
    root.mkdir()
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_GENERATE_SYNC", "1")
    generate._jobs.clear()
    return root


def _hooks(monkeypatch, gen=None, voice=None):
    found = {"generate_audio": ("fake", gen) if gen else None, "convert_voice": ("fake", voice) if voice else None}
    monkeypatch.setattr(generate, "_hook", lambda name: found[name])


def test_status_explains_how_to_add_an_extension(client, monkeypatch, library):
    _hooks(monkeypatch)
    body = client.get("/api/generate/status").json()
    assert body["generate"] is None and body["voice"] is None
    assert "generate_audio" in body["help"]["notes"][0]
    assert client.post("/api/generate/start", json={"prompt": "rain"}).status_code == 400


def test_generation_writes_a_new_file_under_the_library(client, monkeypatch, library):
    calls = []

    def gen(prompt, kind, seconds, out_path):
        calls.append((prompt, kind, seconds))
        Path(out_path).write_bytes(b"RIFF....")
        return out_path

    _hooks(monkeypatch, gen=gen)
    job = client.post("/api/generate/start", json={"kind": "music", "prompt": "slow piano, rain", "seconds": 12}).json()
    assert job["status"] == "done", job
    path = Path(job["path"])
    assert path.parent == library / "Generated" and path.name.startswith("music-slow-piano-rain-")
    assert calls == [("slow piano, rain", "music", 12.0)]
    assert client.get(f"/api/generate/jobs/{job['id']}").json()["status"] == "done"
    assert client.get("/api/generate/jobs/nope").status_code == 404


def test_generation_refuses_bad_input_and_reports_failures(client, monkeypatch, library):
    _hooks(monkeypatch, gen=lambda prompt, kind, seconds, out_path: None)
    assert client.post("/api/generate/start", json={"kind": "opera", "prompt": "x"}).status_code == 400
    assert client.post("/api/generate/start", json={"prompt": "  "}).status_code == 400
    assert client.post("/api/generate/start", json={"prompt": "x", "seconds": 9999}).status_code == 400
    job = client.post("/api/generate/start", json={"prompt": "door slam"}).json()
    assert job["status"] == "failed" and "did not write" in job["error"]
    monkeypatch.setattr(security, "path_is_read_only", lambda path: True)
    assert client.post("/api/generate/start", json={"prompt": "door slam"}).status_code == 409


def test_voice_conversion_takes_the_recording_and_cleans_up(client, monkeypatch, library):
    seen = []

    def voice(path, name, out_path):
        seen.append((Path(path).read_bytes(), name))
        Path(out_path).write_bytes(b"RIFF-converted")
        return out_path

    _hooks(monkeypatch, voice=voice)
    res = client.post("/api/generate/voice", params={"voice": "Alto", "name": "Lead vox"}, content=b"RIFF-take")
    job = res.json()
    assert res.status_code == 200 and job["status"] == "done", job
    assert seen == [(b"RIFF-take", "Alto")]
    assert Path(job["path"]).read_bytes() == b"RIFF-converted"
    assert not list((library / "Generated").glob(".voice-in-*"))
    assert client.post("/api/generate/voice", params={"voice": "Alto"}, content=b"").status_code == 400
