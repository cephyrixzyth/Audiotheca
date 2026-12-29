"""Optional, local stem separation."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from api import security
from audiotheca import stems


@pytest.fixture
def library(monkeypatch, tmp_path):
    root = tmp_path / "library"
    (root / "songs").mkdir(parents=True)
    song = root / "songs" / "My Song.wav"
    song.write_bytes(b"RIFF")
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_STEMS_SYNC", "1")
    stems._jobs.clear()
    return root, song


def _fake_separator(monkeypatch, written=("vocals", "no_vocals")):
    def separate(path, out_dir, wanted):
        out = []
        for name in written:
            target = Path(out_dir) / f"{name}.wav"
            target.write_bytes(b"RIFF")
            out.append(str(target))
        return out

    monkeypatch.setattr(stems, "_extension_hook", lambda: ("fake", separate))


def test_status_explains_how_to_install_when_nothing_is_available(client, monkeypatch):
    monkeypatch.setattr(stems, "_extension_hook", lambda: None)
    monkeypatch.setattr(stems, "_demucs_available", lambda: False)
    body = client.get("/api/stems/status").json()
    assert body["available"] is False
    assert "pip install demucs" in body["install"]["command"]
    assert {m["id"] for m in body["modes"]} == {"two", "four", "six"}


def test_separation_writes_stems_under_the_library(client, monkeypatch, library):
    root, song = library
    _fake_separator(monkeypatch)
    assert client.get("/api/stems/status").json()["engine"] == "extension:fake"
    job = client.post("/api/stems/separate", json={"path": str(song), "mode": "two"}).json()
    assert job["status"] == "done", job
    assert [Path(p).name for p in job["stems"]] == ["vocals.wav", "no_vocals.wav"]
    assert Path(job["out_dir"]) == stems.output_dir(song, [root])
    assert Path(job["out_dir"]).parent == root / "Stems"
    assert client.get(f"/api/stems/jobs/{job['id']}").json()["status"] == "done"
    assert client.get("/api/stems/jobs/nope").status_code == 404


def test_separation_refuses_bad_input(client, monkeypatch, library, tmp_path):
    root, song = library
    _fake_separator(monkeypatch)
    assert client.post("/api/stems/separate", json={}).status_code == 400
    assert client.post("/api/stems/separate", json={"path": str(song), "mode": "eight"}).status_code == 400
    outside = tmp_path / "outside.wav"
    outside.write_bytes(b"RIFF")
    assert client.post("/api/stems/separate", json={"path": str(outside)}).status_code == 403
    monkeypatch.setattr(security, "path_is_read_only", lambda path: True)
    assert client.post("/api/stems/separate", json={"path": str(song)}).status_code == 409


def test_a_failing_separator_reports_its_error(client, monkeypatch, library):
    _root, song = library

    def broken(path, out_dir, wanted):
        raise RuntimeError("model missing")

    monkeypatch.setattr(stems, "_extension_hook", lambda: ("fake", broken))
    job = client.post("/api/stems/separate", json={"path": str(song)}).json()
    assert job["status"] == "failed"
    assert "model missing" in job["error"]


def test_demucs_command_line(monkeypatch, tmp_path):
    calls = []

    class Done:
        returncode = 0
        stdout = stderr = ""

    def fake_run(cmd, **kwargs):
        calls.append(cmd)
        out = Path(cmd[cmd.index("-o") + 1]) / "htdemucs"
        out.mkdir(parents=True)
        (out / "vocals.wav").write_bytes(b"RIFF")
        (out / "no_vocals.wav").write_bytes(b"RIFF")
        return Done()

    monkeypatch.setattr(stems.subprocess, "run", fake_run)
    song = tmp_path / "a.wav"
    song.write_bytes(b"RIFF")
    written = stems._run_demucs(song, tmp_path / "out", "two")
    assert sorted(p.name for p in written) == ["no_vocals.wav", "vocals.wav"]
    assert calls[0][:3] == [sys.executable, "-m", "demucs"]
    assert "--two-stems" in calls[0] and calls[0][-1] == str(song)


def test_existing_lists_only_verified_separated_stems_in_order(client, library, monkeypatch):
    root, song = library
    folder = root / stems.STEM_FOLDER / "My Song"
    folder.mkdir(parents=True)
    for name in ("other", "vocals", "drums", "bass"):
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    (folder / "notes.txt").write_text("x")
    assert stems.existing(song, [root]) == []  # legacy files lack source identity
    _fake_separator(monkeypatch, ("other", "vocals", "drums", "bass"))
    stems.separate(song, stems.output_dir(song, [root]))
    res = client.get("/api/stems/existing", params={"path": str(song)})
    assert res.status_code == 200, res.text
    assert [s["name"] for s in res.json()["stems"]] == ["drums", "bass", "vocals", "other"]
    other = root / "songs" / "Other Song.wav"
    other.write_bytes(b"RIFF")
    assert client.get("/api/stems/existing", params={"path": str(other)}).json()["stems"] == []


def test_stems_publish_one_complete_revision(library, monkeypatch):
    root, song = library
    other = root / "My Song.flac"
    other.write_bytes(song.read_bytes())
    target = stems.output_dir(song, [root])
    assert target != stems.output_dir(other, [root])
    assert stems.output_dir(root / "a+b.wav", [root]) != stems.output_dir(root / "a=b.wav", [root])
    for mode in ("four", "two", "four"):
        _fake_separator(monkeypatch, stems.MODES[mode]["stems"])
        written = stems.separate(song, target, mode)
        assert stems.existing(song, [root]) == written
        assert [p.stem for p in written] == stems.MODES[mode]["stems"]
        assert not stems.existing(other, [root])
    _fake_separator(monkeypatch, ["vocals"])
    with pytest.raises(stems.StemError):
        stems.separate(song, target, "two")
    assert stems.existing(song, [root]) == written
    song.write_bytes(b"next")
    assert not stems.existing(song, [root])
    song.write_bytes(b"RIFF")
    written[0].unlink()
    assert not stems.existing(song, [root])
