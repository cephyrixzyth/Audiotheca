"""CUE sheet splitting and sample pack licences and usage."""

from __future__ import annotations

import numpy as np
import pytest

from api import security
from audiotheca import cue_split, daw_projects, pack_tools, tag_io
from audiotheca.local_storage import write_json

sf = pytest.importorskip("soundfile")
RATE = 44100
CUE = '''REM GENRE Jazz
REM DATE 1999
PERFORMER "The Trio"
TITLE "Live Set"
FILE "Live Set.wav" WAVE
  TRACK 01 AUDIO
    TITLE "Hidden Song"
    INDEX 00 00:00:00
    INDEX 01 00:03:00
  TRACK 02 AUDIO
    TITLE "Second: Song"
    PERFORMER "Guest"
    ISRC USABC9900002
    INDEX 00 00:05:00
    INDEX 01 00:06:00
  TRACK 03 AUDIO
    TITLE "Third"
    INDEX 01 00:08:37
'''


@pytest.fixture
def lib(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    root.mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(daw_projects, "INDEX_PATH", tmp_path / "home" / "daw_project_index.json")
    return root


def _image(folder):
    # Each second holds its own constant value, so split points can be checked sample by sample.
    data = np.repeat(np.arange(10, dtype=np.int16) * 1000, RATE)
    sf.write(folder / "Live Set.flac", np.stack([data, data], 1), RATE, subtype="PCM_16")
    (folder / "Live Set.cue").write_text(CUE, encoding="cp1252")


def test_cue_parse_and_gap_modes(lib):
    _image(lib)
    info = cue_split.inspect(lib / "Live Set.cue")
    assert info["image"].endswith("Live Set.flac") and info["album"]["genre"] == "Jazz"
    spans = [(t["number"], t["start"], t["end"]) for t in info["tracks"]]
    assert spans == [(0, 0.0, 3.0), (1, 3.0, 6.0), (2, 6.0, 8.4933), (3, 8.4933, 10.0)]
    drop = cue_split.inspect(lib / "Live Set.cue", gaps="drop")["tracks"]
    assert [(t["start"], t["end"]) for t in drop][1] == (3.0, 5.0)
    prepend = cue_split.inspect(lib / "Live Set.cue", gaps="prepend")["tracks"]
    assert prepend[0]["number"] == 1 and prepend[0]["start"] == 0.0 and prepend[1]["start"] == 5.0
    assert cue_split.find_sheets(lib)[0]["tracks"] == 3


def test_cue_split_is_sample_exact_tagged_and_undoable(client, lib):
    _image(lib)
    body = {"path": str(lib / "Live Set.cue"), "format": "flac"}
    assert client.post("/api/cue/split", json=body).status_code == 400
    result = client.post("/api/cue/split", json={**body, "confirm_live": True}).json()
    assert result["tracks"] == 4, result
    second = lib / "02 Second Song.flac"
    audio, rate = sf.read(second, dtype="int16")
    assert rate == RATE and len(audio) == (8 * 75 + 37 - 6 * 75) * RATE // 75
    assert audio[0, 0] == 6000 and audio[-1, 0] == 8000
    tags = tag_io.read(second)
    assert tags["artist"] == ["Guest"] and tags["albumartist"] == ["The Trio"] and tags["isrc"] == ["USABC9900002"]
    assert tags["tracknumber"] == ["2/4"] and tags["date"] == ["1999"]
    total = sum(len(sf.read(p)[0]) for p in result["written"])
    assert total == 10 * RATE
    again = client.post("/api/cue/split", json={**body, "confirm_live": True})
    assert again.status_code == 400 and "exist" in again.json()["detail"]
    undo = client.post(f"/api/cue/batches/{result['batch']}/undo", json={"confirm_live": True}).json()
    assert undo == {"removed": 4} and not second.exists() and (lib / "Live Set.flac").exists()


def test_embedded_cuesheet(lib):
    _image(lib)
    tag_io.write(lib / "Live Set.flac", {})
    from mutagen.flac import FLAC

    flac = FLAC(lib / "Live Set.flac")
    flac["CUESHEET"] = CUE
    flac.save()
    assert cue_split.inspect(lib / "Live Set.flac")["tracks"][2]["title"] == "Second: Song"


def test_pack_licences_detected_saved_and_inherited(client, lib):
    cc = lib / "Field Sounds"
    rf = lib / "Drum Kit"
    bare = lib / "Mystery"
    for folder in (cc, rf, bare):
        folder.mkdir()
        sf.write(folder / "one.wav", np.zeros(4410), RATE, subtype="PCM_16")
    (cc / "LICENSE.txt").write_text("Released under Creative Commons Attribution-NonCommercial 4.0 (CC BY-NC).")
    (rf / "Read Me.txt").write_text("All sounds are 100% royalty-free. Samples may not be resold or redistributed "
                                    "as part of another sample pack. Bought from Loopmasters.")
    data = client.get("/api/packs", params={"root": str(lib)}).json()
    rows = {r["name"]: r for r in data["packs"]}
    assert rows["Field Sounds"]["licence"] == "cc_by_nc"
    assert rows["Drum Kit"]["licence"] == "royalty_free" and rows["Drum Kit"]["store"] == "Loopmasters"
    assert "No resale" in rows["Drum Kit"]["restrictions"]
    assert rows["Mystery"]["licence"] == "unknown"
    assert data["flags"]["unknown_licence"] == 1 and data["flags"]["no_commercial_use"] == 1
    saved = client.put("/api/packs/record", json={"folder": str(bare), "licence": "cc_by",
                                                  "attribution": "Sounds by Someone", "order_ref": "A-1"}).json()
    assert saved["licence"] == "cc_by"
    assert client.put("/api/packs/record", json={"folder": str(bare), "licence": "stolen"}).status_code == 400
    sub = bare / "deep"
    sub.mkdir()
    sf.write(sub / "two.wav", np.zeros(4410), RATE, subtype="PCM_16")
    assert client.get("/api/packs/file", params={"path": str(sub / "two.wav")}).json()["licence"] == "cc_by"
    client.put("/api/packs/file", json={"path": str(sub / "two.wav"), "licence": "cc0"})
    assert pack_tools.licence_for(sub / "two.wav") == {"licence": "cc0", "from": "file"}
    csv_text = client.get("/api/packs/export", params={"root": str(lib)}).text
    assert "Sounds by Someone" in csv_text and "Royalty-free" in csv_text


def test_unused_packs_credits_and_move(client, lib):
    used, unused = lib / "Used Pack", lib / "Unused Pack"
    for folder in (used, unused):
        folder.mkdir()
        sf.write(folder / f"{folder.name} hit.wav", np.zeros(4410), RATE, subtype="PCM_16")
    pack_tools.save(used, {"licence": "cc_by", "attribution": "Hits by A. Person"})
    write_json(daw_projects.INDEX_PATH, {"version": 1, "roots": [], "indexed_at": "2026-12-01T00:00:00+00:00",
                                         "errors": [], "projects": [
        {"path": "/elsewhere/song.als", "name": "Song", "daw": "ableton", "modified": "2026-11-30T00:00:00+00:00",
         "plugins": [], "samples": [str(used / "Used Pack hit.wav")]},
        {"path": "C:/Other PC/beat.als", "name": "Beat", "daw": "ableton", "modified": "2026-12-01T00:00:00+00:00",
         "plugins": [], "samples": ["D:/Samples/Used Pack/Used Pack hit.wav"]}]})
    rows = {r["name"]: r for r in client.get("/api/packs", params={"root": str(lib)}).json()["packs"]}
    assert rows["Used Pack"]["usage"]["projects"] == 2 and rows["Used Pack"]["usage"]["by_name_only"] == 1
    assert rows["Unused Pack"]["usage"]["projects"] == 0
    credits = client.get("/api/packs/credits", params={"project": "/elsewhere/song.als"}).json()
    assert credits["credits"] == ["Hits by A. Person"] and credits["problems"] == []
    moved = client.post("/api/packs/move-unused", json={"folders": [str(used), str(unused)],
                                                         "confirm_live": True}).json()
    assert moved["moved"] == 1 and moved["skipped"][0]["path"] == str(used)
    assert (lib / "_Unused" / "Unused Pack").is_dir() and not unused.exists()
    back = client.post(f"/api/packs/batches/{moved['batch']}/undo", json={"confirm_live": True}).json()
    assert back["restored"] == 1 and unused.is_dir()
