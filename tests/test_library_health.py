"""Library health checks, loudness reports, volume tags and the checksum watch."""

from __future__ import annotations

import math
import os
import shutil
import struct
import wave

import numpy as np
import pytest

from api import security
from audiotheca import audio_decode, integrity_watch, library_health, replaygain
from audiotheca.health_metrics import HAS_SCIPY, HealthMeter

sf = pytest.importorskip("soundfile")
needs_scipy = pytest.mark.skipif(not HAS_SCIPY, reason="scipy is not installed")
RATE = 44100


def _noise(seconds: float = 8.0, *, channels: int = 2, level: float = 0.25, seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    data = rng.standard_normal((int(RATE * seconds), channels))
    return level * data / np.abs(data).max()


def _lowpass(data: np.ndarray, cutoff: float) -> np.ndarray:
    spec = np.fft.rfft(data, axis=0)
    freqs = np.fft.rfftfreq(data.shape[0], 1 / RATE)
    spec[freqs > cutoff] = 0
    return np.fft.irfft(spec, data.shape[0], axis=0)


@pytest.fixture
def lib(monkeypatch, tmp_path):
    root = security.canonical_path(tmp_path / "library")
    (root / "album").mkdir(parents=True)
    monkeypatch.setattr(security, "library_roots", lambda: [root])
    monkeypatch.setenv("AUDIOTHECA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("AUDIOTHECA_HEALTH_SYNC", "1")
    monkeypatch.setenv("AUDIOTHECA_INTEGRITY_SYNC", "1")
    library_health._jobs.clear()
    integrity_watch._jobs.clear()
    return root


def _codes(result: dict) -> set[str]:
    return {issue["code"] for issue in result["issues"]}


def test_clean_file_passes_and_matches_reference_loudness(lib):
    path = lib / "album" / "clean.flac"
    data = _noise()
    sf.write(path, data, RATE, subtype="PCM_24")
    result = library_health.check_file(path)
    assert result["status"] == "ok", result["issues"]
    m = result["metrics"]
    assert m["format"]["decoder"] == "soundfile" and m["effective_bits"] == 24
    assert m["duration_s"] == pytest.approx(8.0, abs=0.01)
    assert "pcm_md5" in m  # FLAC signature was checked
    if HAS_SCIPY:
        pyln = pytest.importorskip("pyloudnorm")
        expected = pyln.Meter(RATE).integrated_loudness(data)
        assert m["integrated_lufs"] == pytest.approx(expected, abs=0.2)
        assert m["true_peak_db"] >= m["sample_peak_db"]
        assert m["dr"] is not None and m["lra"] is not None


def test_damage_is_reported(lib):
    whole = lib / "whole.wav"
    sf.write(whole, _noise(4), RATE, subtype="PCM_16")
    cut = lib / "cut.wav"
    cut.write_bytes(whole.read_bytes()[: whole.stat().st_size // 3])
    assert "truncated" in _codes(library_health.check_file(cut))
    flac = lib / "cut.flac"
    sf.write(flac, _noise(6), RATE, subtype="PCM_16")
    short = lib / "short.flac"
    short.write_bytes(flac.read_bytes()[:60_000])
    result = library_health.check_file(short)
    assert result["status"] == "error" and _codes(result) & {"decode_error", "truncated"}
    junk = lib / "junk.mp3"
    junk.write_bytes(b"not audio at all" * 10)
    assert library_health.check_file(junk)["status"] == "error"


def test_flac_md5_mismatch(lib, monkeypatch):
    path = lib / "sig.flac"
    sf.write(path, _noise(2), RATE, subtype="PCM_16")
    monkeypatch.setattr(library_health, "_flac_md5", lambda p: ("0" * 32, 16))
    assert "md5_mismatch" in _codes(library_health.check_file(path))


def test_qc_flags(lib):
    clip = _noise(4) * 12
    clip = np.clip(clip, -1, 1)
    sf.write(lib / "clip.wav", clip, RATE, subtype="PCM_16")
    assert "clipping" in _codes(library_health.check_file(lib / "clip.wav"))

    mono = _noise(4, channels=1)
    sf.write(lib / "dual.wav", np.hstack([mono, mono]), RATE, subtype="PCM_16")
    assert "dual_mono" in _codes(library_health.check_file(lib / "dual.wav"))
    sf.write(lib / "inverted.wav", np.hstack([mono, -mono]), RATE, subtype="PCM_16")
    assert "polarity" in _codes(library_health.check_file(lib / "inverted.wav"))
    sf.write(lib / "onesided.wav", np.hstack([mono, np.zeros_like(mono)]), RATE, subtype="PCM_16")
    assert "silent_channel" in _codes(library_health.check_file(lib / "onesided.wav"))

    dc = _noise(4, level=0.1) + 0.05
    sf.write(lib / "dc.wav", dc, RATE, subtype="PCM_16")
    assert "dc_offset" in _codes(library_health.check_file(lib / "dc.wav"))

    gap = _noise(10)
    gap[: RATE * 3] = 0
    gap[RATE * 5: RATE * 8] = 0
    sf.write(lib / "gaps.wav", gap, RATE, subtype="PCM_16")
    codes = _codes(library_health.check_file(lib / "gaps.wav"))
    assert {"leading_silence", "silence_gap"} <= codes
    sf.write(lib / "silent.wav", np.zeros((RATE * 2, 2)), RATE, subtype="PCM_16")
    assert "silent" in _codes(library_health.check_file(lib / "silent.wav"))


def test_source_checks_find_fake_lossless_upsampling_and_padding(lib):
    sf.write(lib / "real.flac", _noise(6), RATE, subtype="PCM_16")
    assert not _codes(library_health.check_file(lib / "real.flac")) & {"fake_lossless", "upsampled"}
    sf.write(lib / "fake.flac", _lowpass(_noise(6), 16000), RATE, subtype="PCM_24")
    fake = library_health.check_file(lib / "fake.flac")
    issue = next(i for i in fake["issues"] if i["code"] == "fake_lossless")
    assert issue["confidence"] == "high" and "128" in issue["source"]

    up = _lowpass(_noise(4), 21000)
    up = np.repeat(up, 2, axis=0)  # 88.2 kHz holding 44.1 kHz audio
    up = _lowpass_rate(up, 88200, 22050)
    sf.write(lib / "up.flac", up, 88200, subtype="PCM_24")
    assert "upsampled" in _codes(library_health.check_file(lib / "up.flac"))

    sf.write(lib / "pad.wav", (np.round(_noise(3) * 32767) / 32768), RATE, subtype="PCM_24")
    assert "padded_bits" in _codes(library_health.check_file(lib / "pad.wav"))


def _lowpass_rate(data: np.ndarray, rate: int, cutoff: float) -> np.ndarray:
    spec = np.fft.rfft(data, axis=0)
    spec[np.fft.rfftfreq(data.shape[0], 1 / rate) > cutoff] = 0
    return np.fft.irfft(spec, data.shape[0], axis=0)


def test_wave_module_fallback(lib, monkeypatch):
    path = lib / "plain.wav"
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(i / 10))) for i in range(RATE * 2)))
    monkeypatch.setenv("AUDIOTHECA_DECODER", "wave")
    decoded = audio_decode.open_audio(path)
    assert decoded.decoder == "wave"
    result = library_health.check_file(path)
    assert result["metrics"]["format"]["decoder"] == "wave" and result["metrics"]["duration_s"] == pytest.approx(2.0)


def test_clip_runs_join_across_blocks():
    meter = HealthMeter(RATE, 1, integer=False, loudness=False, spectrum=False, clip_run=3)
    meter.feed(np.array([[0.1], [1.0], [1.0]]))
    meter.feed(np.array([[1.0], [1.0], [0.2], [1.0]]))
    assert meter.clipped_runs == 1


def test_job_api_results_folders_and_export(client, lib):
    for index in range(3):
        sf.write(lib / "album" / f"{index}.flac", _noise(3, seed=index) * (index + 1) / 3, RATE, subtype="PCM_16")
    sf.write(lib / "album" / "fake.flac", _lowpass(_noise(4), 16000), RATE, subtype="PCM_16")
    res = client.post("/api/library-health/jobs", json={"paths": [str(lib / "album")]})
    assert res.status_code == 200, res.text
    job = res.json()
    assert job["status"] == "done" and job["total"] == 4 and job["counts"]["warning"] == 1
    again = client.post("/api/library-health/jobs", json={"paths": [str(lib / "album")]}).json()
    assert again["skipped"] == 4  # unchanged files are not decoded again
    results = client.get("/api/library-health/results", params={"issue": "fake_lossless"}).json()
    assert results["total"] == 1 and results["counts"]["issues"]["fake_lossless"] == 1
    folders = client.get("/api/library-health/folders", params={"folder": str(lib)}).json()["folders"]
    assert folders[0]["files"] == 4 and folders[0]["fake_lossless"] == 1
    if HAS_SCIPY:
        assert folders[0]["album_lufs"] is not None and folders[0]["dr"] is not None
    csv_text = client.get("/api/library-health/export").text
    assert csv_text.startswith("path,status") and "fake.flac" in csv_text
    assert "Official DR value" in client.get("/api/library-health/export", params={"format": "dr"}).text
    outside = client.post("/api/library-health/jobs", json={"paths": ["/etc"]})
    assert outside.status_code in (400, 403)


@needs_scipy
@pytest.mark.parametrize("ext", [".flac", ".mp3", ".wav", ".ogg"])
def test_replaygain_plan_apply_undo(client, lib, ext):
    folder = lib / "album"
    for index in range(2):
        path = folder / f"{index}{ext}"
        kwargs = {"subtype": "PCM_16"} if ext in {".flac", ".wav"} else {}
        sf.write(path, _noise(4, seed=index) * (0.3 + index * 0.5), RATE, **kwargs)
    plan = client.post("/api/replaygain/plan", json={"paths": [str(folder)]}).json()
    assert plan["summary"] == {"needs_check": 2}
    client.post("/api/library-health/jobs", json={"paths": [str(folder)], "qc": False, "source": False})
    plan = client.post("/api/replaygain/plan", json={"paths": [str(folder)], "preset": "replaygain2"}).json()
    assert plan["summary"] == {"ready": 2}
    rows = plan["rows"]
    assert rows[0]["album_gain"] == rows[1]["album_gain"] and rows[0]["track_gain"] != rows[1]["track_gain"]
    assert rows[0]["track_gain"] == pytest.approx(-18 - rows[0]["lufs"], abs=0.01)
    denied = client.post("/api/replaygain/apply", json={"paths": [str(folder)]})
    assert denied.status_code == 400
    applied = client.post("/api/replaygain/apply", json={"paths": [str(folder)], "confirm_live": True}).json()
    assert applied["written"] == 2, applied
    tags = replaygain.read_tags(folder / f"0{ext}")
    assert tags["REPLAYGAIN_TRACK_GAIN"].endswith(" dB") and float(tags["REPLAYGAIN_TRACK_PEAK"]) > 0
    # Tag writes keep the health results, so a second preview needs no new check.
    again = client.post("/api/replaygain/plan", json={"paths": [str(folder)]}).json()
    assert again["summary"] == {"skip": 2}
    undo = client.post(f"/api/replaygain/batches/{applied['batch']}/undo", json={"confirm_live": True}).json()
    assert undo["restored"] == 2 and replaygain.read_tags(folder / f"0{ext}") == {}


@needs_scipy
def test_replaygain_r128_and_clip_prevention(lib):
    folder = lib / "album"
    loud = np.clip(_noise(4) * 12, -1, 1)
    sf.write(folder / "loud.wav", loud, RATE, subtype="PCM_16")
    library_health.start([folder], {**library_health.DEFAULT_OPTIONS})
    options = replaygain.clean_options({"preset": "streaming", "prevent_clipping": True, "mode": "track"})
    row = replaygain.plan([folder / "loud.wav"], options)["rows"][0]
    assert row["status"] == "ready"
    peak = float(row["after"]["REPLAYGAIN_TRACK_PEAK"])
    assert peak * 10 ** (row["track_gain"] / 20) <= 1.0001
    assert replaygain._r128(-5.0) == str(-1280)
    with pytest.raises(replaygain.ReplayGainError):
        replaygain.clean_options({"preset": "custom", "target_lufs": 3})


def test_integrity_finds_silent_change_edit_move_and_missing(client, lib):
    folder = lib / "album"
    files = {}
    for name in ("a.wav", "b.wav", "c.wav", "d.flac"):
        files[name] = folder / name
        files[name].write_bytes(os.urandom(50_000))
    first = client.post("/api/integrity/run", json={"paths": [str(folder)]})
    assert first.status_code == 200, first.text
    assert first.json()["results"][0]["new"] == 4
    rot = files["a.wav"]
    st = rot.stat()
    data = bytearray(rot.read_bytes())
    data[1234] ^= 0x01
    rot.write_bytes(bytes(data))
    os.utime(rot, ns=(st.st_atime_ns, st.st_mtime_ns))
    files["b.wav"].write_bytes(os.urandom(10))
    (folder / "moved").mkdir()
    shutil.move(files["c.wav"], folder / "moved" / "c.wav")
    files["d.flac"].unlink()
    second = client.post("/api/integrity/run", json={"paths": [str(folder)]}).json()["results"][0]
    assert {k: second[k] for k in ("corrupt", "edited", "moved", "missing")} == \
        {"corrupt": 1, "edited": 1, "moved": 1, "missing": 1}
    problems = {p["kind"]: p["path"] for p in client.get("/api/integrity/problems").json()["problems"]}
    assert problems["corrupt"] == str(rot) and problems["missing"] == str(files["d.flac"])
    summary = client.get("/api/integrity").json()
    assert summary["states"]["corrupt"] == 1 and summary["settings"]["last_run"]["corrupt"] == 1
    manifest = client.get("/api/integrity/manifest", params={"root": str(folder), "algo": "md5"}).text
    assert "moved/c.wav" in manifest and "d.flac" not in manifest
    (folder / "check.md5").write_text(manifest)
    check = client.post("/api/integrity/verify-file", json={"path": str(folder / "check.md5")}).json()
    assert check["counts"]["mismatch"] == 1 and check["counts"]["ok"] == 2
    accepted = client.post("/api/integrity/resolve", json={"paths": [str(rot)], "action": "accept"}).json()
    assert accepted["done"] == 1
    third = client.post("/api/integrity/run", json={"paths": [str(folder)]}).json()["results"][0]
    assert third["corrupt"] == 0


def test_integrity_budget_and_embedded_wav_md5(lib):
    folder = lib / "album"
    audio = b"\x01\x02" * 5000
    import hashlib

    fmt = struct.pack("<HHIIHH", 1, 1, RATE, RATE * 2, 2, 16)
    md5_chunk = b"MD5 " + struct.pack("<I", 16) + hashlib.md5(audio).digest()  # noqa: S324
    body = b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt + md5_chunk + b"data" + struct.pack("<I", len(audio)) + audio
    good = folder / "good.wav"
    good.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)
    bad = folder / "bad.wav"
    bad.write_bytes(good.read_bytes()[:-4] + b"\x00\x00\x00\x00")
    result = integrity_watch.run_check(folder)
    assert result["new"] == 2 and result["corrupt"] == 1
    for index in range(4):
        (folder / f"{index}.bin").write_bytes(b"x" * 1000)
    integrity_watch.run_check(folder)
    tight = integrity_watch.run_check(folder, settings={**integrity_watch.DEFAULTS, "max_gb_per_run": 0.000002})
    assert tight["verified"] < 6 and tight["pending"] > 0


def test_integrity_settings_validate(client, lib):
    res = client.put("/api/integrity/settings", json={"enabled": True, "cron": "0 3 * * 1", "max_gb_per_run": 50})
    assert res.status_code == 200 and res.json()["settings"]["enabled"] is True and res.json()["next_run"]
    assert client.put("/api/integrity/settings", json={"cron": "nope"}).status_code == 400
    assert client.put("/api/integrity/settings", json={"roots": ["/etc"]}).status_code in (400, 403)
