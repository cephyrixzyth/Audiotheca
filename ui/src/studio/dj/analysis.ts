/**
 * Track analysis for DJ mode: tempo and first downbeat from an onset envelope,
 * and waveform peaks for the deck displays. Pure functions on sample arrays.
 */

export type Beatgrid = { bpm: number; firstBeat: number };

const FPS = 100; // onset frames per second

/** Onset strength: rectified rise in log energy of the differentiated signal, FPS frames a second. */
export function onsetEnvelope(channels: Float32Array[], sampleRate: number, maxSeconds = 120): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / FPS));
  const total = Math.min(channels[0]?.length ?? 0, Math.round(maxSeconds * sampleRate));
  const frames = Math.floor(total / hop);
  const energy = new Float32Array(frames);
  let prev = 0;
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = f * hop, end = i + hop; i < end; i++) {
      let x = 0;
      for (const c of channels) x += c[i];
      const d = x - prev;
      prev = x;
      e += d * d;
    }
    energy[f] = Math.log(1e-9 + e / hop);
  }
  const onset = new Float32Array(frames);
  for (let f = 1; f < frames; f++) onset[f] = Math.max(0, energy[f] - energy[f - 1]);
  // Remove the slow trend so loud sections do not dominate.
  let mean = 0;
  for (const v of onset) mean += v;
  mean /= Math.max(1, frames);
  for (let f = 0; f < frames; f++) onset[f] = Math.max(0, onset[f] - mean);
  return onset;
}

function sampleAt(a: Float32Array, x: number) {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= a.length) return 0;
  const t = x - i;
  return a[i] * (1 - t) + a[i + 1] * t;
}

function periodScore(onset: Float32Array, period: number) {
  let s = 0;
  for (let i = 0; i < onset.length; i++) {
    const v = onset[i];
    if (!v) continue;
    s += v * (sampleAt(onset, i + period) + 0.5 * sampleAt(onset, i + 2 * period) + 0.25 * sampleAt(onset, i + 4 * period));
  }
  return s;
}

/** Estimates the tempo (between `min` and `max` BPM) and the time of the first beat. */
export function detectBeatgrid(channels: Float32Array[], sampleRate: number, min = 70, max = 180): Beatgrid | null {
  const onset = onsetEnvelope(channels, sampleRate);
  if (onset.length < FPS * 4) return null;
  let best = 0,
    bestScore = -1;
  const score = (bpm: number) => {
    // A gentle preference for common dance tempos settles half/double ambiguity.
    const bias = Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.6) ** 2);
    return periodScore(onset, (60 * FPS) / bpm) * (0.7 + 0.3 * bias);
  };
  for (let bpm = min; bpm <= max; bpm += 0.5) {
    const s = score(bpm);
    if (s > bestScore) [best, bestScore] = [bpm, s];
  }
  if (bestScore <= 0) return null;
  for (let bpm = best - 0.5; bpm <= best + 0.5; bpm += 0.02) {
    const s = score(bpm);
    if (s > bestScore) [best, bestScore] = [bpm, s];
  }
  // Half/double ambiguity: a strong pulse at half the period means the faster tempo.
  if (best * 2 <= max && periodScore(onset, (30 * FPS) / best) > 0.8 * periodScore(onset, (60 * FPS) / best)) best *= 2;
  let period = (60 * FPS) / best;
  let phase = 0,
    phaseScore = -1;
  for (let p = 0; p < period; p += 0.25) {
    let s = 0;
    for (let x = p; x < onset.length; x += period) s += sampleAt(onset, x) + 0.5 * (sampleAt(onset, x - 1) + sampleAt(onset, x + 1));
    if (s > phaseScore) [phase, phaseScore] = [p, s];
  }
  // Refine with a straight-line fit through the onset peak nearest each predicted beat.
  const ks: number[] = [],
    ts: number[] = [];
  let level = 0;
  for (const v of onset) level = Math.max(level, v);
  for (let k = 0; phase + k * period < onset.length; k++) {
    const centre = phase + k * period;
    let at = -1,
      peak = level * 0.3;
    for (let i = Math.max(1, Math.round(centre - period / 4)); i <= Math.min(onset.length - 2, Math.round(centre + period / 4)); i++)
      if (onset[i] > peak && onset[i] >= onset[i - 1] && onset[i] >= onset[i + 1]) [at, peak] = [i, onset[i]];
    if (at >= 0) {
      ks.push(k);
      ts.push(at);
    }
  }
  if (ks.length >= 8) {
    const n = ks.length,
      mk = ks.reduce((a, b) => a + b, 0) / n,
      mt = ts.reduce((a, b) => a + b, 0) / n;
    let num = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      num += (ks[i] - mk) * (ts[i] - mt);
      den += (ks[i] - mk) ** 2;
    }
    const fitted = num / den;
    if (Math.abs(fitted - period) < period * 0.02) {
      period = fitted;
      phase = mt - fitted * mk;
    }
  }
  while (phase < 0) phase += period;
  while (phase >= period) phase -= period;
  const bpm = Math.round(((60 * FPS) / period) * 100) / 100;
  return { bpm, firstBeat: Math.max(0, phase / FPS - 0.5 / FPS) };
}

/** Max-abs peaks, `bins` of them across the whole buffer. */
export function peaks(channels: Float32Array[], bins: number): Float32Array {
  const n = channels[0]?.length ?? 0;
  const out = new Float32Array(Math.max(1, bins));
  if (!n) return out;
  const size = n / bins;
  for (let b = 0; b < bins; b++) {
    let m = 0;
    const end = Math.min(n, Math.floor((b + 1) * size));
    for (const c of channels) for (let i = Math.floor(b * size); i < end; i++) m = Math.max(m, Math.abs(c[i]));
    out[b] = m;
  }
  return out;
}

/** Beat period in seconds. */
export const beatLength = (bpm: number) => 60 / bpm;

/** Where `time` falls in its beat, 0 to 1. */
export function beatPhase(grid: Beatgrid, time: number) {
  const x = (time - grid.firstBeat) / beatLength(grid.bpm);
  return x - Math.floor(x);
}

/** The nearest beat at or before `time` (or the nearest beat when `nearest`). */
export function snapToBeat(grid: Beatgrid, time: number, nearest = false) {
  const len = beatLength(grid.bpm);
  const k = (time - grid.firstBeat) / len;
  return grid.firstBeat + (nearest ? Math.round(k) : Math.floor(k + 1e-6)) * len;
}

/** Tempo from tap times (seconds), using the last few taps. Null until there are enough. */
export function tapTempo(taps: number[]): number | null {
  const recent = taps.slice(-8);
  if (recent.length < 4) return null;
  const span = recent[recent.length - 1] - recent[0];
  if (span <= 0) return null;
  return Math.round(((60 * (recent.length - 1)) / span) * 10) / 10;
}

/** Equal-power crossfader gains for x from 0 (all A) to 1 (all B); `sharp` cuts in quickly at the ends. */
export function crossfadeGains(x: number, sharp = false): [number, number] {
  const v = Math.min(1, Math.max(0, x));
  if (sharp) return [Math.min(1, (1 - v) * 12), Math.min(1, v * 12)];
  return [Math.cos((v * Math.PI) / 2), Math.sin((v * Math.PI) / 2)];
}
