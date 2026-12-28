"""Acoustic near-duplicate matching: offset alignment, clustering and guards."""

from __future__ import annotations

import json
import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest

import audiotheca.acoustic_near_dupe as near
from audiotheca import audio_fingerprint, convert
from audiotheca.acoustic_near_dupe import DEFAULT_THRESHOLD, find_near_duplicates, raw_similarity


def _items(seed: int, count: int = 240) -> np.ndarray:
    return np.random.default_rng(seed).integers(0, 2**32, size=count, dtype=np.uint64).astype(np.uint32)


def _flip_bits(items: np.ndarray, share: float, seed: int = 99) -> np.ndarray:
    rng = np.random.default_rng(seed)
    out = items.copy()
    for i in range(len(out)):
        for bit in np.flatnonzero(rng.random(32) < share):
            out[i] ^= np.uint32(1 << int(bit))
    return out


def test_identical_items_score_one():
    a = _items(1)
    assert raw_similarity(a, a) == 1.0


def test_unrelated_items_score_near_half():
    assert raw_similarity(_items(1), _items(2)) < 0.6


def test_shifted_copy_lines_up():
    a = _items(3)
    trimmed = a[10:]  # about 1.2 s of leading audio removed
    padded = np.concatenate([_items(4, 12), a])
    assert raw_similarity(a, trimmed) == 1.0
    assert raw_similarity(a, padded) == 1.0


def test_noisy_copy_stays_above_threshold():
    a = _items(5)
    assert raw_similarity(a, _flip_bits(a, 0.15)) > DEFAULT_THRESHOLD


def test_excerpt_of_longer_track_is_not_compared():
    long = _items(6, 800)
    assert raw_similarity(long, long[:200]) == 0.0


def _fake_rows(monkeypatch, table: dict[str, tuple[np.ndarray, float]]):
    def fake_raw(path: Path, **_kwargs):
        items, duration = table[path.name]
        return {"ok": True, "items": items.tolist(), "duration": duration, "backend": "test"}

    monkeypatch.setattr(near, "raw_fingerprint", fake_raw)


def test_copies_cluster_into_one_group(tmp_path, monkeypatch):
    base = _items(7)
    table = {
        "a.wav": (base, 30.0),
        "b.mp3": (base[5:], 29.4),
        "c.flac": (_flip_bits(base, 0.1), 30.0),
        "other.wav": (_items(8), 30.0),
    }
    for name in table:
        (tmp_path / name).write_bytes(b"x")
    _fake_rows(monkeypatch, table)
    result = find_near_duplicates([tmp_path / name for name in table])
    assert result["group_count"] == 1
    group = result["groups"][0]
    assert sorted(Path(p).name for p in group["paths"]) == ["a.wav", "b.mp3", "c.flac"]
    assert group["kind"] == "near"
    assert group["cross_format"] is True
    assert DEFAULT_THRESHOLD <= group["similarity"] < 1.0


def test_durations_far_apart_are_not_grouped(tmp_path, monkeypatch):
    base = _items(9)
    table = {"full.wav": (base, 30.0), "short.wav": (base[:96], 12.0)}
    for name in table:
        (tmp_path / name).write_bytes(b"x")
    _fake_rows(monkeypatch, table)
    assert find_near_duplicates([tmp_path / name for name in table])["group_count"] == 0


@pytest.mark.parametrize("raw", [True, False])
def test_fpcalc_short_file_eof_requires_valid_output(monkeypatch, raw):
    eof = "ERROR: Error decoding audio frame (End of file)"
    data = {"duration": 20, "fingerprint": [42, -1] if raw else "AQAABQ"}
    command = subprocess.CompletedProcess([], 3, json.dumps(data), eof)
    monkeypatch.setattr(audio_fingerprint, "find_fpcalc", lambda: Path("fpcalc"))
    monkeypatch.setattr(audio_fingerprint.subprocess, "run", lambda *a, **kw: command)

    def fingerprint():
        path = Path("short.wav")
        if raw:
            return audio_fingerprint.raw_fingerprint(path)
        return audio_fingerprint.fingerprint_file(path, prefer_native=False)

    result = fingerprint()
    assert result["ok"]
    assert (result["items"] if raw else result["fingerprint"]) == ([42, 0xFFFFFFFF] if raw else "AQAABQ")
    command.stderr = f"Invalid packet\n{eof}"
    assert not fingerprint()["ok"]
    command.stderr = eof
    command.returncode = 1
    assert not fingerprint()["ok"]
    command.returncode = 3
    for output in ("{", "[]", "{}", json.dumps({**data, "duration": 300}),
                   json.dumps({**data, "fingerprint": [] if raw else ""})):
        command.stdout = output
        assert not fingerprint()["ok"]


@pytest.mark.skipif(not (audio_fingerprint.find_fpcalc() and convert._ffmpeg()), reason="needs fpcalc and ffmpeg")
def test_real_encodes_group_and_unrelated_audio_does_not(tmp_path):
    rate = 22_050
    t = np.arange(rate * 20) / rate

    def tune(notes: list[float]) -> np.ndarray:
        step = len(t) // len(notes)
        y = np.zeros_like(t)
        for i, f in enumerate(notes):
            seg = slice(i * step, (i + 1) * step)
            y[seg] = np.sin(2 * np.pi * f * t[seg]) + 0.4 * np.sin(4 * np.pi * f * t[seg])
        return y / np.abs(y).max() * 0.7

    def write(path: Path, y: np.ndarray) -> None:
        with wave.open(str(path), "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(rate)
            handle.writeframes((y * 32767).astype("<i2").tobytes())

    first = tmp_path / "tune.wav"
    write(first, tune([262, 330, 392, 523, 392, 330, 294, 349, 440, 349] * 2))
    write(tmp_path / "other.wav", tune([220, 247, 277, 196, 185, 208, 233, 175, 165, 156] * 2))
    ffmpeg = convert._ffmpeg()
    subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(first), "-b:a", "96k", str(tmp_path / "tune.mp3")], check=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-i", str(first), "-ss", "0.6", str(tmp_path / "tune-trim.flac")], check=True)
    assert audio_fingerprint.fingerprint_file(first, prefer_native=False)["ok"]
    result = find_near_duplicates(sorted(tmp_path.iterdir()))
    assert result["fingerprinted"] == 4
    assert result["group_count"] == 1
    assert result["groups"][0]["backend"] == "fpcalc-raw"
    assert sorted(Path(p).name for p in result["groups"][0]["paths"]) == ["tune-trim.flac", "tune.mp3", "tune.wav"]
