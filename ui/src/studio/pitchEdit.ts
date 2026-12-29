/**
 * Note-based pitch editing for monophonic audio such as a vocal or a solo
 * instrument. The audio is tracked frame by frame, the pitch track is cut
 * into notes ("blobs"), and each note can be moved up or down, or pulled to
 * the nearest note of a key. Notes are rendered by pitch-shifting their own
 * stretch of audio (length kept) and crossfading it back in, in short chunks
 * so drift inside a note can be flattened too. Pure, so it runs in a worker.
 */
import { yinPitch } from "./audioToMidi";
import { stretchAudio } from "./stretch";

export type PitchNote = {
  /** Seconds in the source. */
  start: number;
  end: number;
  /** Median pitch, as a MIDI note number with cents (60.25 is C4 a quarter tone sharp). */
  pitch: number;
  /** Pitch every 10 ms over the note (MIDI numbers, 0 where unvoiced). */
  curve: number[];
};

/** A user change to one detected note. */
export type PitchShift = { start: number; end: number; /** semitones, may be fractional */ shift: number; /** 0..1, how much of the drift inside the note to flatten */ flatten?: number };

export const PITCH_HOP = 0.01;
const TARGET_RATE = 16000;

export const SCALES: { id: string; label: string; steps: number[] }[] = [
  { id: "chromatic", label: "Chromatic", steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { id: "major", label: "Major", steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: "minor", label: "Natural minor", steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: "harmonic", label: "Harmonic minor", steps: [0, 2, 3, 5, 7, 8, 11] },
  { id: "dorian", label: "Dorian", steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: "mixolydian", label: "Mixolydian", steps: [0, 2, 4, 5, 7, 9, 10] },
  { id: "pentatonic", label: "Major pentatonic", steps: [0, 2, 4, 7, 9] },
  { id: "minorPent", label: "Minor pentatonic", steps: [0, 3, 5, 7, 10] },
  { id: "blues", label: "Blues", steps: [0, 3, 5, 6, 7, 10] },
];

function mono(channels: Float32Array[], rate: number): { data: Float32Array; rate: number } {
  const factor = Math.max(1, Math.floor(rate / TARGET_RATE));
  const n = Math.floor(channels[0].length / factor);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const ch of channels) for (let j = 0; j < factor; j++) s += ch[i * factor + j];
    out[i] = s / (factor * channels.length);
  }
  return { data: out, rate: rate / factor };
}

/** Pitch every 10 ms, as MIDI note numbers (0 = no clear pitch). */
export function pitchTrack(channels: Float32Array[], rate: number, from = 0, to = channels[0].length / rate): Float32Array {
  const { data, rate: r } = mono(channels, rate);
  const frame = 1024;
  const hop = Math.round(PITCH_HOP * r);
  const a = Math.floor(from * r),
    b = Math.min(data.length - frame, Math.floor(to * r));
  const frames = Math.max(0, Math.floor((b - a) / hop) + 1);
  const out = new Float32Array(frames);
  let loudest = 0;
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const x = data.subarray(a + f * hop, a + f * hop + frame);
    let e = 0;
    for (let i = 0; i < x.length; i++) e += x[i] * x[i];
    level[f] = Math.sqrt(e / Math.max(1, x.length));
    loudest = Math.max(loudest, level[f]);
  }
  const gate = Math.max(1e-4, loudest * 0.05);
  for (let f = 0; f < frames; f++) {
    if (level[f] < gate) continue;
    const hz = yinPitch(data.subarray(a + f * hop, a + f * hop + frame), r);
    out[f] = hz > 0 ? 69 + 12 * Math.log2(hz / 440) : 0;
  }
  // Median of five removes single-frame octave errors.
  return Float32Array.from(out, (p, f) => {
    if (!p) return 0;
    const near = [out[f - 2], out[f - 1], p, out[f + 1], out[f + 2]].filter((x) => x > 0).sort((x, y) => x - y);
    return near[Math.floor(near.length / 2)];
  });
}

/** Cuts a pitch track into notes: runs of voiced frames that stay within about a semitone. */
export function detectNotes(track: Float32Array, from = 0, minLength = 0.06): PitchNote[] {
  const notes: PitchNote[] = [];
  let start = -1;
  const close = (end: number) => {
    if (start < 0) return;
    const curve = Array.from(track.subarray(start, end));
    const voiced = curve.filter((x) => x > 0).sort((x, y) => x - y);
    if (voiced.length && (end - start) * PITCH_HOP >= minLength)
      notes.push({ start: from + start * PITCH_HOP, end: from + end * PITCH_HOP, pitch: voiced[Math.floor(voiced.length / 2)], curve: curve.map((x) => Math.round(x * 100) / 100) });
    start = -1;
  };
  let anchor = 0;
  for (let f = 0; f < track.length; f++) {
    const p = track[f];
    if (!p) {
      close(f);
      continue;
    }
    if (start >= 0 && Math.abs(p - anchor) > 0.8) close(f);
    if (start < 0) {
      start = f;
      anchor = p;
    } else anchor = anchor * 0.9 + p * 0.1;
  }
  close(track.length);
  return notes;
}

/** The nearest note of a key and scale to a pitch. */
export function snapToScale(pitch: number, key: number, scale: number[]): number {
  let best = Math.round(pitch);
  let bestDist = Infinity;
  for (let n = Math.floor(pitch) - 12; n <= Math.ceil(pitch) + 12; n++) {
    if (!scale.includes((((n - key) % 12) + 12) % 12)) continue;
    const d = Math.abs(n - pitch);
    if (d < bestDist) (bestDist = d), (best = n);
  }
  return best;
}

/** Shifts that pull every note to the key: `amount` 1 lands exactly on the note, 0 leaves it. */
export function autoShifts(notes: PitchNote[], key: number, scaleId: string, amount: number, flatten = 0): PitchShift[] {
  const steps = SCALES.find((s) => s.id === scaleId)?.steps ?? SCALES[0].steps;
  return notes.map((n) => ({ start: n.start, end: n.end, shift: Math.round((snapToScale(n.pitch, key, steps) - n.pitch) * amount * 100) / 100, ...(flatten > 0 ? { flatten } : {}) }));
}

/** A raised-cosine crossfade weight for i of n. */
const ramp = (i: number, n: number) => 0.5 - 0.5 * Math.cos((Math.PI * Math.min(n, Math.max(0, i))) / n);

/**
 * Renders the shifts over the audio. Each note is split into ~60 ms chunks;
 * each chunk is shifted by the note's shift plus, with flatten, the pull of
 * that chunk's pitch towards the note's median. Chunks overlap and crossfade.
 */
export function renderShifts(channels: Float32Array[], rate: number, shifts: PitchShift[], track?: Float32Array): Float32Array[] {
  const out = channels.map((c) => Float32Array.from(c));
  const live = shifts.filter((s) => s.end > s.start && (Math.abs(s.shift) > 0.005 || (s.flatten ?? 0) > 0));
  if (!live.length) return out;
  const pitch = track ?? (live.some((s) => (s.flatten ?? 0) > 0) ? pitchTrack(channels, rate) : undefined);
  const fade = Math.round(rate * 0.008);
  const chunk = Math.round(rate * 0.06);
  for (const s of live) {
    const a = Math.max(0, Math.floor(s.start * rate)),
      b = Math.min(channels[0].length, Math.ceil(s.end * rate));
    if (b - a < fade * 2) continue;
    // Median pitch of the note, for flattening.
    let median = 0;
    if (pitch && s.flatten) {
      const f0 = Math.floor(s.start / PITCH_HOP),
        f1 = Math.ceil(s.end / PITCH_HOP);
      const v = Array.from(pitch.subarray(f0, f1)).filter((x) => x > 0).sort((x, y) => x - y);
      median = v[Math.floor(v.length / 2)] ?? 0;
    }
    for (let c0 = a; c0 < b; c0 += chunk) {
      const c1 = Math.min(b, c0 + chunk);
      let shift = s.shift;
      if (median && pitch) {
        const f0 = Math.floor(c0 / rate / PITCH_HOP),
          f1 = Math.max(f0 + 1, Math.ceil(c1 / rate / PITCH_HOP));
        const v = Array.from(pitch.subarray(f0, f1)).filter((x) => x > 0);
        if (v.length) shift += (median - v.reduce((x, y) => x + y, 0) / v.length) * (s.flatten ?? 0);
      }
      if (Math.abs(shift) < 0.005) continue;
      const from = Math.max(0, c0 - fade),
        to = Math.min(channels[0].length, c1 + fade);
      const piece = channels.map((ch) => ch.subarray(from, to));
      const shifted = stretchAudio(piece.map((p) => Float32Array.from(p)), rate, { speed: 1, semitones: Math.max(-24, Math.min(24, shift)) });
      const n = to - from;
      const edge = Math.max(1, Math.min(fade * 2, Math.floor(n / 2)));
      for (let k = 0; k < out.length; k++) {
        const o = out[k],
          sh = shifted[k] ?? shifted[0];
        for (let i = 0; i < n; i++) {
          // Raised-cosine in and out over `edge` samples; neighbouring chunks overlap there.
          const mix = Math.min(ramp(i, edge), ramp(n - 1 - i, edge));
          o[from + i] = o[from + i] * (1 - mix) + (sh[i] ?? 0) * mix;
        }
      }
    }
  }
  return out;
}
