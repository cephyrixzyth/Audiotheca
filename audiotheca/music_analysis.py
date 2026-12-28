"""Musical analysis of one file: tempo, beats, key, chords, sections, loop or one-shot, what plays, and mood.

Everything here runs on NumPy from decoded PCM, so it works without optional
packages. It is tuned for two kinds of material:

* **samples and loops**: tempo is snapped to a whole number of bars when the
  file length allows it, and the file is called a loop or a one-shot;
* **songs**: the first ``max_seconds`` are analysed for key, chords per beat,
  sections (where the music changes and which parts repeat), and a short
  description (energy, brightness, mood words).

What plays (drums, bass, vocals, other) is a spectral estimate. When stems for
the file already exist, their levels are used instead, which is much more
reliable. An extension can add ``detect_instruments(path)`` or
``classify_genre(path)`` to replace or extend the built-in guesses.
"""

from __future__ import annotations

import json as _json
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import numpy as np

from audiotheca.audio_decode import open_audio

NOTES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
# Krumhansl-Kessler key profiles.
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
CAMELOT_MAJOR = {0: "8B", 7: "9B", 2: "10B", 9: "11B", 4: "12B", 11: "1B", 6: "2B", 1: "3B", 8: "4B", 3: "5B",
                 10: "6B", 5: "7B"}
CAMELOT_MINOR = {9: "8A", 4: "9A", 11: "10A", 6: "11A", 1: "12A", 8: "1A", 3: "2A", 10: "3A", 5: "4A", 0: "5A",
                 7: "6A", 2: "7A"}
CHORD_SHAPES = {"": (0, 4, 7), "m": (0, 3, 7), "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10),
                "dim": (0, 3, 6), "sus4": (0, 5, 7)}
FRAME = 4096
HOP = 1024


def _mono(path: Path, max_seconds: float) -> tuple[np.ndarray, int, float]:
    decoded = open_audio(path)
    limit = int(decoded.sample_rate * max_seconds)
    parts, got = [], 0
    for block in decoded.blocks:
        mono = block.mean(axis=1) if block.ndim > 1 else block
        parts.append(mono.astype(np.float32))
        got += len(mono)
        if got >= limit:
            break
    signal = np.concatenate(parts)[:limit] if parts else np.zeros(0, np.float32)
    if decoded.integer:
        signal = signal / float(2 ** 31)
    full = decoded.declared_seconds or len(signal) / decoded.sample_rate
    return signal, decoded.sample_rate, float(full)


def _stft(signal: np.ndarray, rate: int) -> tuple[np.ndarray, np.ndarray]:
    if len(signal) < FRAME:
        signal = np.pad(signal, (0, FRAME - len(signal)))
    count = 1 + (len(signal) - FRAME) // HOP
    window = np.hanning(FRAME).astype(np.float32)
    frames = np.lib.stride_tricks.as_strided(signal, shape=(count, FRAME),
                                             strides=(signal.strides[0] * HOP, signal.strides[0]))
    mags = np.abs(np.fft.rfft(frames * window, axis=1)).astype(np.float32)
    return mags, np.fft.rfftfreq(FRAME, 1 / rate)


def _chroma(mags: np.ndarray, freqs: np.ndarray) -> np.ndarray:
    use = (freqs >= 55) & (freqs <= 5000)
    pitch = np.round(12 * np.log2(freqs[use] / 440.0) + 69).astype(int) % 12
    matrix = np.zeros((use.sum(), 12), np.float32)
    matrix[np.arange(use.sum()), pitch] = 1
    chroma = (np.log1p(10 * mags[:, use])) @ matrix
    return chroma / (np.linalg.norm(chroma, axis=1, keepdims=True) + 1e-9)


def _onset_envelope(mags: np.ndarray) -> np.ndarray:
    logm = np.log1p(100 * mags)
    flux = np.maximum(0, np.diff(logm, axis=0)).sum(axis=1)
    flux = np.concatenate([[0], flux])
    width = max(1, min(16, len(flux)))
    flux -= np.convolve(flux, np.ones(width) / width, mode="same")
    return np.maximum(flux, 0)


def tempo(onset: np.ndarray, rate: int, duration: float, *, loop_hint: bool = False) -> dict[str, Any]:
    fps = rate / HOP
    if len(onset) < int(fps * 2) or not onset.any():
        return {"bpm": None, "confidence": 0.0}
    centred = onset - onset.mean()
    ac = np.correlate(centred, centred, mode="full")[len(centred) - 1:]
    ac /= ac[0] + 1e-9
    lags = np.arange(len(ac))
    bpm_axis = 60 * fps / np.maximum(lags, 1)
    valid = (bpm_axis >= 60) & (bpm_axis <= 200)
    prior = np.exp(-0.5 * (np.log2(bpm_axis / 120) / 0.9) ** 2)
    score = np.where(valid, ac * prior, -np.inf)
    # Reward lags whose double also lines up, which steadies half/double choices.
    doubled = np.where(lags * 2 < len(ac), ac[np.minimum(lags * 2, len(ac) - 1)], 0)
    score = score + np.where(valid, 0.5 * doubled * prior, 0)
    lag = int(np.argmax(score))
    # A slow pick whose half-length also lines up well is usually the real beat counted in halves.
    while 60 * fps / lag < 90 and lag >= 4:
        half = lag // 2
        near = ac[max(1, half - 1):half + 2]
        if near.size and near.max() >= 0.5 * ac[lag]:
            lag = max(1, half - 1) + int(np.argmax(near))
        else:
            break
    if 1 <= lag < len(ac) - 1:
        a, b, c = ac[lag - 1], ac[lag], ac[lag + 1]
        shift = 0.5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) != 0 else 0.0
    else:
        shift = 0.0
    bpm = 60 * fps / (lag + shift)
    confidence = float(max(0.0, min(1.0, ac[lag] * 2)))
    snapped = None
    if loop_hint and duration > 0:
        best = None
        for beats in (4, 8, 12, 16, 24, 32, 48, 64, 96, 128):
            candidate = 60 * beats / duration
            if 60 <= candidate <= 200:
                gap = abs(np.log2(candidate / bpm))
                if best is None or gap < best[0]:
                    best = (gap, candidate, beats)
        if best and best[0] < 0.04:
            snapped = {"bpm": round(best[1], 2), "beats": best[2], "bars": best[2] / 4}
    out = {"bpm": round(float(snapped["bpm"] if snapped else bpm), 1), "confidence": round(confidence, 2),
           "estimated": round(float(bpm), 1)}
    if snapped:
        out.update({"bars": snapped["bars"], "source": "loop length"})
    return out


def beats(onset: np.ndarray, rate: int, bpm: float | None) -> np.ndarray:
    """Beat frames from a fixed-tempo grid aligned to the strongest onsets."""
    fps = rate / HOP
    if not bpm or len(onset) == 0:
        return np.zeros(0, int)
    period = 60 * fps / bpm
    phases = np.arange(0, period, max(period / 32, 0.5))
    best_phase, best_score = 0.0, -1.0
    for phase in phases:
        idx = np.round(np.arange(phase, len(onset), period)).astype(int)
        idx = idx[idx < len(onset)]
        score = float(onset[idx].sum())
        if score > best_score:
            best_phase, best_score = phase, score
    grid = np.round(np.arange(best_phase, len(onset), period)).astype(int)
    return grid[grid < len(onset)]


def key(chroma: np.ndarray, weights: np.ndarray | None = None) -> dict[str, Any]:
    if chroma.size == 0:
        return {"key": None}
    profile = np.average(chroma, axis=0, weights=weights) if weights is not None and weights.sum() > 0 \
        else chroma.mean(axis=0)
    if float(profile.std() / (profile.mean() + 1e-9)) < 0.3:
        return {"key": None, "note": "No clear pitch (drums or noise)"}
    scores = []
    for root in range(12):
        for mode, template in (("major", MAJOR), ("minor", MINOR)):
            scores.append((float(np.corrcoef(profile, np.roll(template, root))[0, 1]), root, mode))
    scores.sort(reverse=True)
    best, second = scores[0], scores[1]
    root, mode = best[1], best[2]
    name = NOTES[root] + ("m" if mode == "minor" else "")
    camelot = (CAMELOT_MINOR if mode == "minor" else CAMELOT_MAJOR)[root]
    relative = scores[1][1:] if abs(best[0] - second[0]) < 0.02 else None
    return {"key": name, "root": NOTES[root], "mode": mode, "camelot": camelot,
            "confidence": round(max(0.0, min(1.0, (best[0] - second[0]) * 10 + best[0] / 2)), 2),
            "alternative": (NOTES[relative[0]] + ("m" if relative[1] == "minor" else "")) if relative else None}


def _chord_templates() -> tuple[np.ndarray, list[str]]:
    rows, names = [], []
    for root in range(12):
        for suffix, shape in CHORD_SHAPES.items():
            vec = np.zeros(12)
            for i, step in enumerate(shape):
                vec[(root + step) % 12] = 1.0 if i < 3 else 0.7
            rows.append(vec / np.linalg.norm(vec))
            names.append(NOTES[root] + suffix)
    return np.array(rows), names


def chords(chroma: np.ndarray, beat_frames: np.ndarray, energy: np.ndarray, rate: int) -> list[dict[str, Any]]:
    if chroma.size == 0:
        return []
    fps = rate / HOP
    edges = beat_frames if len(beat_frames) > 4 else np.arange(0, len(chroma), int(fps / 2) or 1)
    edges = np.concatenate([[0], edges, [len(chroma)]])
    edges = np.unique(edges)
    templates, names = _chord_templates()
    # Plain triads win unless a richer chord fits clearly better.
    richness = np.array([0.9 if n.endswith(("7", "dim", "sus4")) else 1.0
                         for n in names])
    quiet = np.percentile(energy, 20) if len(energy) else 0
    labels: list[str] = []
    spans: list[tuple[int, int]] = []
    for a, b in zip(edges[:-1], edges[1:]):
        if b <= a:
            continue
        seg = chroma[a:b].mean(axis=0)
        if energy[a:b].mean() <= quiet * 0.5 or not seg.any():
            labels.append("N")
        else:
            scores = templates @ (seg / (np.linalg.norm(seg) + 1e-9)) * richness
            pick = int(np.argmax(scores))
            labels.append(names[pick])
        spans.append((a, b))
    # Smooth: a chord lasting one beat between two equal neighbours takes theirs.
    for i in range(1, len(labels) - 1):
        if labels[i - 1] == labels[i + 1] != labels[i]:
            labels[i] = labels[i - 1]
    out: list[dict[str, Any]] = []
    for (a, b), label in zip(spans, labels):
        if out and out[-1]["chord"] == label:
            out[-1]["end"] = round(b / fps, 2)
        else:
            out.append({"start": round(a / fps, 2), "end": round(b / fps, 2), "chord": label})
    return out


def sections(features: np.ndarray, rate: int, *, min_seconds: float = 8.0) -> list[dict[str, Any]]:
    fps = rate / HOP
    if len(features) < fps * min_seconds * 2:
        return [{"start": 0.0, "end": round(len(features) / fps, 2), "label": "A"}] if len(features) else []
    step = max(1, int(fps / 2))
    pooled = np.array([features[i:i + step].mean(axis=0) for i in range(0, len(features), step)])
    pooled = (pooled - pooled.mean(axis=0)) / (pooled.std(axis=0) + 1e-6)
    norm = pooled / (np.linalg.norm(pooled, axis=1, keepdims=True) + 1e-9)
    sim = norm @ norm.T
    half = max(4, int(min_seconds * fps / step / 2))
    kernel = np.outer(np.r_[-np.ones(half), np.ones(half)], np.r_[-np.ones(half), np.ones(half)])
    kernel *= np.outer(np.hanning(2 * half), np.hanning(2 * half))
    padded = np.pad(sim, half, mode="edge")
    novelty = np.array([(padded[i:i + 2 * half, i:i + 2 * half] * kernel).sum() for i in range(len(sim))])
    novelty = np.maximum(novelty, 0)
    threshold = novelty.mean() + 0.5 * novelty.std()
    min_gap = int(min_seconds * fps / step)
    bounds = [0]
    for i in np.argsort(novelty)[::-1]:
        if novelty[i] < threshold:
            break
        if all(abs(i - b) >= min_gap for b in bounds) and len(pooled) - i >= min_gap:
            bounds.append(int(i))
    bounds = sorted(bounds) + [len(pooled)]
    means = [norm[a:b].mean(axis=0) for a, b in zip(bounds[:-1], bounds[1:])]
    labels: list[str] = []
    seen: list[np.ndarray] = []
    for mean in means:
        unit = mean / (np.linalg.norm(mean) + 1e-9)
        match = next((i for i, prev in enumerate(seen) if float(prev @ unit) > 0.8), None)
        if match is None:
            seen.append(unit)
            match = len(seen) - 1
        labels.append(chr(ord("A") + min(match, 25)))
    out: list[dict[str, Any]] = []
    for (a, b), label in zip(zip(bounds[:-1], bounds[1:]), labels):
        if out and out[-1]["label"] == label:
            out[-1]["end"] = round(b * step / fps, 2)
        else:
            out.append({"start": round(a * step / fps, 2), "end": round(b * step / fps, 2), "label": label})
    return out


def _band_share(mags: np.ndarray, freqs: np.ndarray, low: float, high: float) -> np.ndarray:
    band = (freqs >= low) & (freqs < high)
    total = (mags ** 2).sum(axis=1) + 1e-12
    return (mags[:, band] ** 2).sum(axis=1) / total


def presence(mags: np.ndarray, freqs: np.ndarray, onset: np.ndarray, rate: int) -> dict[str, float]:
    """0..1 guesses for drums, bass, vocals and pads/keys from the spectrum."""
    if mags.size == 0:
        return {}
    power = (mags ** 2).sum(axis=1)
    loud = power > np.percentile(power, 30)
    if not loud.any():
        return {}
    low = _band_share(mags, freqs, 30, 150)[loud]
    mid = _band_share(mags, freqs, 300, 3400)[loud]
    high = _band_share(mags, freqs, 5000, 16000)[loud]
    flat = np.exp(np.log(mags[loud][:, 10:] + 1e-9).mean(axis=1)) / (mags[loud][:, 10:].mean(axis=1) + 1e-9)
    fps = rate / HOP
    peaks = onset > (onset.mean() + 2 * onset.std())
    hits = peaks.sum() / (len(onset) / fps + 1e-9)
    # Vocals: strong, fluctuating energy in the speech band with harmonic (non-flat) spectra.
    mid_var = float(np.std(np.diff(mid))) if len(mid) > 2 else 0.0
    def clip(v: float) -> float:
        return round(float(max(0.0, min(1.0, v))), 2)
    return {
        "drums": clip(0.6 * min(hits / 4, 1.0) + 0.4 * min(float(high.mean()) * 12, 1.0)),
        "bass": clip((float(low.mean()) - 0.08) * 4),
        "vocals": clip((float(mid.mean()) - 0.35) * 2.5) * clip(mid_var * 25) * clip((0.35 - float(flat.mean())) * 4),
        "sustained": clip((0.3 - float(np.std(power[loud]) / (power[loud].mean() + 1e-9))) * 2 + 0.5),
    }


def _stem_presence(path: Path) -> dict[str, float] | None:
    try:
        from api import security
        from audiotheca import stems

        found = stems.existing(path, security.library_roots())
    except Exception:  # noqa: BLE001
        return None
    if not found:
        return None
    levels: dict[str, float] = {}
    for stem in found:
        try:
            signal, _, _ = _mono(stem, 120)
        except Exception:  # noqa: BLE001
            continue
        rms = float(np.sqrt(np.mean(signal ** 2))) if len(signal) else 0.0
        levels[stem.stem.split("_")[-1] if stem.stem.startswith("no_") else stem.stem] = rms
    peak = max(levels.values() or [0]) or 1.0
    return {name: round(min(1.0, (20 * np.log10(v / peak + 1e-9) + 30) / 30), 2) for name, v in levels.items()}


def describe(mags: np.ndarray, freqs: np.ndarray, onset: np.ndarray, rate: int, key_info: dict[str, Any],
             bpm: float | None) -> dict[str, Any]:
    if mags.size == 0:
        return {}
    power = (mags ** 2).sum(axis=1)
    centroid = float(((mags * freqs).sum(axis=1) / (mags.sum(axis=1) + 1e-9)).mean())
    rms_db = 10 * np.log10(power.mean() / (FRAME ** 2) + 1e-12)
    fps = rate / HOP
    density = float((onset > onset.mean() + 1.5 * onset.std()).sum() / (len(onset) / fps + 1e-9))
    pulse = 0.0
    if bpm:
        period = int(round(60 * fps / bpm))
        if 0 < period < len(onset) // 2:
            c = onset - onset.mean()
            pulse = float((c[:-period] * c[period:]).mean() / (c.var() + 1e-9))
    energy = max(0.0, min(1.0, (rms_db + 45) / 35 * 0.6 + min(density / 6, 1) * 0.4))
    brightness = max(0.0, min(1.0, (centroid - 800) / 3200))
    dance = max(0.0, min(1.0, pulse * 1.5)) * (1.0 if bpm and 90 <= bpm <= 140 else 0.7)
    minor = key_info.get("mode") == "minor"
    words = []
    words.append("energetic" if energy > 0.65 else "calm" if energy < 0.35 else "moderate")
    if brightness > 0.6:
        words.append("bright")
    elif brightness < 0.25:
        words.append("dark")
    if dance > 0.55:
        words.append("danceable")
    if key_info.get("mode"):
        words.append(("melancholy" if energy < 0.5 else "tense") if minor else ("uplifting" if energy > 0.5 else "warm"))
    energy, brightness, dance = float(energy), float(brightness), float(dance)
    return {"energy": round(energy, 2), "brightness": round(brightness, 2), "danceability": round(dance, 2),
            "onsets_per_s": round(density, 2), "mood": words}


def loop_or_one_shot(signal: np.ndarray, rate: int, duration: float, tempo_info: dict[str, Any],
                     onset: np.ndarray) -> dict[str, Any]:
    if len(signal) == 0:
        return {"kind": None}
    block = max(1, int(rate * 0.05))
    env = np.sqrt(np.convolve(signal ** 2, np.ones(block) / block, mode="valid")[::block] + 1e-12)
    peak_at = int(np.argmax(env)) / max(len(env), 1)
    tail = float(env[-max(1, len(env) // 10):].mean() / (env.max() + 1e-12))
    start = float(env[:max(1, len(env) // 10)].mean() / (env.max() + 1e-12))
    hits = int((onset > onset.mean() + 2 * onset.std()).sum()) if len(onset) else 0
    bars = tempo_info.get("bars")
    reasons = []
    if duration > 40:
        return {"kind": "track", "confidence": 0.8, "why": "longer than a loop or a sample", "tail_level": round(tail, 3)}
    if duration <= 2.0 and peak_at < 0.3 and tail < 0.2:
        kind, conf = "one-shot", 0.9
        reasons.append("short, with one attack that fades out")
    elif bars and tail > 0.15 and hits >= 3:
        kind, conf = "loop", 0.9
        reasons.append(f"lasts {bars:g} bars at {tempo_info['bpm']} BPM and does not fade out")
    elif duration <= 6 and tail < 0.1 and hits <= 2:
        kind, conf = "one-shot", 0.7
        reasons.append("one or two attacks that fade out")
    elif duration < 60 and tail > 0.15 and start > 0.1 and hits >= 3:
        kind, conf = "loop", 0.55
        reasons.append("keeps going to the end, but its length is not a whole number of bars")
    else:
        kind, conf = ("one-shot" if tail < 0.1 else "phrase"), 0.4
        reasons.append("does not clearly loop")
    return {"kind": kind, "confidence": conf, "why": reasons[0], "tail_level": round(tail, 3)}


def _extension(name: str):  # noqa: ANN202
    try:
        from audiotheca import extensions
    except ImportError:
        return None
    if not extensions.enabled():
        return None
    for module in extensions.load()[0]:
        hook = getattr(module, name, None)
        if callable(hook):
            return hook
    return None


def _plain(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    if isinstance(value, np.generic):
        return value.item()
    return value


def analyse(path: str | Path, *, max_seconds: float = 240.0, chords_and_sections: bool = True) -> dict[str, Any]:
    target = Path(path)
    signal, rate, duration = _mono(target, max_seconds)
    if len(signal) < rate * 0.05:
        return {"path": str(target), "duration_s": round(duration, 2), "error": "Too short to analyse"}
    mags, freqs = _stft(signal, rate)
    onset = _onset_envelope(mags)
    short = duration <= 40
    tempo_info = tempo(onset, rate, duration, loop_hint=short)
    chroma = _chroma(mags, freqs)
    energy = (mags ** 2).sum(axis=1)
    key_info = key(chroma, weights=np.sqrt(energy))
    result: dict[str, Any] = {"path": str(target), "duration_s": round(duration, 2),
                              "analysed_s": round(len(signal) / rate, 2), "tempo": tempo_info, "key": key_info,
                              "kind": loop_or_one_shot(signal, rate, duration, tempo_info, onset)}
    if result["kind"]["kind"] == "one-shot":
        result["tempo"] = {"bpm": None, "confidence": 0.0, "note": "One-shots have no tempo"}
        if key_info.get("key") and key_info.get("confidence", 0) < 0.8:
            result["key"] = {"key": None, "note": "No clear pitch"}
    beat_frames = beats(onset, rate, tempo_info.get("bpm"))
    result["beats"] = [round(b * HOP / rate, 3) for b in beat_frames[:2000]]
    if chords_and_sections and duration > 4:
        result["chords"] = chords(chroma, beat_frames, energy, rate)
        bands = np.stack([_band_share(mags, freqs, lo, hi) for lo, hi in
                          ((30, 150), (150, 500), (500, 2000), (2000, 6000), (6000, 20000))], axis=1)
        loud = np.log10(energy + 1e-12)[:, None]
        result["sections"] = sections(np.hstack([chroma, bands * 3, loud / (np.abs(loud).max() + 1e-9)]), rate)
    stem_levels = _stem_presence(target)
    hook = _extension("detect_instruments")
    if hook is not None:
        result["presence"] = {str(k): round(float(v), 2) for k, v in dict(hook(str(target)) or {}).items()}
        result["presence_source"] = "extension"
    elif stem_levels:
        result["presence"], result["presence_source"] = stem_levels, "stems"
    else:
        result["presence"], result["presence_source"] = presence(mags, freqs, onset, rate), "spectrum"
    result["description"] = describe(mags, freqs, onset, rate, key_info, result["tempo"].get("bpm"))
    genre_hook = _extension("classify_genre")
    if genre_hook is not None:
        result["genre"] = [{"label": str(label), "score": round(float(score), 2)}
                           for label, score in list(genre_hook(str(target)) or [])[:5]]
    return _plain(result)


# --------------------------------------------------------------------------- stored results and batches

_db_lock = threading.Lock()
_jobs: dict[str, dict[str, Any]] = {}
VERSION = 1


def db_path() -> Path:
    from api.paths import report_dir

    return report_dir() / "music_analysis.sqlite3"


def _db() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30)
    con.execute("CREATE TABLE IF NOT EXISTS results (path TEXT PRIMARY KEY, size INTEGER, mtime_ns INTEGER, "
                "version INTEGER, checked_at REAL, result TEXT)")
    return con


def stored(path: Path) -> dict[str, Any] | None:
    try:
        st = path.stat()
    except OSError:
        return None
    with _db_lock, _db() as con:
        row = con.execute("SELECT size, mtime_ns, version, result FROM results WHERE path=?", (str(path),)).fetchone()
    if row and row[0] == st.st_size and row[1] == st.st_mtime_ns and row[2] == VERSION:
        return _json.loads(row[3])
    return None


def _store(path: Path, result: dict[str, Any]) -> None:
    st = path.stat()
    with _db_lock, _db() as con:
        con.execute("INSERT OR REPLACE INTO results VALUES (?,?,?,?,?,?)",
                    (str(path), st.st_size, st.st_mtime_ns, VERSION, time.time(), _json.dumps(result)))


def cached(path: Path, *, refresh: bool = False) -> dict[str, Any]:
    if not refresh:
        hit = stored(path)
        if hit is not None:
            return hit
    result = analyse(path)
    _store(path, result)
    return result


def tag_values(result: dict[str, Any]) -> dict[str, list[str]]:
    """Tags worth writing from an analysis: BPM, key (as written by DJ software) and mood."""
    values: dict[str, list[str]] = {}
    bpm = (result.get("tempo") or {}).get("bpm")
    if bpm:
        values["bpm"] = [str(int(round(bpm)))]
    k = (result.get("key") or {}).get("key")
    if k:
        values["initialkey"] = [k]
    return values


def start_batch(paths: list[Path], *, write_tags: bool = False, refresh: bool = False) -> dict[str, Any]:
    from audiotheca.audio_decode import AUDIO_CHECK_EXTS

    files: list[Path] = []
    for target in paths:
        if target.is_dir():
            files.extend(p for p in sorted(target.rglob("*")) if p.is_file() and p.suffix.lower() in AUDIO_CHECK_EXTS
                         and not p.name.startswith("._"))
        elif target.is_file():
            files.append(target)
    job = {"id": uuid.uuid4().hex[:12], "state": "running", "total": len(files), "done": 0, "failed": 0,
           "tagged": 0, "started": time.time(), "errors": [], "cancel": False, "write_tags": write_tags}
    _jobs[job["id"]] = job

    def run() -> None:
        from audiotheca import tag_io

        for item in files:
            if job["cancel"]:
                job["state"] = "cancelled"
                return
            try:
                result = cached(item, refresh=refresh)
                if write_tags and item.suffix.lower() in tag_io.WRITABLE_EXTS:
                    values = tag_values(result)
                    current = tag_io.read(item)
                    changes = {k: v for k, v in values.items() if not current.get(k)}
                    if changes:
                        tag_io.write(item, changes)
                        _store(item, result)
                        job["tagged"] += 1
            except Exception as exc:  # noqa: BLE001
                job["failed"] += 1
                if len(job["errors"]) < 50:
                    job["errors"].append({"path": str(item), "error": str(exc)})
            job["done"] += 1
        job["state"] = "done"
        job["finished"] = time.time()

    if os.environ.get("AUDIOTHECA_ANALYSIS_SYNC"):
        run()
    else:
        threading.Thread(target=run, daemon=True, name="music-analysis").start()
    return {k: v for k, v in job.items() if k != "cancel"}


def get_job(job_id: str) -> dict[str, Any] | None:
    job = _jobs.get(job_id)
    return {k: v for k, v in job.items() if k != "cancel"} if job else None


def cancel(job_id: str) -> bool:
    job = _jobs.get(job_id)
    if job and job["state"] == "running":
        job["cancel"] = True
        return True
    return False
