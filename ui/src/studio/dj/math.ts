import { clamp } from "../model";

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;
export type Loop = { start: number; end: number };

export function crossfadeGains(position: number): [number, number] {
  if (position <= -1) return [1, 0];
  if (position >= 1) return [0, 1];
  const angle = (position + 1) * Math.PI / 4;
  return [Math.cos(angle), Math.sin(angle)];
}

export function syncRate(bpm: number, target: number): number | null {
  const rate = target / bpm;
  return Number.isFinite(rate) && rate >= MIN_RATE && rate <= MAX_RATE ? rate : null;
}

export function loopRange(position: number, beats: number, bpm: number, duration: number): Loop | null {
  if (!(beats > 0 && bpm > 0 && duration > 0)) return null;
  const start = clamp(position, 0, duration);
  const end = start + beats * 60 / bpm;
  return end <= duration ? { start, end } : null;
}

/** Finds a recurring beat in the changes in short-window signal energy. */
export function estimateBpm(samples: Float32Array, sampleRate: number): number | null {
  const hop = Math.round(sampleRate / 100);
  const frames = Math.min(Math.floor(samples.length / hop), 4500);
  if (frames < 300) return null;
  const onset = new Float32Array(frames);
  const stride = Math.max(1, Math.floor(hop / 48));
  let previous = 0;
  let total = 0;
  for (let frame = 0; frame < frames; frame++) {
    let energy = 0;
    for (let sample = frame * hop; sample < (frame + 1) * hop; sample += stride) {
      energy += samples[sample] ** 2;
    }
    energy = Math.sqrt(energy * stride / hop);
    if (frame > 1) {
      onset[frame] = Math.max(0, energy - previous - 0.01);
      total += onset[frame];
    }
    previous = energy;
  }
  if (total < 0.15) return null;

  let best = 0.28;
  let tempo: number | null = null;
  const hopsPerMinute = 60 * sampleRate / hop;
  for (let lag = Math.ceil(hopsPerMinute / 180); lag <= Math.floor(hopsPerMinute / 70); lag++) {
    let cross = 0, left = 0, right = 0;
    for (let i = lag; i < frames; i++) {
      const a = onset[i];
      const b = onset[i - lag];
      cross += a * b;
      left += a * a;
      right += b * b;
    }
    const bpm = hopsPerMinute / lag;
    const score = cross / Math.sqrt(left * right) - Math.abs(bpm - 120) * 0.001;
    if (score > best) {
      best = score;
      tempo = Math.round(bpm * 10) / 10;
    }
  }
  return tempo;
}
