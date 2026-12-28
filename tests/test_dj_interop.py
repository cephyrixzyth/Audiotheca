"""Serato markers in file tags and mapping foreign DJ library paths onto the library."""

from __future__ import annotations

import base64
import struct

import pytest
from fastapi.testclient import TestClient

from api.server import app
from audiotheca.dj_interop import (
    foreign_parts,
    parse_beatgrid,
    parse_markers2,
    read_serato_markers,
    resolve_foreign_paths,
)


def _entry(name: bytes, data: bytes) -> bytes:
    return name + b"\x00" + struct.pack(">I", len(data)) + data


def _cue(index: int, ms: int, name: str, rgb=(0xCC, 0, 0)) -> bytes:
    return _entry(b"CUE", b"\x00" + bytes([index]) + struct.pack(">I", ms) + b"\x00" + bytes(rgb) + b"\x00\x00" + name.encode() + b"\x00")


def _loop(index: int, start: int, end: int, name: str) -> bytes:
    body = b"\x00" + bytes([index]) + struct.pack(">II", start, end) + b"\xff\xff\xff\xff" + b"\x00\x27\xaa\xe1" + b"\x00\x01"
    return _entry(b"LOOP", body + name.encode() + b"\x00")


def markers2_body(payload: bytes) -> bytes:
    encoded = base64.b64encode(b"\x01\x01" + payload + b"\x00").rstrip(b"=")
    lines = b"\n".join(encoded[i:i + 72] for i in range(0, len(encoded), 72))
    return b"\x01\x01" + lines + b"\x00" * 16


def beatgrid_body(first: float, bpm: float) -> bytes:
    return b"\x01\x00" + struct.pack(">I", 1) + struct.pack(">ff", first, bpm) + b"\x00"


def test_parses_cues_loops_and_bpm_lock():
    payload = _entry(b"COLOR", b"\x00\xff\xff\xff") + _cue(1, 64_500, "Drop") + _cue(0, 1_250, "Intro") \
        + _loop(0, 30_000, 37_500, "Roll") + _entry(b"BPMLOCK", b"\x01")
    parsed = parse_markers2(markers2_body(payload))
    assert [(c["index"], c["position"], c["name"]) for c in parsed["cues"]] == [(0, 1.25, "Intro"), (1, 64.5, "Drop")]
    assert parsed["cues"][0]["color"] == "#cc0000"
    assert parsed["loops"] == [{"index": 0, "start": 30.0, "end": 37.5, "locked": True, "name": "Roll"}]
    assert parsed["bpm_lock"] is True


def test_parses_single_marker_beatgrid():
    grid = parse_beatgrid(beatgrid_body(0.125, 126.0))
    assert grid == {"first_beat": pytest.approx(0.125), "bpm": 126.0, "markers": 1}
    assert parse_beatgrid(b"\x02\x00") is None


def test_reads_markers_from_mp3_tags(tmp_path):
    mutagen = pytest.importorskip("mutagen")
    from mutagen.id3 import GEOB, ID3

    path = tmp_path / "Artist - Song.mp3"
    path.write_bytes(b"")
    tags = ID3()
    tags.add(GEOB(encoding=0, mime="application/octet-stream", desc="Serato Markers2", data=markers2_body(_cue(2, 10_000, "Vox"))))
    tags.add(GEOB(encoding=0, mime="application/octet-stream", desc="Serato BeatGrid", data=beatgrid_body(0.5, 128.0)))
    tags.save(str(path))
    assert mutagen  # imported for the tag classes above
    result = read_serato_markers(path)
    assert result["source"] == "serato"
    assert result["cues"][0]["index"] == 2 and result["cues"][0]["position"] == 10.0
    assert result["grid"]["bpm"] == 128.0


@pytest.mark.parametrize(("raw", "parts"), [
    ("file://localhost/C:/Music/House/Track%20One.mp3", ["Music", "House", "Track One.mp3"]),
    ("/:Users/:dj/:Music/:a.flac", ["Users", "dj", "Music", "a.flac"]),
    ("Macintosh HD/:Users/:dj/:a.flac", ["Macintosh HD", "Users", "dj", "a.flac"]),
    (r"D:\Crates\..\x.wav", ["Crates", "x.wav"]),
    ("/Volumes/USB/../../etc/passwd", ["Volumes", "USB", "etc", "passwd"]),
])
def test_foreign_parts(raw, parts):
    assert foreign_parts(raw) == parts


def test_resolves_by_folders_then_by_name(tmp_path):
    lib = tmp_path / "lib"
    (lib / "House").mkdir(parents=True)
    (lib / "Techno" / "2024").mkdir(parents=True)
    (lib / "Other" / "2024").mkdir(parents=True)
    (lib / "House" / "One.mp3").write_bytes(b"x")
    (lib / "Techno" / "2024" / "Two.flac").write_bytes(b"x")
    (lib / "Other" / "2024" / "Two.flac").write_bytes(b"x")
    result = resolve_foreign_paths([
        "file://localhost/C:/Users/me/Music/House/One.mp3",
        "/Users/me/DJ/Techno/2024/Two.flac",
        "/Users/me/Missing.mp3",
    ], [lib])
    resolved = result["resolved"]
    assert resolved["file://localhost/C:/Users/me/Music/House/One.mp3"] == str(lib / "House" / "One.mp3")
    assert resolved["/Users/me/DJ/Techno/2024/Two.flac"] == str(lib / "Techno" / "2024" / "Two.flac")
    assert resolved["/Users/me/Missing.mp3"] is None
    assert result["found"] == 2


def test_api_endpoints(api_token, monkeypatch, tmp_path):
    from api import security

    lib = tmp_path / "lib"
    lib.mkdir()
    (lib / "a.mp3").write_bytes(b"")
    monkeypatch.setattr(security, "library_roots", lambda: [lib])
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {api_token}"})
    res = client.post("/api/dj/resolve-paths", json={"paths": ["C:\\Music\\a.mp3", "../../a.mp3"]})
    assert res.status_code == 200, res.text
    assert res.json()["resolved"]["C:\\Music\\a.mp3"] == str(lib / "a.mp3")
    assert client.post("/api/dj/resolve-paths", json={"paths": "nope"}).status_code == 400
    res = client.get("/api/dj/track-markers", params={"path": str(lib / "a.mp3")})
    assert res.status_code == 200 and res.json()["cues"] == []
    assert client.get("/api/dj/track-markers", params={"path": str(tmp_path / "x.mp3")}).status_code in {403, 404}
