"""Sound-type tags from the audio itself: kick, snare, hi-hat, bass, pad, loop …

Built-in rules read the timbre vector the sample finder already computes
(spectral shape, brightness, noisiness, envelope and length), so they work
offline and need no model. They are deliberately cautious: a sound gets a type
only when the evidence is clear, and each type comes with a confidence.

An extension may replace the rules with a trained classifier by defining
``classify_audio(path) -> list[tuple[str, float]]`` (labels with 0–1 scores).
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Callable

from audiotheca import sample_similarity as ss

TYPES = ("kick", "snare", "hi-hat", "cymbal", "tom", "percussion", "bass", "pad", "pluck", "loop",
         "texture", "one-shot")
MIN_SCORE = 0.5
MAX_TAGS = 3
_INDEX = {name: i for i, name in enumerate(ss.FEATURE_NAMES)}


def _band_edges() -> list[float]:
    top = min(16000.0, ss.TARGET_RATE / 2 * 0.98)
    return [40.0 * (top / 40.0) ** (i / ss.N_BANDS) for i in range(ss.N_BANDS + 1)]


_EDGES = _band_edges()


def _share(envelope_db: list[float], low: float, high: float) -> float:
    """Share of spectral energy between *low* and *high* Hz."""
    power = [10 ** (v * 10 / 10) for v in envelope_db]  # envelope is dB / 10
    total = sum(power) or 1.0
    part = sum(p for p, a, b in zip(power, _EDGES, _EDGES[1:]) if a >= low and b <= high * 1.001)
    return part / total


def _ramp(value: float, low: float, high: float) -> float:
    """0 below *low*, 1 above *high*, linear between (reversed when low > high)."""
    if low == high:
        return 1.0 if value >= high else 0.0
    t = (value - low) / (high - low)
    return max(0.0, min(1.0, t))


def hits_per_second(signal: Any, rate: int) -> float:
    """Strong attacks per second: the level jumps at least 9 dB within 30 ms, near the peak level."""
    import numpy as np

    x = np.asarray(signal, dtype=np.float32)
    hop = max(1, int(rate * 0.01))
    n = x.size // hop
    if n < 4:
        return 0.0
    rms = np.sqrt((x[: n * hop].reshape(n, hop) ** 2).mean(axis=1) + 1e-12)
    db = 20 * np.log10(rms)
    loud = db >= db.max() - 18
    rise = db[3:] - np.minimum(np.minimum(db[:-3], db[1:-2]), db[2:-1])
    starts = np.flatnonzero((rise >= 9) & loud[3:])
    hits = 0
    last = -10**9
    for i in starts:  # merge rises closer than 60 ms into one hit
        if i - last > 6:
            hits += 1
        last = i
    return hits / max(x.size / rate, 0.05)


def describe_features(features: list[float], hits: float | None = None) -> dict[str, float]:
    f = {name: features[i] for name, i in _INDEX.items() if i < len(features)}
    envelope = features[: ss.N_BANDS]
    return {
        "seconds": 2 ** f["log_duration"],
        "centroid_hz": max(0.0, 2 ** f["centroid"] - 1),
        "flatness": f["flatness"] / 10.0,
        "onsets_per_s": hits if hits is not None else math.expm1(f["onset_rate"]),
        "attack_pos": f["attack_pos"],
        "decay": f["decay"],
        "low": _share(envelope, 0, 150),
        "high": _share(envelope, 5000, 20000),
    }


def classify_features(features: list[float], hits: float | None = None) -> list[tuple[str, float]]:
    """Scores for each type the rules can see, best first, at least MIN_SCORE."""
    d = describe_features(features, hits)
    secs, centroid, flat = d["seconds"], d["centroid_hz"], d["flatness"]
    decaying = _ramp(-d["decay"], 0.2, 0.8)
    sustained = _ramp(d["decay"], -0.4, -0.05)
    short = _ramp(-secs, -2.0, -0.6)
    busy = _ramp(d["onsets_per_s"], 1.0, 2.5)
    noisy = _ramp(flat, 0.08, 0.3)
    tonal = 1.0 - _ramp(flat, 0.02, 0.12)
    one_shot = short * decaying * (1 - busy)

    scores = {
        "kick": one_shot * _ramp(d["low"], 0.35, 0.65) * (1 - _ramp(centroid, 400, 900)),
        "snare": one_shot * noisy * _ramp(centroid, 700, 1500) * (1 - _ramp(centroid, 6000, 9000)) * _ramp(secs, 0.05, 0.12),
        "hi-hat": one_shot * _ramp(d["high"], 0.45, 0.7) * _ramp(centroid, 4000, 7000) * (1 - _ramp(secs, 0.6, 1.2)),
        "cymbal": _ramp(d["high"], 0.45, 0.7) * _ramp(centroid, 3500, 6000) * _ramp(secs, 0.9, 1.6) * decaying * (1 - busy),
        "tom": one_shot * tonal * _ramp(centroid, 60, 120) * (1 - _ramp(centroid, 250, 400)) * (1 - _ramp(d["low"], 0.6, 0.85)),
        "bass": tonal * _ramp(d["low"], 0.45, 0.75) * _ramp(secs, 0.3, 0.8) * (1 - busy),
        "pad": tonal * sustained * _ramp(secs, 1.5, 3.0) * _ramp(d["attack_pos"], 0.05, 0.2) * (1 - busy) * (1 - _ramp(d["low"], 0.5, 0.8)),
        "pluck": tonal * decaying * _ramp(secs, 0.15, 0.3) * (1 - _ramp(secs, 2.5, 4.0)) * (1 - _ramp(d["low"], 0.4, 0.7)) * (1 - busy),
        "loop": busy * _ramp(secs, 1.0, 2.0),
        "texture": noisy * sustained * _ramp(secs, 2.0, 4.0) * (1 - busy),
        "one-shot": one_shot,
    }
    scores["percussion"] = max(scores["kick"], scores["snare"], scores["hi-hat"], scores["tom"], scores["cymbal"])
    picked = sorted(((k, round(v, 3)) for k, v in scores.items() if v >= MIN_SCORE), key=lambda kv: -kv[1])
    return picked


def classify_signal(signal: Any, rate: int) -> list[tuple[str, float]]:
    return classify_features(ss.compute_features(signal, rate), hits_per_second(signal, rate))


def _extension_classifier() -> Callable[[str], Any] | None:
    try:
        from audiotheca import extensions
    except ImportError:
        return None
    if not extensions.enabled():
        return None
    for module in extensions.load()[0]:
        hook = getattr(module, "classify_audio", None)
        if callable(hook):
            return hook
    return None


def classify(path: str) -> dict[str, Any]:
    """Sound types for one file: ``{"path", "types": [{"label", "score"}], "source"}``."""
    hook = _extension_classifier()
    if hook is not None:
        raw = list(hook(path) or [])
        types = [(str(label).strip().lower(), float(score)) for label, score in raw if str(label).strip()]
        source = "extension"
    else:
        signal, rate = ss.load_mono(Path(path))
        types = classify_signal(signal, rate)
        source = "rules"
    types = [t for t in sorted(types, key=lambda t: -t[1]) if t[1] >= MIN_SCORE]
    # "one-shot" and "percussion" are umbrella words; keep them only alongside a specific type.
    specific = [t for t in types if t[0] not in {"one-shot", "percussion"}]
    chosen = (specific + [t for t in types if t[0] in {"percussion", "one-shot"}])[:MAX_TAGS] if specific else types[:1]
    return {"path": path, "types": [{"label": label, "score": round(score, 3)} for label, score in chosen], "source": source}


MAX_BATCH = 200


def classify_many(paths: list[str]) -> list[dict[str, Any]]:
    """Classify each path; a file that cannot be read gets an ``error`` instead of types."""
    out = []
    for path in paths[:MAX_BATCH]:
        try:
            out.append(classify(path))
        except (ss.DecodeError, OSError, ValueError) as exc:
            out.append({"path": path, "types": [], "error": str(exc) or "could not read this file"})
    return out
