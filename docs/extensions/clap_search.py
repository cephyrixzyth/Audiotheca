"""Search samples by describing them ("dusty vinyl kick with a long tail"), using a CLAP model.

Copy this file into ``<AUDIOTHECA_HOME>/extensions/``, start Audiotheca with
``AUDIOTHECA_EXTENSIONS=1``, and install the model's packages into
Audiotheca's Python environment::

    pip install transformers torch

The first run downloads the model (about 600 MB) from Hugging Face into its
cache; after that it works offline. Re-run the sample index so every sample
gets an embedding, then use Library > Search by sound. Set
``AUDIOTHECA_CLAP_MODEL`` to use another CLAP checkpoint.

It also adds ``classify_genre`` and ``detect_instruments``, scored by how close
a file sits to a short text prompt for each label, which the music analysis
uses in place of its built-in guesses.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

NAME = "CLAP text search"
MODEL = os.environ.get("AUDIOTHECA_CLAP_MODEL", "laion/clap-htsat-unfused")
RATE = 48000
SECONDS = 10.0
GENRES = ("ambient", "classical", "country", "drum and bass", "dubstep", "electronic", "folk", "funk", "hip hop",
          "house", "jazz", "latin", "metal", "pop", "punk", "r&b", "reggae", "rock", "soul", "techno", "trap",
          "world music")
INSTRUMENTS = ("drums", "bass", "vocals", "piano", "guitar", "strings", "synthesizer", "brass", "woodwinds",
               "percussion")

_lock = threading.Lock()
_state: dict[str, Any] = {}


def _model() -> tuple[Any, Any]:
    with _lock:
        if "model" not in _state:
            from transformers import ClapModel, ClapProcessor  # type: ignore[import-not-found]

            _state["processor"] = ClapProcessor.from_pretrained(MODEL)
            _state["model"] = ClapModel.from_pretrained(MODEL).eval()
        return _state["model"], _state["processor"]


def _audio(path: str) -> Any:
    import numpy as np

    from audiotheca.audio_decode import open_audio

    decoded = open_audio(Path(path))
    want = int(decoded.sample_rate * SECONDS)
    parts, got = [], 0
    for block in decoded.blocks:
        mono = block.mean(axis=1) if block.ndim > 1 else block
        parts.append(mono.astype(np.float32))
        got += len(mono)
        if got >= want:
            break
    signal = np.concatenate(parts)[:want] if parts else np.zeros(RATE, np.float32)
    if decoded.integer:
        signal = signal / float(2 ** 31)
    if decoded.sample_rate != RATE:
        from scipy.signal import resample_poly  # type: ignore[import-untyped]

        signal = resample_poly(signal, RATE, decoded.sample_rate).astype(np.float32)
    return signal


def embed_audio(path: str) -> list[float]:
    import torch  # type: ignore[import-not-found]

    model, processor = _model()
    inputs = processor(audios=[_audio(path)], sampling_rate=RATE, return_tensors="pt")
    with torch.no_grad():
        vector = model.get_audio_features(**inputs)[0]
    return [float(v) for v in vector]


def embed_text(text: str) -> list[float]:
    import torch  # type: ignore[import-not-found]

    model, processor = _model()
    inputs = processor(text=[text], return_tensors="pt", padding=True)
    with torch.no_grad():
        vector = model.get_text_features(**inputs)[0]
    return [float(v) for v in vector]


def _scores(path: str, labels: tuple[str, ...], template: str) -> list[tuple[str, float]]:
    import numpy as np

    audio = np.asarray(embed_audio(path))
    audio /= np.linalg.norm(audio) + 1e-9
    key = f"labels:{template}"
    if key not in _state:
        texts = np.array([embed_text(template.format(label)) for label in labels])
        _state[key] = texts / (np.linalg.norm(texts, axis=1, keepdims=True) + 1e-9)
    sims = _state[key] @ audio
    probs = np.exp((sims - sims.max()) * 30)
    probs /= probs.sum()
    return sorted(zip(labels, (float(p) for p in probs)), key=lambda kv: -kv[1])


def classify_genre(path: str) -> list[tuple[str, float]]:
    return _scores(path, GENRES, "a {} song")[:5]


def detect_instruments(path: str) -> dict[str, float]:
    import numpy as np

    audio = np.asarray(embed_audio(path))
    audio /= np.linalg.norm(audio) + 1e-9
    out = {}
    for label in INSTRUMENTS:
        key = f"present:{label}"
        if key not in _state:
            pair = np.array([embed_text(f"music with {label}"), embed_text(f"music without {label}")])
            _state[key] = pair / (np.linalg.norm(pair, axis=1, keepdims=True) + 1e-9)
        yes, no = _state[key] @ audio
        out[label] = float(1 / (1 + np.exp(-(yes - no) * 40)))
    return out
