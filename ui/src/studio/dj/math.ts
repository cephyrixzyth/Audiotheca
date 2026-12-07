import { clamp } from "../model";

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;
export type Loop = { start: number; end: number };

export function crossfadeGains(position: number, sharp = false): [number, number] {
  if (position <= -1) return [1, 0];
  if (position >= 1) return [0, 1];
  if (sharp) return [Math.min(1, (1 - position) * 6), Math.min(1, (1 + position) * 6)];
  const angle = (position + 1) * Math.PI / 4;
  return [Math.cos(angle), Math.sin(angle)];
}

/** Average the latest taps, expressed on a monotonic clock in seconds. */
export function tapTempo(taps: readonly number[]): number | null {
  const recent = taps.slice(-8);
  if (recent.length < 4 || recent.some((tap, i) => !Number.isFinite(tap) || (i > 0 && tap <= recent[i - 1]))) return null;
  const bpm = 60 * (recent.length - 1) / (recent[recent.length - 1] - recent[0]);
  return Math.round(bpm * 10) / 10;
}

export function snapToBeat(time: number, bpm: number, origin: number): number {
  const beat = 60 / bpm;
  const index = Math.max(Math.ceil(-origin / beat), Math.round((time - origin) / beat));
  return Math.max(0, origin + index * beat);
}

export function phaseAlignedPosition(time: number, bpm: number, origin: number, reference: number, referenceBpm: number, referenceOrigin: number): number {
  const beat = 60 / bpm;
  const referencePhase = (reference - referenceOrigin) * referenceBpm / 60;
  const phase = referencePhase - Math.floor(referencePhase);
  const firstAligned = origin + phase * beat;
  const index = Math.max(Math.ceil(-firstAligned / beat), Math.round((time - firstAligned) / beat));
  return Math.max(0, firstAligned + index * beat);
}

export function shiftLoop(loop: Loop, direction: -1 | 1, duration: number): Loop {
  const length = loop.end - loop.start;
  const start = clamp(loop.start + direction * length, 0, duration - length);
  return { start, end: start + length };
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
