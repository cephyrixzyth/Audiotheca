/**
 * Mix helpers that work from measurements: level balancing by loudness, a
 * vocal rider that writes volume automation, spotting frequency masking
 * between tracks, and setting up ducking under a key track.
 */
import { BANDS, BAND_LABELS, loudnessCurve } from "./mastering";
import { defaultEffect } from "./effects";
import type { Effect } from "./effects";
import type { AutomationPoint } from "./model";

const db = (v: number) => 10 ** (v / 20);
const toDb = (v: number) => 20 * Math.log10(Math.max(v, 1e-9));

export type TrackLevel = { id: string; lufs: number; volume: number };

/**
 * Fader levels that bring every measured track to the same loudness, then
 * lift the lead by `leadDb`. The busiest track keeps its fader where it can, so
 * the mix does not get louder overall.
 */
export function balanceFaders(levels: TrackLevel[], lead?: string, leadDb = 3, maxVolume = 2): Map<string, number> {
  const measured = levels.filter((l) => Number.isFinite(l.lufs) && l.lufs > -70);
  const out = new Map<string, number>();
  if (!measured.length) return out;
  // Each track's loudness at a fader of 1 (unity).
  const unity = measured.map((l) => ({ ...l, at1: l.lufs - toDb(l.volume) }));
  const goal = Math.min(...unity.map((u) => u.at1));
  const raw = unity.map((u) => ({ id: u.id, gain: goal - u.at1 + (u.id === lead ? leadDb : 0) }));
  // The busiest track keeps its fader; if that would push another past the top, everything comes down.
  const busiest = unity.reduce((a, b) => (b.lufs > a.lufs ? b : a));
  let keep = toDb(busiest.volume) - raw.find((r) => r.id === busiest.id)!.gain;
  const over = Math.max(...raw.map((r) => r.gain + keep)) - toDb(maxVolume);
  if (over > 0) keep -= over;
  for (const r of raw) out.set(r.id, Math.min(maxVolume, db(r.gain + keep)));
  return out;
}

/**
 * Volume automation that rides a track toward a steady loudness: louder
 * passages come down, quieter ones go up, by at most `rangeDb`, with silence
 * left alone. Points are relative to the fader (`volume`), every `step` seconds.
 */
export function riderPoints(channels: Float32Array[], rate: number, volume: number, start: number, rangeDb = 6, step = 0.25): AutomationPoint[] {
  const curve = loudnessCurve(channels, rate, 1, step);
  const active = curve.filter((v) => Number.isFinite(v) && v > -60);
  if (!active.length) return [];
  const sorted = [...active].sort((a, b) => a - b);
  const target = sorted[Math.floor(sorted.length / 2)];
  const points: AutomationPoint[] = [];
  let last = 0;
  curve.forEach((v, i) => {
    // Quiet gaps hold the last gain so breaths and room tone are not pushed up.
    const want = Number.isFinite(v) && v > -50 ? Math.max(-rangeDb, Math.min(rangeDb, target - v)) : last;
    // Smooth one step toward the wanted gain.
    last = last + (want - last) * 0.5;
    points.push({ time: start + i * step + 0.5, value: Math.min(2, volume * db(last)) });
  });
  return thinPoints(points, 0.01);
}

function thinPoints(points: AutomationPoint[], tolerance: number) {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1], b = points[i + 1];
    const f = (points[i].time - a.time) / (b.time - a.time || 1);
    if (Math.abs(a.value + (b.value - a.value) * f - points[i].value) > tolerance) out.push(points[i]);
  }
  out.push(points[points.length - 1]);
  return out;
}

export type Masking = { band: number; label: string; louder: string; quieter: string; overlapDb: number };

/**
 * Bands where two tracks are both strong and close in level: the usual cause
 * of a muddy or crowded mix. `bands` are absolute octave-band levels (dB) per track.
 */
export function findMasking(bands: Map<string, number[]>, within = 6, floor = 18): Masking[] {
  const ids = [...bands.keys()];
  const out: Masking[] = [];
  const top = Math.max(...[...bands.values()].flat().filter(Number.isFinite));
  for (let b = 1; b < BANDS.length - 1; b++) {
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const x = bands.get(ids[i])![b], y = bands.get(ids[j])![b];
        if (x < top - floor || y < top - floor || Math.abs(x - y) > within) continue;
        out.push({ band: b, label: BAND_LABELS[b], louder: x >= y ? ids[i] : ids[j], quieter: x >= y ? ids[j] : ids[i], overlapDb: within - Math.abs(x - y) });
      }
  }
  return out.sort((a, b) => b.overlapDb - a.overlapDb);
}

/** A gentle cut on the quieter track where it clashes, as an EQ insert. */
export function unmaskEq(id: string, m: Masking, depthDb = 3): Effect {
  const eq = defaultEffect("eq", id);
  eq.params.midFreq = Math.min(8000, Math.max(150, BANDS[m.band]));
  eq.params.midGain = -Math.min(6, depthDb * (0.5 + m.overlapDb / 12));
  eq.params.midQ = 1.2;
  return eq;
}

/** A sidechain compressor that ducks a track under the key track (music under voice). */
export function duckInsert(id: string, key: string, depthDb = 8): Effect {
  const c = defaultEffect("compressor", id);
  c.params.threshold = -36;
  c.params.ratio = Math.min(20, 2 + depthDb / 2);
  c.params.attack = 0.01;
  c.params.release = 0.35;
  c.params.knee = 10;
  return { ...c, sidechain: key };
}
