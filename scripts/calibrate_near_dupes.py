"""Calibrate the acoustic near-duplicate threshold on a synthetic corpus.

Renders N short multi-voice tracks, encodes each into common near-duplicate variants with
ffmpeg (MP3, Ogg, 48 kHz FLAC, gain change, trimmed and padded starts, low-bitrate MP3,
band-limited copy), and prints the score range of true pairs against unrelated pairs.

Usage: python scripts/calibrate_near_dupes.py [--tracks 12] [--keep DIR]
Needs ffmpeg and fpcalc on PATH.
"""

from __future__ import annotations

import argparse
import itertools
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from audiotheca.acoustic_near_dupe import DEFAULT_THRESHOLD, raw_similarity  # noqa: E402
from audiotheca.audio_fingerprint import raw_fingerprint  # noqa: E402

SR = 44_100
VARIANTS: dict[str, tuple[str, list[str]]] = {
    "mp3": (".mp3", ["-b:a", "128k"]),
    "ogg": (".ogg", ["-q:a", "3"]),
    "flac48": (".flac", ["-ar", "48000"]),
    "gain": (".wav", ["-af", "volume=-9dB"]),
    "trim": (".wav", ["-ss", "0.7"]),
    "pad": (".wav", ["-af", "adelay=1300"]),
    "mp3lo": (".mp3", ["-b:a", "64k", "-ar", "22050"]),
    "bandlimit": (".wav", ["-af", "highpass=f=200,lowpass=f=6000"]),
}


def render_track(seed: int, seconds: float = 30.0) -> np.ndarray:
    """A melody, bass line, chords and clicks on a random tempo and scale."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(SR * seconds)) / SR
    y = np.zeros_like(t)
    beat = 60 / rng.uniform(80, 150)
    root = int(rng.integers(40, 60))
    scale = [0, 2, 3, 5, 7, 8, 10] if rng.random() < 0.5 else [0, 2, 4, 5, 7, 9, 11]
    hz = lambda note: 440 * 2 ** ((note - 69) / 12)  # noqa: E731
    for i in range(int(seconds / beat * 2)):
        start = i * beat / 2
        span = (t >= start) & (t < start + beat / 2 * rng.choice([1, 1, 2]))
        note = root + 12 + scale[int(rng.integers(0, 7))] + 12 * int(rng.integers(0, 2))
        env = np.exp(-(t[span] - start) * rng.uniform(2, 6))
        for harmonic, amp in ((1, 1), (2, 0.5), (3, 0.3), (4, 0.15)):
            y[span] += 0.25 * amp * env * np.sin(2 * np.pi * hz(note) * harmonic * t[span])
    for i in range(int(seconds / beat)):
        start = i * beat
        span = (t >= start) & (t < start + beat)
        degree = scale[[0, 3, 4, 5][(i // 4) % 4]]
        y[span] += 0.3 * np.sin(2 * np.pi * hz(root + degree) * t[span])
        for step in (0, 2, 4):
            chord = root + 12 + scale[(scale.index(degree) + step) % 7]
            y[span] += 0.08 * np.sin(2 * np.pi * hz(chord) * t[span])
        click = span & (t < start + 0.05)
        y[click] += rng.normal(0, 0.3, int(click.sum())) * np.exp(-(t[click] - start) * 60)
    return y / np.abs(y).max() * 0.8


def write_wav(path: Path, samples: np.ndarray) -> None:
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SR)
        handle.writeframes(pcm.tobytes())


def build_corpus(folder: Path, tracks: int) -> dict[str, list[Path]]:
    corpus: dict[str, list[Path]] = {}
    for seed in range(tracks):
        name = f"t{seed:02d}"
        original = folder / f"{name}_orig.wav"
        write_wav(original, render_track(seed))
        files = [original]
        for label, (ext, args) in VARIANTS.items():
            target = folder / f"{name}_{label}{ext}"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(original), *args, str(target)], check=True)
            files.append(target)
        corpus[name] = files
    return corpus


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tracks", type=int, default=12)
    parser.add_argument("--keep", type=Path, help="write the corpus here and keep it")
    args = parser.parse_args()
    if not shutil.which("ffmpeg") or not shutil.which("fpcalc"):
        print("ffmpeg and fpcalc are required", file=sys.stderr)
        return 2
    folder = args.keep or Path(tempfile.mkdtemp(prefix="near-dupe-cal-"))
    folder.mkdir(parents=True, exist_ok=True)
    corpus = build_corpus(folder, args.tracks)
    items = {}
    for files in corpus.values():
        for path in files:
            result = raw_fingerprint(path)
            if not result.get("ok"):
                print(f"fingerprint failed: {path.name}: {result.get('error')}", file=sys.stderr)
                return 1
            items[path] = result["items"]
    same, other = [], []
    paths = sorted(items)
    for left, right in itertools.combinations(paths, 2):
        score = raw_similarity(items[left], items[right])
        (same if left.name[:3] == right.name[:3] else other).append((score, left.name, right.name))
    same.sort()
    other.sort(reverse=True)
    print(f"true pairs: {len(same)}, lowest {same[0][0]:.3f} ({same[0][1]} vs {same[0][2]})")
    print(f"unrelated pairs: {len(other)}, highest {other[0][0]:.3f} ({other[0][1]} vs {other[0][2]})")
    for label in VARIANTS:
        scores = [s for s, a, b in same if (f"_{label}." in a and "_orig" in b) or (f"_{label}." in b and "_orig" in a)]
        print(f"  original vs {label:<9} {min(scores):.3f} - {max(scores):.3f}")
    missed = sum(1 for s, *_ in same if s < DEFAULT_THRESHOLD)
    false = sum(1 for s, *_ in other if s >= DEFAULT_THRESHOLD)
    print(f"threshold {DEFAULT_THRESHOLD}: {missed} true pairs missed, {false} unrelated pairs matched")
    if not args.keep:
        shutil.rmtree(folder, ignore_errors=True)
    return 0 if not missed and not false else 1


if __name__ == "__main__":
    raise SystemExit(main())
