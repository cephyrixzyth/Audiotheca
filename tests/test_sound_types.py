"""Sound-type tags heard in the audio (kick, snare, hi-hat, bass, pad …)."""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np
import pytest

from api import security
from audiotheca import sound_types

RATE = 22050
rng = np.random.default_rng(7)


def _t(seconds: float):
    return np.arange(int(RATE * seconds)) / RATE


def _decay(x, tau):
    return x * np.exp(-_t(len(x) / RATE) / tau)


def _hp(x):
    return np.diff(np.concatenate([[0.0], x]))


SOUNDS = {
    "kick": _decay(np.sin(2 * np.pi * (50 * _t(0.5) + 3 * (1 - np.exp(-_t(0.5) / 0.05)))), 0.12),
    "snare": _decay(0.6 * rng.standard_normal(int(RATE * 0.25)) + 0.4 * np.sin(2 * np.pi * 190 * _t(0.25)), 0.06),
    "hi-hat": _decay(_hp(_hp(rng.standard_normal(int(RATE * 0.12)))), 0.03),
    "cymbal": _decay(_hp(_hp(rng.standard_normal(int(RATE * 2.5)))), 0.8),
    "bass": 0.5 * np.sign(np.sin(2 * np.pi * 55 * _t(1.0))) * np.minimum(1, _t(1.0) * 50) + 0.3 * np.sin(2 * np.pi * 55 * _t(1.0)),
    "pad": sum(np.sin(2 * np.pi * f * _t(4)) for f in (220, 277, 330)) * np.minimum(1, _t(4)) * 0.3,
    "pluck": _decay(sum(np.sin(2 * np.pi * 440 * k * _t(0.8)) / k for k in (1, 2, 3)), 0.15),
    "loop": np.concatenate([_decay(np.sin(2 * np.pi * 55 * _t(0.25)), 0.05)] * 8),
    "texture": 0.3 * rng.standard_normal(int(RATE * 4)),
}


@pytest.mark.parametrize("expected", list(SOUNDS))
def test_rules_hear_the_main_type(expected):
    signal = SOUNDS[expected].astype(np.float32)
    types = sound_types.classify_signal(signal, RATE)
    assert types and types[0][0] in {expected, "one-shot", "percussion"}, types
    assert expected in [label for label, _ in types], types


def _write(path: Path, signal) -> Path:
    data = (np.clip(signal / (np.abs(signal).max() or 1), -1, 1) * 30000).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data.tobytes())
    return path


def test_api_returns_types_and_per_file_errors(client, monkeypatch, tmp_path):
    monkeypatch.setattr(security, "library_roots", lambda: [tmp_path])
    kick = _write(tmp_path / "untitled 1.wav", SOUNDS["kick"])
    silent = _write(tmp_path / "silent.wav", np.zeros(RATE // 2))
    res = client.post("/api/samples/sound-types", json={"paths": [str(kick), str(silent)]})
    assert res.status_code == 200, res.text
    first, second = res.json()["results"]
    assert first["types"][0]["label"] == "kick" and first["source"] == "rules"
    assert len(first["types"]) <= sound_types.MAX_TAGS
    assert second["types"] == [] and "silent" in second["error"]
    assert client.post("/api/samples/sound-types", json={"paths": []}).status_code == 400
    assert client.post("/api/samples/sound-types", json={"paths": ["/etc/passwd"]}).status_code == 403


def test_an_extension_classifier_takes_over(monkeypatch, tmp_path):
    kick = _write(tmp_path / "k.wav", SOUNDS["kick"])
    monkeypatch.setattr(sound_types, "_extension_classifier", lambda: lambda path: [("Vocal Chop", 0.9), ("noise", 0.2)])
    out = sound_types.classify(str(kick))
    assert out == {"path": str(kick), "types": [{"label": "vocal chop", "score": 0.9}], "source": "extension"}
