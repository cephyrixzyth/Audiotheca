"""Album lookup: search, match files to tracks, review, write tags and cover, undo."""

from __future__ import annotations

import json
import shutil
import subprocess
import urllib.parse

import numpy as np
import pytest

from api import security
from audiotheca import tag_io, tag_lookup

sf = pytest.importorskip("soundfile")
pytest.importorskip("mutagen")
RATE = 22050
REL = "11111111-2222-3333-4444-555555555555"
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 200


def _release() -> dict:
    tracks = [{"position": str(i + 1), "title": t, "length": 3000,
               "recording": {"id": f"rec-{i}", "title": t, "isrcs": [f"USX{i}"]}}
              for i, t in enumerate(["Opening Night", "Second Wind", "Closing Time"])]
    return {"id": REL, "title": "Night Album", "date": "2001-05-01", "barcode": "0123456789",
            "artist-credit": [{"name": "The Band", "artist": {"id": "art-1"}}],
            "release-group": {"id": "rg-1", "first-release-date": "2001", "genres": [{"name": "rock"}]},
            "label-info": [{"catalog-number": "CAT-1", "label": {"name": "Label X"}}],
            "cover-art-archive": {"front": True},
            "media": [{"format": "CD", "tracks": tracks}]}


@pytest.fixture
def net(monkeypatch):
    calls: list[str] = []

    def fake(url: str, headers: dict) -> bytes:
        calls.append(url)
        if url.startswith(f"{tag_lookup.MB_ROOT}/release/?"):
            query = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["query"][0]
            assert 'release:"Night Album"' in query
            return json.dumps({"releases": [{**_release(), "score": 100, "track-count": 3}]}).encode()
        if url.startswith(f"{tag_lookup.MB_ROOT}/release/{REL}"):
            return json.dumps(_release()).encode()
        if url.startswith(tag_lookup.CAA_ROOT):
            return JPEG
        raise AssertionError(url)

    tag_lookup.set_fetcher(fake)
    yield calls
    tag_lookup.set_fetcher(None)


@pytest.fixture
def album(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    folder = root / "The Band - Night Album (2001)"
    folder.mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    tone = np.zeros((RATE * 3, 2))
    for name in ("01 opening night.flac", "02 second wind.flac", "03 closing time.flac"):
        sf.write(folder / name, tone, RATE, subtype="PCM_16")
    tag_io.write(folder / "02 second wind.flac", {"genre": ["Jazz"]})
    return folder


def test_folder_name_guess():
    assert tag_lookup.guess_from_name("The Band - Night Album (2001) [FLAC]") == {
        "artist": "The Band", "album": "Night Album", "year": "2001"}


def test_lookup_review_write_and_undo(client, album, net):
    info = client.get("/api/tag-lookup/folder", params={"folder": str(album)}).json()
    assert info["album"] == "Night Album" and info["artist"] == "The Band" and len(info["files"]) == 3
    found = client.post("/api/tag-lookup/search", json={"artist": "The Band", "album": "Night Album"}).json()
    assert found["results"][0]["id"] == REL and found["results"][0]["catno"] == "CAT-1"
    body = {"folder": str(album), "source": "musicbrainz", "release_id": REL, "cover": "both"}
    plan = client.post("/api/tag-lookup/plan", json=body).json()
    rows = {r["name"]: r for r in plan["rows"]}
    assert all(r["by"] == "number" and r["score"] == 1.0 for r in rows.values())
    assert rows["02 second wind.flac"]["changes"]["genre"] == {"from": ["Jazz"], "to": ["rock"]}
    assert rows["01 opening night.flac"]["changes"]["tracknumber"]["to"] == ["1/3"]
    kept = client.post("/api/tag-lookup/plan", json={**body, "keep_existing": True}).json()
    assert "genre" not in {r["name"]: r for r in kept["rows"]}["02 second wind.flac"]["changes"]
    assert client.post("/api/tag-lookup/apply", json=body).status_code == 400
    applied = client.post("/api/tag-lookup/apply", json={**body, "confirm_live": True}).json()
    assert applied["written"] == 3 and applied["cover_file"].endswith("cover.jpg"), applied
    tags = tag_io.read(album / "03 closing time.flac")
    assert tags["title"] == ["Closing Time"] and tags["musicbrainz_albumid"] == [REL]
    assert tags["catalognumber"] == ["CAT-1"] and tags["isrc"] == ["USX2"]
    assert tag_io.read_cover(album / "01 opening night.flac") == JPEG
    batches = client.get("/api/tag-lookup/batches").json()["batches"]
    assert batches[0]["batch"] == applied["batch"] and batches[0]["label"] == "The Band - Night Album"
    undo = client.post(f"/api/tag-lookup/batches/{applied['batch']}/undo", json={"confirm_live": True}).json()
    assert undo == {"restored": 3, "conflicts": []}
    assert tag_io.read(album / "02 second wind.flac").get("genre") == ["Jazz"]
    assert "title" not in tag_io.read(album / "01 opening night.flac")
    assert tag_io.read_cover(album / "01 opening night.flac") is None and not (album / "cover.jpg").exists()


def test_title_matching_when_numbers_are_missing():
    files = [{"name": "b.flac", "tags": {"title": ["closing time"]}, "length": 3.1},
             {"name": "a.flac", "tags": {"title": ["Opening Nite"]}, "length": 3.0}]
    tracks = [{"disc": 1, "number": i + 1, "title": t, "length": 3.0}
              for i, t in enumerate(["Opening Night", "Second Wind", "Closing Time"])]
    pairs = {p["file"]["name"]: p for p in tag_lookup.match(files, tracks)}
    assert pairs["a.flac"]["track"]["title"] == "Opening Night" and pairs["a.flac"]["by"] == "title"
    assert pairs["b.flac"]["track"]["title"] == "Closing Time" and pairs["b.flac"]["score"] > 0.9


def test_air_gap_and_bad_input(client, album, monkeypatch, net):
    assert client.post("/api/tag-lookup/search", json={}).status_code == 400
    monkeypatch.setenv("AUDIOTHECA_AIR_GAP", "1")
    blocked = client.post("/api/tag-lookup/search", json={"album": "Night Album"}).json()
    assert "air-gap" in blocked["errors"]["musicbrainz"]
    assert client.post("/api/tag-lookup/plan", json={"folder": str(album), "source": "musicbrainz",
                                                     "release_id": "nope"}).status_code == 400
    with pytest.raises(tag_lookup.LookupError_):
        tag_lookup.fetch_cover("https://example.com/a.jpg")
    disc = tag_lookup.search(album="Night Album", sources=("discogs",))
    assert "token" in disc["errors"]["discogs"]


@pytest.mark.parametrize("ext", [".flac", ".mp3", ".ogg", ".wav", ".aiff", ".m4a"])
def test_tag_io_round_trip(tmp_path, ext):
    path = tmp_path / f"x{ext}"
    if ext == ".m4a":
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            pytest.skip("ffmpeg is needed to make an M4A file")
        subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=stereo", "-t", "1",
                        "-c:a", "aac", str(path)], check=True)
    else:
        kwargs = {"subtype": "PCM_16"} if ext in {".flac", ".wav", ".aiff"} else {}
        sf.write(path, np.zeros((RATE, 2)), RATE, **kwargs)
    values = {"title": ["T"], "artist": ["A"], "tracknumber": ["2/9"], "discnumber": ["1/2"], "date": ["2001"],
              "genre": ["rock", "pop"], "label": ["L"], "catalognumber": ["C1"], "isrc": ["I1"], "bpm": ["120"],
              "initialkey": ["8A"], "musicbrainz_albumid": [REL]}
    tag_io.write(path, values)
    got = tag_io.read(path)
    for key, value in values.items():
        assert got.get(key) == value, (key, got.get(key))
    tag_io.write(path, {"label": None, "genre": []})
    assert "label" not in tag_io.read(path) and "genre" not in tag_io.read(path)
    tag_io.write_cover(path, JPEG)
    assert tag_io.read_cover(path) == JPEG
    tag_io.write_cover(path, None)
    assert tag_io.read_cover(path) is None
