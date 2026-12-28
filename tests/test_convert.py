"""Batch convert: new copies beside the sources, never over existing files."""

from __future__ import annotations

import math
import shutil
import struct
import subprocess
import wave
from pathlib import Path

import pytest

from api import security
from audiotheca import convert

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg is not installed")


def _tone(path: Path, rate: int = 44100, seconds: float = 0.2) -> Path:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = b"".join(
            struct.pack("<hh", v, v)
            for v in (int(12000 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(int(rate * seconds)))
        )
        w.writeframes(frames)
    return path


@pytest.fixture
def library(monkeypatch, tmp_path):
    root = tmp_path / "library"
    (root / "a").mkdir(parents=True)
    (root / "b").mkdir()
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_CONVERT_SYNC", "1")
    convert._jobs.clear()
    return root


def test_options_are_checked():
    assert convert.clean_options({"format": "flac", "bit_depth": 16})["bit_depth"] == 16
    assert convert.clean_options({"format": "mp3"})["bitrate"] == 320
    for bad in ({"format": "exe"}, {"format": "wav", "bit_depth": 12}, {"sample_rate": 12345}, {"channels": "surround"}):
        with pytest.raises(convert.ConvertError):
            convert.clean_options(bad)


def test_plan_never_reuses_a_name(library):
    one = _tone(library / "a" / "kick.wav")
    two = _tone(library / "a" / "kick.aiff")
    (library / "a" / convert.FOLDER / "FLAC").mkdir(parents=True)
    (library / "a" / convert.FOLDER / "FLAC" / "kick.flac").write_bytes(b"taken")
    rows = convert.plan([one, two], convert.clean_options({"format": "flac"}))
    assert [Path(r["target"]).name for r in rows] == ["kick (2).flac", "kick (3).flac"]


def test_command_maps_the_options():
    cmd = convert.command("ffmpeg", Path("in.wav"), Path("out.wav"),
                          convert.clean_options({"format": "wav", "bit_depth": 24, "sample_rate": 48000, "channels": "mono"}))
    assert cmd[cmd.index("-c:a") + 1] == "pcm_s24le"
    assert cmd[cmd.index("-ar") + 1] == "48000" and cmd[cmd.index("-ac") + 1] == "1"
    assert "-n" in cmd  # never overwrite


def test_api_previews_by_default_and_refuses_folders(client, library):
    src = _tone(library / "a" / "pad.wav")
    res = client.post("/api/convert", json={"paths": [str(src)], "format": "mp3"})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["dry_run"] is True and Path(body["plan"][0]["target"]).as_posix().endswith("Converted/MP3/pad.mp3")
    assert not (library / "a" / "Converted").exists()
    assert client.post("/api/convert", json={"paths": [str(library / "b")]}).status_code == 400
    assert client.post("/api/convert", json={"paths": [str(src)], "format": "exe"}).status_code == 400


@needs_ffmpeg
def test_api_converts_into_new_files(client, library):
    src = _tone(library / "a" / "pad.wav")
    res = client.post("/api/convert", json={"paths": [str(src)], "format": "wav", "bit_depth": 16,
                                            "sample_rate": 22050, "channels": "mono", "dry_run": False})
    assert res.status_code == 200, res.text
    job = client.get(f"/api/convert/jobs/{res.json()['job']['id']}").json()
    assert job["status"] == "done" and job["done"] == 1 and job["results"][0]["ok"], job
    out = Path(job["results"][0]["target"])
    with wave.open(str(out)) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (22050, 1, 2)
    assert src.stat().st_size > 0  # the source is untouched


@pytest.mark.parametrize("outcome", ["ok", "error", "timeout", "empty"])
def test_conversion_never_adopts_or_removes_competing_output(library, monkeypatch, outcome):
    source = _tone(library / "a" / "source.wav")
    dst = library / "b" / "copy.wav"
    monkeypatch.setattr(convert, "_ffmpeg", lambda: "ffmpeg")

    def compete(cmd, **kwargs):
        dst.write_bytes(b"owned by another process")
        output = Path(cmd[-1])
        if output != dst:
            output.write_bytes(b"" if outcome == "empty" else b"encoded")
        if outcome == "timeout":
            raise subprocess.TimeoutExpired(cmd, 1)
        return subprocess.CompletedProcess(cmd, int(outcome == "error"), stderr="")

    monkeypatch.setattr(subprocess, "run", compete)
    with pytest.raises((convert.ConvertError, subprocess.TimeoutExpired)):
        convert.convert_one(source, dst, convert.clean_options({}))
    assert dst.read_bytes() == b"owned by another process"
    assert list(dst.parent.iterdir()) == [dst]
