"""Optional, local speech transcripts and search across them."""

from __future__ import annotations

import pytest

from api import security
from audiotheca import transcripts


@pytest.fixture
def library(monkeypatch, tmp_path):
    root = tmp_path / "library"
    (root / "talks").mkdir(parents=True)
    a = root / "talks" / "Interview.wav"
    a.write_bytes(b"RIFF....")
    b = root / "talks" / "Outro.flac"
    b.write_bytes(b"fLaC....")
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_TRANSCRIPTS_SYNC", "1")
    monkeypatch.setenv("AUDIOTHECA_TRANSCRIPTS_DIR", str(tmp_path / "store"))
    transcripts._jobs.clear()
    return root, a, b


def _fake(monkeypatch, said=None):
    calls = []

    def transcribe(path, language):
        calls.append((path, language))
        return said or [{"start": 0.0, "end": 1.0, "text": "welcome back"}, {"start": 1.2, "end": 1.6, "text": "everyone."}]

    monkeypatch.setattr(transcripts, "_extension_hook", lambda: ("fake", transcribe))
    return calls


def test_status_explains_install_when_no_engine(client, monkeypatch, library):
    monkeypatch.setattr(transcripts, "_extension_hook", lambda: None)
    monkeypatch.setattr(transcripts, "_has", lambda name: False)
    monkeypatch.setattr(transcripts, "_whisper_cpp", lambda: None)
    data = client.get("/api/transcripts/status").json()
    assert data["available"] is False
    assert "faster-whisper" in data["install"]["command"]
    r = client.post("/api/transcripts/start", json={"paths": [str(library[1])]})
    assert r.status_code == 400


def test_folder_job_transcribes_stores_and_searches(client, monkeypatch, library):
    root, a, b = library
    calls = _fake(monkeypatch)
    job = client.post("/api/transcripts/start", json={"paths": [str(root / "talks")], "language": "en"}).json()
    assert job["status"] == "done" and job["total"] == 2 and not job["failed"]
    assert {c[1] for c in calls} == {"en"}
    rec = client.get("/api/transcripts/file", params={"path": str(a)}).json()
    assert [w["text"] for w in rec["words"]] == ["welcome", "back", "everyone."]
    assert rec["words"][1]["start"] == 0.5
    hits = client.get("/api/transcripts/search", params={"q": "back every"}).json()
    assert hits["files"] == 2 and hits["hits"][0]["match"] == "back everyone."
    srt = client.get("/api/transcripts/file.srt", params={"path": str(a)})
    assert "00:00:00,000 --> 00:00:01,600" in srt.text
    # A second run skips files whose transcript is current.
    again = client.post("/api/transcripts/start", json={"paths": [str(a)]}).json()
    assert again["skipped"] == 1 and len(calls) == 2


def test_changed_file_needs_a_new_transcript(client, monkeypatch, library):
    _, a, _ = library
    _fake(monkeypatch)
    client.post("/api/transcripts/start", json={"paths": [str(a)]})
    a.write_bytes(b"RIFF changed and longer")
    assert client.get("/api/transcripts/file", params={"path": str(a)}).status_code == 404


def test_paths_outside_the_library_are_refused(client, monkeypatch, library, tmp_path):
    _fake(monkeypatch)
    outside = tmp_path / "elsewhere.wav"
    outside.write_bytes(b"RIFF")
    assert client.post("/api/transcripts/start", json={"paths": [str(outside)]}).status_code in (400, 403)


def test_clip_upload_is_transcribed_and_not_kept(client, monkeypatch, library, tmp_path):
    _fake(monkeypatch)
    job = client.post("/api/transcripts/audio?language=de", content=b"RIFF fake audio").json()
    assert job["status"] == "done"
    done = client.get(f"/api/transcripts/jobs/{job['id']}").json()
    assert [w["text"] for w in done["result"]["words"]][:2] == ["welcome", "back"]
    assert not list((tmp_path / "store").glob("*.json"))


def test_bad_words_from_an_engine_are_dropped(monkeypatch):
    words = transcripts._clean_words([{"start": 2, "end": 1, "text": "x"}, {"start": "a"}, "junk", {"start": 0, "end": 0.2, "text": "ok"}])
    assert [w["text"] for w in words] == ["ok"]
