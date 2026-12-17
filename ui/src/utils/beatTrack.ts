import { fft } from "./spectrogram";

/**
 * Tempo and beat positions from audio, worked out in the browser.
 *
 * An onset-strength curve (how much the spectrum rises from one frame to the
 * next) is autocorrelated over the lags of 60-200 BPM, leaning gently towards
 * 120 BPM so that half and double tempos lose ties. The beat phase is the
 * offset whose comb of beats lands on the most onset strength.
 */

const FRAME = 1024;
const HOP = 512;
const MIN_BPM = 60;
const MAX_BPM = 200;
/** Up to two minutes of audio is plenty to settle a tempo. */
export const MAX_SECONDS = 120;

export interface BeatResult {
  bpm: number;
  /** 0..1: how clearly the audio repeats at this tempo. */
  confidence: number;
  /** Beat times in seconds. */
  beats: number[];
}

export function onsetStrength(data: Float32Array, rate: number): { curve: Float32Array; fps: number } {
  const n = Math.min(data.length, Math.round(rate * MAX_SECONDS));
  const frames = Math.max(0, Math.floor((n - FRAME) / HOP) + 1);
  const curve = new Float32Array(frames);
  const window = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  const re = new Float32Array(FRAME);
  const im = new Float32Array(FRAME);
  let prev = new Float32Array(FRAME / 2);
  const cur = new Float32Array(FRAME / 2);
  for (let f = 0; f < frames; f++) {
    const start = f * HOP;
    for (let i = 0; i < FRAME; i++) {
      re[i] = data[start + i] * window[i];
      im[i] = 0;
    }
    fft(re, im);
    let flux = 0;
    for (let k = 1; k < FRAME / 2; k++) {
      cur[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
      const rise = cur[k] - prev[k];
      if (rise > 0 && f > 0) flux += rise;
    }
    curve[f] = flux;
    prev = Float32Array.from(cur);
  }
  // Take away the slow trend so the autocorrelation sees the pulses.
  const out = new Float32Array(frames);
  const span = 16;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, f - span); j <= Math.min(frames - 1, f + span); j++) {
      sum += curve[j];
      count++;
    }
    out[f] = Math.max(0, curve[f] - sum / count);
  }
  // Soften each pulse over a few frames, so beats that fall between frames still line up.
  const soft = new Float32Array(frames);
  const kernel = [1, 3, 5, 3, 1];
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let k = 0; k < kernel.length; k++) s += (out[f + k - 2] ?? 0) * kernel[k];
    soft[f] = s / 13;
  }
  return { curve: soft, fps: rate / HOP };
}

function autocorr(x: Float32Array, lag: number): number {
  let s = 0;
  for (let i = lag; i < x.length; i++) s += x[i] * x[i - lag];
  return s / Math.max(1, x.length - lag);
}

export function trackBeats(data: Float32Array, rate: number): BeatResult | null {
  const { curve, fps } = onsetStrength(data, rate);
  const minLag = Math.floor((60 / MAX_BPM) * fps);
  const maxLag = Math.ceil((60 / MIN_BPM) * fps);
  if (curve.length < maxLag * 3) return null;
  const zero = autocorr(curve, 0);
  if (zero <= 1e-9) return null;
  const ac = new Float32Array(maxLag * 2 + 2);
  for (let lag = 1; lag < ac.length && lag < curve.length; lag++) ac[lag] = autocorr(curve, lag);
  let best = -1;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.4) ** 2);
    const score = ac[lag] * prior;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  if (best < 0) return null;
  // Parabolic refinement between neighbouring lags.
  const a = ac[best - 1];
  const b = ac[best];
  const c = ac[best + 1];
  const denom = a - 2 * b + c;
  const shift = denom < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  const period = best + shift;
  const bpm = Math.round(((60 * fps) / period) * 10) / 10;
  // Phase: the offset whose beat comb collects the most onset strength.
  let phase = 0;
  let phaseScore = -1;
  for (let p = 0; p < Math.ceil(period); p++) {
    let s = 0;
    for (let t = p; t < curve.length; t += period) s += curve[Math.round(t)] ?? 0;
    if (s > phaseScore) {
      phaseScore = s;
      phase = p;
    }
  }
  const beats: number[] = [];
  const seconds = data.length / rate;
  // A frame's onset belongs to the middle of its window.
  const lead = FRAME / 2 / rate;
  for (let t = phase / fps + lead; t < seconds; t += 60 / bpm) beats.push(Math.round(t * 1000) / 1000);
  const confidence = Math.max(0, Math.min(1, b / zero));
  return { bpm, confidence: Math.round(confidence * 100) / 100, beats };
}

/** The other plausible readings of a tempo, for a half/double choice. */
export function tempoAlternatives(bpm: number): number[] {
  return [bpm / 2, bpm * 2].filter((v) => v >= 40 && v <= 300).map((v) => Math.round(v * 10) / 10);
}
