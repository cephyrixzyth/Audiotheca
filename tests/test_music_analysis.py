"""Tempo, key, chords, sections, loop/one-shot detection, and renaming files from tags."""

from __future__ import annotations

import numpy as np
import pytest

from api import security
from audiotheca import music_analysis, tag_io, tag_rename

sf = pytest.importorskip("soundfile")
RATE = 22050
C, G, AM, F, DM, E = [60, 64, 67], [55, 59, 62], [57, 60, 64], [53, 57, 60], [50, 53, 57], [52, 56, 59]


def _chord(notes, seconds, harmonics=4):
    t = np.arange(int(RATE * seconds)) / RATE
    return sum(0.12 / h * np.sin(2 * np.pi * 440 * 2 ** ((n - 69) / 12) * h * t)
               for n in notes for h in range(1, harmonics + 1))


def _kick(seconds=0.3):
    t = np.arange(int(RATE * seconds)) / RATE
    return 0.8 * np.sin(2 * np.pi * (50 + 100 * np.exp(-t * 30)) * t) * np.exp(-t * 12)


def _bars(progression, bpm=120, harmonics=4):
    beat = 60 / bpm
    out = []
    for notes in progression:
        bar = _chord(notes, beat * 4, harmonics)
        for b in range(4):
            start = int(b * beat * RATE)
            hit = _kick()[: len(bar) - start]
            bar[start:start + len(hit)] += hit
        out.append(bar)
    return np.concatenate(out) / 2


@pytest.fixture
def lib(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    (root / "pack").mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_ANALYSIS_SYNC", "1")
    return root


def test_loop_tempo_key_and_chords(lib):
    path = lib / "pack" / "keys loop.wav"
    sf.write(path, _bars([C, G, AM, F] * 2), RATE, subtype="PCM_16")
    result = music_analysis.analyse(path)
    assert result["tempo"]["bpm"] == 120 and result["tempo"]["bars"] == 8
    assert result["key"]["key"] in {"C", "Am"} and result["key"]["camelot"] in {"8B", "8A"}
    assert [c["chord"] for c in result["chords"]] == ["C", "G", "Am", "F"] * 2
    assert result["kind"]["kind"] == "loop"
    assert abs(result["beats"][1] - result["beats"][0] - 0.5) < 0.03


def test_one_shot_has_no_tempo_or_key(lib):
    path = lib / "pack" / "kick.wav"
    sf.write(path, np.concatenate([_kick(0.4), np.zeros(int(RATE * 0.2))]) / 2, RATE, subtype="PCM_16")
    result = music_analysis.analyse(path)
    assert result["kind"]["kind"] == "one-shot"
    assert result["tempo"]["bpm"] is None and result["key"]["key"] is None


def test_song_sections_repeat(lib):
    verse = _bars([C, G, C, G] * 2)
    chorus = _bars([AM, F, DM, E] * 2, harmonics=9) * 0.7
    path = lib / "pack" / "song.flac"
    sf.write(path, np.concatenate([verse, chorus, verse, chorus]), RATE, subtype="PCM_16")
    result = music_analysis.analyse(path)
    assert result["kind"]["kind"] == "track"
    assert abs(result["tempo"]["bpm"] - 120) < 1.5
    assert [s["label"] for s in result["sections"]] == ["A", "B", "A", "B"]
    assert abs(result["sections"][1]["start"] - 16) < 1.0
    assert set(result["presence"]) >= {"drums", "bass", "vocals"} and result["presence_source"] == "spectrum"
    assert result["description"]["mood"]


def test_analysis_job_stamps_tags_and_api(client, lib):
    path = lib / "pack" / "keys loop.flac"
    sf.write(path, _bars([C, G, AM, F]), RATE, subtype="PCM_16")
    one = client.get("/api/music-analysis/file", params={"path": str(path)}).json()
    assert one["tempo"]["bpm"] == 120
    assert client.post("/api/music-analysis/jobs", json={"paths": [str(lib / "pack")], "write_tags": True}
                       ).status_code == 400
    job = client.post("/api/music-analysis/jobs", json={"paths": [str(lib / "pack")], "write_tags": True,
                                                        "confirm_live": True}).json()
    assert job["state"] == "done" or client.get(f"/api/music-analysis/jobs/{job['id']}").json()["state"] == "done"
    tags = tag_io.read(path)
    assert tags["bpm"] == ["120"] and tags["initialkey"][0] in {"C", "Am"}


def test_rename_by_tags_preview_apply_undo(client, lib):
    album = lib / "incoming"
    album.mkdir()
    for n, title in enumerate(["Intro", "Song: Two?"], start=1):
        path = album / f"track{n}.flac"
        sf.write(path, np.zeros((RATE, 2)), RATE, subtype="PCM_16")
        tag_io.write(path, {"title": [title], "artist": ["Band"], "album": ["Band"], "tracknumber": [f"{n}/2"],
                            "date": ["1999-03-01"]})
    (album / "track1.lrc").write_text("[00:00]hi")
    body = {"paths": [str(album)], "template": "{albumartist}/{album}[ ({year})]/[{disc}-]{track} {title}",
            "destination": str(lib / "Music")}
    plan = client.post("/api/tag-rename/plan", json=body).json()
    targets = sorted(r["target"] for r in plan["rows"])
    assert targets == [str(lib / "Music" / "Band" / "Band (1999)" / "01 Intro.flac"),
                       str(lib / "Music" / "Band" / "Band (1999)" / "02 Song Two.flac")], targets
    assert client.post("/api/tag-rename/apply", json=body).status_code == 400
    applied = client.post("/api/tag-rename/apply", json={**body, "confirm_live": True}).json()
    assert applied["moved"] == 2, applied
    moved = lib / "Music" / "Band" / "Band (1999)"
    assert (moved / "01 Intro.lrc").is_file() and not album.exists()
    undo = client.post(f"/api/tag-rename/batches/{applied['batch']}/undo", json={"confirm_live": True}).json()
    assert undo == {"restored": 2, "conflicts": []}
    assert (album / "track1.flac").is_file() and (album / "track1.lrc").is_file()
    assert not (lib / "Music").exists()


def test_rename_collisions_missing_and_stamping(lib):
    folder = lib / "pack"
    for name in ("a.flac", "b.flac"):
        sf.write(folder / name, np.zeros(RATE), RATE, subtype="PCM_16")
        tag_io.write(folder / name, {"title": ["Same"]})
    plan = tag_rename.plan([folder], "{title}")
    assert plan["summary"] == {"collision": 2}
    plan = tag_rename.plan([folder], "{artist} - {title}")
    assert plan["summary"] == {"missing": 2} and plan["rows"][0]["missing"] == ["artist"]
    loop = folder / "groove 90bpm Am.wav"
    sf.write(loop, _bars([AM, F]), RATE, subtype="PCM_16")
    stamped = tag_rename.plan([loop], "{kind}/{name}[ {bpm}bpm][ {key}]", analyse=True)
    row = stamped["rows"][0]
    assert row["target"].endswith("Loops/groove 120bpm Am.wav") or row["target"].endswith("Loops/groove 120bpm C.wav"), row
    with pytest.raises(tag_rename.RenameError):
        tag_rename.plan([folder], "../{title}")
    with pytest.raises(tag_rename.RenameError):
        tag_rename.plan([folder], "{title}/static")
