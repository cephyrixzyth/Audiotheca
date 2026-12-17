import type { Note } from "./model";
import { detectTransients } from "./shape";
import { fft } from "../utils/spectrogram";

/**
 * Audio to MIDI, worked out in the browser.
 *
 * Melody: a single line of notes (voice, bass, a lead). Pitch is found frame
 * by frame with the YIN method on a lightly downsampled signal, then frames
 * holding the same semitone are joined into notes; a fresh attack on the same
 * pitch starts a new note.
 *
 * Drums: every attack becomes a hit, sorted by where its energy sits:
 * low (kick), high (hi-hat) or in between (snare).
 */

/** Longest stretch converted, from the clip's start. */
export const MAX_SECONDS = 90;
const TARGET_RATE = 11025;
const FRAME = 512;
const HOP = 128;
const MIN_HZ = 50;
const MAX_HZ = 1500;
const THRESHOLD = 0.15;
const MIN_NOTE_SECONDS = 0.06;

export const DRUM_NOTES = { kick: 36, snare: 38, hat: 42 } as const;

function downsample(data: Float32Array, rate: number): { data: Float32Array; rate: number } {
  const factor = Math.max(1, Math.floor(rate / TARGET_RATE));
  const limit = Math.min(data.length, Math.round(rate * MAX_SECONDS));
  if (factor === 1) return { data: data.subarray(0, limit), rate };
  const out = new Float32Array(Math.floor(limit / factor));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < factor; j++) s += data[i * factor + j];
    out[i] = s / factor;
  }
  return { data: out, rate: rate / factor };
}

/** YIN pitch of one frame, or 0 when it is not clearly pitched. */
export function yinPitch(frame: Float32Array, rate: number): number {
  const maxTau = Math.min(Math.floor(rate / MIN_HZ), Math.floor(frame.length / 2));
  const minTau = Math.max(2, Math.floor(rate / MAX_HZ));
  const w = frame.length - maxTau;
  const d = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let s = 0;
    for (let i = 0; i < w; i++) {
      const diff = frame[i] - frame[i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // Cumulative mean normalised difference.
  let running = 0;
  const cmnd = new Float32Array(maxTau + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += d[tau];
    cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
  }
  for (let tau = minTau; tau < maxTau; tau++) {
    if (cmnd[tau] < THRESHOLD) {
      while (tau + 1 < maxTau && cmnd[tau + 1] < cmnd[tau]) tau++;
      const a = cmnd[tau - 1];
      const b = cmnd[tau];
      const c = cmnd[tau + 1];
      const denom = a - 2 * b + c;
      const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
      return rate / (tau + Math.max(-1, Math.min(1, shift)));
    }
  }
  return 0;
}

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);

export function melodyToNotes(input: Float32Array, inputRate: number): Note[] {
  const { data, rate } = downsample(input, inputRate);
  const frames = Math.max(0, Math.floor((data.length - FRAME) / HOP) + 1);
  if (!frames) return [];
  const pitch = new Float32Array(frames);
  const level = new Float32Array(frames);
  let loudest = 0;
  for (let f = 0; f < frames; f++) {
    const frame = data.subarray(f * HOP, f * HOP + FRAME);
    let e = 0;
    for (let i = 0; i < frame.length; i++) e += frame[i] * frame[i];
    level[f] = Math.sqrt(e / frame.length);
    loudest = Math.max(loudest, level[f]);
  }
  const gate = loudest * 0.08;
  for (let f = 0; f < frames; f++) {
    if (level[f] < gate || level[f] <= 1e-5) continue;
    const hz = yinPitch(data.subarray(f * HOP, f * HOP + FRAME), rate);
    pitch[f] = hz ? Math.round(hzToMidi(hz)) : 0;
  }
  // Median of three smooths single-frame octave slips.
  const steady = Float32Array.from(pitch, (p, f) => {
    const a = pitch[f - 1] ?? p;
    const c = pitch[f + 1] ?? p;
    return [a, p, c].sort((x, y) => x - y)[1];
  });
  const frameSeconds = HOP / rate;
  const notes: Note[] = [];
  let start = -1;
  let peak = 0;
  const close = (end: number) => {
    if (start < 0) return;
    const length = (end - start) * frameSeconds;
    if (length >= MIN_NOTE_SECONDS) {
      notes.push({
        pitch: Math.max(0, Math.min(127, steady[start])),
        velocity: Math.round(Math.max(0.2, Math.min(1, peak / (loudest || 1))) * 100) / 100,
        time: Math.round(start * frameSeconds * 1000) / 1000,
        length: Math.round(length * 1000) / 1000,
      });
    }
    start = -1;
    peak = 0;
  };
  for (let f = 0; f < frames; f++) {
    const p = steady[f];
    // A jump in level on the same pitch is a new attack.
    const attack = start >= 0 && level[f] > level[f - 1] * 1.8 && level[f] > gate * 3;
    if (!p) {
      close(f);
      continue;
    }
    if (start >= 0 && (p !== steady[start] || attack)) close(f);
    if (start < 0) start = f;
    peak = Math.max(peak, level[f]);
  }
  close(frames);
  return notes;
}

/** Sorts one attack by where its energy sits. */
function drumKind(data: Float32Array, rate: number, at: number): keyof typeof DRUM_NOTES {
  const size = 1024;
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const start = Math.floor(at * rate);
  for (let i = 0; i < size; i++) re[i] = data[start + i] ?? 0;
  fft(re, im);
  let low = 0;
  let high = 0;
  let total = 0;
  for (let k = 1; k < size / 2; k++) {
    const hz = (k * rate) / size;
    const e = re[k] * re[k] + im[k] * im[k];
    total += e;
    if (hz < 150) low += e;
    if (hz > 5000) high += e;
  }
  if (!total) return "snare";
  if (low / total > 0.45) return "kick";
  if (high / total > 0.35) return "hat";
  return "snare";
}

export function drumsToNotes(input: Float32Array, rate: number): Note[] {
  const limit = Math.min(input.length, Math.round(rate * MAX_SECONDS));
  const data = input.subarray(0, limit);
  const hits = detectTransients(data, rate, 0, limit / rate, 0.05);
  let loudest = 0;
  for (let i = 0; i < data.length; i++) loudest = Math.max(loudest, Math.abs(data[i]));
  return hits.map((time) => {
    let peak = 0;
    const from = Math.floor(time * rate);
    for (let i = from; i < Math.min(data.length, from + Math.round(rate * 0.03)); i++) peak = Math.max(peak, Math.abs(data[i]));
    return {
      pitch: DRUM_NOTES[drumKind(data, rate, time)],
      velocity: Math.round(Math.max(0.2, Math.min(1, peak / (loudest || 1))) * 100) / 100,
      time: Math.round(time * 1000) / 1000,
      length: 0.1,
    };
  });
}
