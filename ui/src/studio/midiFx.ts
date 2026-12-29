/**
 * MIDI effects on a MIDI track: arpeggiator, chord, scale lock, chord-track
 * follow, groove, humanize, velocity, transpose, note echo, random and note
 * length. They sit before the track's instrument and change the notes as
 * they play, so the clips keep the notes as written. Playback, bounces and
 * exports run the same code, and anything random is seeded so a bounce
 * matches what was heard.
 *
 * Also here: groove templates (swing and extracted feels) and the session's
 * chord track.
 */
import { clamp, quartersAt, timeAtQuarters } from "./model";
import type { Clip, Note, NoteExpression, TempoChange } from "./model";
import { clipNotes } from "./midi";
import { hash01 } from "./sequencer";
import { CHORDS, PROGRESSIONS, SCALES, chordTones, detectChord, diatonicChord, fitPitch, scaleClasses, scaleSteps, voice, whiteKeyToScale } from "./theory";

/** A note on the timeline, as the engine plays it. */
export type TimedNote = { pitch: number; velocity: number; start: number; length: number; expr?: NoteExpression; pan?: number };

export type MidiFxType = "arp" | "chord" | "scale" | "follow" | "groove" | "humanize" | "velocity" | "transpose" | "echo" | "random" | "length";

export type MidiFx = {
  id: string;
  type: MidiFxType;
  /** Bypassed when false. */
  on: boolean;
  params: Record<string, number>;
  /** Groove effect: the template it plays. */
  groove?: string;
};

export type FxParam = { key: string; label: string; min: number; max: number; step: number; value: number; unit?: string; options?: string[] };

/** Note values for rates, in quarter notes. */
export const RATES: { label: string; quarters: number }[] = [
  { label: "1/1", quarters: 4 },
  { label: "1/2", quarters: 2 },
  { label: "1/4", quarters: 1 },
  { label: "1/4 dotted", quarters: 1.5 },
  { label: "1/4 triplet", quarters: 2 / 3 },
  { label: "1/8", quarters: 0.5 },
  { label: "1/8 dotted", quarters: 0.75 },
  { label: "1/8 triplet", quarters: 1 / 3 },
  { label: "1/16", quarters: 0.25 },
  { label: "1/16 dotted", quarters: 0.375 },
  { label: "1/16 triplet", quarters: 1 / 6 },
  { label: "1/32", quarters: 0.125 },
  { label: "1/32 triplet", quarters: 1 / 12 },
  { label: "1/64", quarters: 1 / 16 },
];
const rateOptions = RATES.map((r) => r.label);
const rateIndex = (label: string) => RATES.findIndex((r) => r.label === label);

export const ARP_MODES = ["Up", "Down", "Up and down", "Down and up", "Up and down (repeat ends)", "As played", "Random", "Random walk", "Chord", "Converge", "Diverge", "Thumb (low note between)", "Pinky (high note between)"];

const ROOT_OPTIONS = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
const CHORD_SHAPES = [...CHORDS.map((c) => c.name), "Diatonic triad", "Diatonic 7th", "Diatonic 9th"];

export const MIDI_FX: Record<MidiFxType, { label: string; hint: string; params: FxParam[] }> = {
  arp: {
    label: "Arpeggiator",
    hint: "Plays held notes one at a time in a pattern, locked to the beat.",
    params: [
      { key: "mode", label: "Mode", min: 0, max: ARP_MODES.length - 1, step: 1, value: 0, options: ARP_MODES },
      { key: "rate", label: "Rate", min: 0, max: RATES.length - 1, step: 1, value: rateIndex("1/16"), options: rateOptions },
      { key: "octaves", label: "Octaves", min: 1, max: 4, step: 1, value: 1 },
      { key: "gate", label: "Gate", min: 0.05, max: 1.5, step: 0.01, value: 0.6, unit: "%" },
      { key: "swing", label: "Swing", min: 0, max: 0.75, step: 0.01, value: 0, unit: "%" },
      { key: "steps", label: "Steps before restart", min: 0, max: 32, step: 1, value: 0 },
      { key: "accent", label: "Accent every", min: 0, max: 16, step: 1, value: 0 },
      { key: "velocity", label: "Fixed velocity", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
      { key: "seed", label: "Random seed", min: 0, max: 9999, step: 1, value: 1 },
    ],
  },
  chord: {
    label: "Chord",
    hint: "Turns each note into a chord.",
    params: [
      { key: "shape", label: "Chord", min: 0, max: CHORD_SHAPES.length - 1, step: 1, value: 0, options: CHORD_SHAPES },
      { key: "root", label: "Key (diatonic)", min: 0, max: 11, step: 1, value: 0, options: ROOT_OPTIONS },
      { key: "scale", label: "Scale (diatonic)", min: 0, max: SCALES.length - 1, step: 1, value: 0, options: SCALES.map((s) => s.name) },
      { key: "inversion", label: "Inversion", min: -3, max: 3, step: 1, value: 0 },
      { key: "spread", label: "Spread", min: 0, max: 2, step: 1, value: 0 },
      { key: "strum", label: "Strum", min: 0, max: 0.25, step: 0.001, value: 0, unit: "s" },
      { key: "direction", label: "Strum direction", min: 0, max: 2, step: 1, value: 0, options: ["Up", "Down", "Alternate"] },
      { key: "decay", label: "Velocity fall", min: 0, max: 0.9, step: 0.01, value: 0, unit: "%" },
    ],
  },
  scale: {
    label: "Scale lock",
    hint: "Keeps every note in a key and scale.",
    params: [
      { key: "root", label: "Key", min: 0, max: 11, step: 1, value: 0, options: ROOT_OPTIONS },
      { key: "scale", label: "Scale", min: 0, max: SCALES.length - 1, step: 1, value: 0, options: SCALES.map((s) => s.name) },
      { key: "mode", label: "Out-of-key notes", min: 0, max: 4, step: 1, value: 0, options: ["Nearest", "Up", "Down", "Remove", "White keys play the scale"] },
    ],
  },
  follow: {
    label: "Follow chord track",
    hint: "Moves notes to fit the chord on the chord track at each moment.",
    params: [
      { key: "mode", label: "Fit to", min: 0, max: 4, step: 1, value: 0, options: ["Chord tones", "Chord scale", "Root only (bass)", "Transpose with the root", "Drop other notes"] },
      { key: "key", label: "Original key root", min: 0, max: 11, step: 1, value: 0, options: ROOT_OPTIONS },
    ],
  },
  groove: {
    label: "Groove",
    hint: "Pushes notes and accents toward a groove template.",
    params: [
      { key: "amount", label: "Amount", min: 0, max: 1.5, step: 0.01, value: 1, unit: "%" },
      { key: "velocity", label: "Velocity amount", min: 0, max: 1.5, step: 0.01, value: 1, unit: "%" },
      { key: "window", label: "Catch range", min: 0.05, max: 0.5, step: 0.01, value: 0.5, unit: "%" },
    ],
  },
  humanize: {
    label: "Humanize",
    hint: "Small random shifts in timing, velocity and length.",
    params: [
      { key: "timing", label: "Timing", min: 0, max: 0.06, step: 0.001, value: 0.01, unit: "s" },
      { key: "velocity", label: "Velocity", min: 0, max: 0.5, step: 0.01, value: 0.08, unit: "%" },
      { key: "length", label: "Length", min: 0, max: 0.5, step: 0.01, value: 0.05, unit: "%" },
      { key: "seed", label: "Random seed", min: 0, max: 9999, step: 1, value: 1 },
    ],
  },
  velocity: {
    label: "Velocity",
    hint: "Scales, offsets, compresses and limits velocity.",
    params: [
      { key: "gain", label: "Scale", min: 0, max: 2, step: 0.01, value: 1, unit: "%" },
      { key: "offset", label: "Offset", min: -1, max: 1, step: 0.01, value: 0, unit: "%" },
      { key: "compress", label: "Compress", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
      { key: "min", label: "Lowest", min: 0, max: 1, step: 0.01, value: 0.01, unit: "%" },
      { key: "max", label: "Highest", min: 0, max: 1, step: 0.01, value: 1, unit: "%" },
    ],
  },
  transpose: {
    label: "Transpose",
    hint: "Shifts every note.",
    params: [
      { key: "semitones", label: "Semitones", min: -24, max: 24, step: 1, value: 0 },
      { key: "octaves", label: "Octaves", min: -4, max: 4, step: 1, value: 0 },
      { key: "low", label: "Lowest note", min: 0, max: 127, step: 1, value: 0 },
      { key: "high", label: "Highest note", min: 0, max: 127, step: 1, value: 127 },
    ],
  },
  echo: {
    label: "Note echo",
    hint: "Repeats each note on the beat, fading and optionally changing pitch.",
    params: [
      { key: "rate", label: "Time", min: 0, max: RATES.length - 1, step: 1, value: rateIndex("1/8 dotted"), options: rateOptions },
      { key: "repeats", label: "Repeats", min: 1, max: 16, step: 1, value: 3 },
      { key: "feedback", label: "Fade", min: 0.05, max: 1, step: 0.01, value: 0.6, unit: "%" },
      { key: "pitch", label: "Pitch per repeat", min: -12, max: 12, step: 1, value: 0 },
    ],
  },
  random: {
    label: "Random",
    hint: "Chance to drop notes or jump them in pitch or octave.",
    params: [
      { key: "drop", label: "Drop chance", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
      { key: "chance", label: "Pitch chance", min: 0, max: 1, step: 0.01, value: 0.3, unit: "%" },
      { key: "range", label: "Pitch range", min: 0, max: 24, step: 1, value: 5 },
      { key: "octave", label: "Octave jump chance", min: 0, max: 1, step: 0.01, value: 0, unit: "%" },
      { key: "seed", label: "Random seed", min: 0, max: 9999, step: 1, value: 1 },
    ],
  },
  length: {
    label: "Note length",
    hint: "Sets note lengths: fixed, scaled or legato (each note runs to the next).",
    params: [
      { key: "mode", label: "Mode", min: 0, max: 2, step: 1, value: 0, options: ["Scale", "Fixed (beats)", "Legato"] },
      { key: "amount", label: "Amount", min: 0.05, max: 8, step: 0.01, value: 1 },
    ],
  },
};

export const MIDI_FX_TYPES = Object.keys(MIDI_FX) as MidiFxType[];

export function newMidiFx(type: MidiFxType, id: string): MidiFx {
  const params: Record<string, number> = {};
  for (const p of MIDI_FX[type].params) params[p.key] = p.value;
  return { id, type, on: true, params, ...(type === "groove" ? { groove: "swing16-58" } : {}) };
}

export function cleanMidiFx(raw: unknown, id: string): MidiFx | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.type !== "string" || !(r.type in MIDI_FX)) return null;
  const type = r.type as MidiFxType;
  const fx = newMidiFx(type, typeof r.id === "string" && r.id ? r.id.slice(0, 80) : id);
  const params = (r.params && typeof r.params === "object" ? r.params : {}) as Record<string, unknown>;
  for (const p of MIDI_FX[type].params) {
    const v = params[p.key];
    if (typeof v === "number" && Number.isFinite(v)) fx.params[p.key] = clamp(v, p.min, p.max);
  }
  fx.on = r.on !== false;
  if (type === "groove" && typeof r.groove === "string") fx.groove = r.groove.slice(0, 80);
  return fx;
}

/* ---------------- Grooves ---------------- */

export type Groove = {
  id: string;
  name: string;
  /** Grid steps per quarter note. */
  division: number;
  /** Per step in the cycle: how far it sits off the grid, as a fraction of a step. */
  timing: number[];
  /** Per step in the cycle: velocity multiplier. */
  velocity: number[];
};

function swingGroove(division: 2 | 4, percent: number): Groove {
  const late = clamp((percent / 100) * 2 - 1, 0, 0.9);
  const cycle = division === 2 ? 2 : 4;
  return {
    id: `swing${division === 2 ? 8 : 16}-${percent}`,
    name: `Swing ${division === 2 ? "1/8" : "1/16"} ${percent}%`,
    division,
    timing: Array.from({ length: cycle }, (_, i) => (i % 2 ? late : 0)),
    velocity: Array.from({ length: cycle }, (_, i) => (i % 2 ? 0.88 : 1)),
  };
}

export const BUILTIN_GROOVES: Groove[] = [
  ...[54, 58, 62, 66, 71, 75].map((p) => swingGroove(4, p)),
  ...[54, 58, 62, 66, 71, 75].map((p) => swingGroove(2, p)),
  { id: "laidBack", name: "Laid back (behind the beat)", division: 4, timing: [0.06, 0.12, 0.08, 0.14], velocity: [1, 0.8, 0.9, 0.78] },
  { id: "push", name: "Pushed (ahead of the beat)", division: 4, timing: [-0.05, -0.1, -0.06, -0.1], velocity: [1, 0.85, 0.95, 0.8] },
  { id: "shuffle", name: "Triplet shuffle", division: 2, timing: [0, 1 / 3], velocity: [1, 0.75] },
  { id: "drunk", name: "Loose hands", division: 4, timing: [0, 0.18, -0.06, 0.24, 0.03, 0.15, -0.04, 0.27], velocity: [1, 0.7, 0.85, 0.66, 0.95, 0.72, 0.82, 0.62] },
  { id: "accent", name: "Accents only (no timing)", division: 4, timing: [0, 0, 0, 0], velocity: [1.12, 0.72, 0.9, 0.7] },
  { id: "samba", name: "Samba", division: 4, timing: [0, 0.08, 0.04, 0.12], velocity: [1.1, 0.7, 0.9, 1] },
];

export const grooveById = (id: string | undefined, session: { grooves?: Groove[] }) =>
  BUILTIN_GROOVES.find((g) => g.id === id) ?? session.grooves?.find((g) => g.id === id);

type Tempo = { tempo: number; meter: [number, number]; tempoMap?: TempoChange[] };

/** Measures a groove from note (or onset) times: how far each step of a bar-long cycle sits off the grid, and its accent. */
export function extractGroove(hits: { time: number; velocity: number }[], map: Tempo, id: string, name: string, division = 4): Groove {
  const cycle = Math.max(1, Math.round(division * ((map.meter[0] * 4) / map.meter[1])));
  const dev = new Array(cycle).fill(0), count = new Array(cycle).fill(0), vel = new Array(cycle).fill(0);
  let mean = 0;
  for (const h of hits) {
    const q = quartersAt(map, h.time) * division;
    const i = Math.round(q);
    const slot = ((i % cycle) + cycle) % cycle;
    dev[slot] += q - i;
    vel[slot] += h.velocity;
    count[slot]++;
    mean += h.velocity;
  }
  mean = hits.length ? mean / hits.length : 1;
  return {
    id,
    name,
    division,
    timing: dev.map((d, i) => (count[i] ? Math.round((d / count[i]) * 1000) / 1000 : 0)),
    velocity: vel.map((v, i) => (count[i] && mean > 0 ? Math.round(clamp(v / count[i] / mean, 0.2, 2) * 100) / 100 : 1)),
  };
}

export function cleanGroove(raw: unknown): Groove | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  const nums = (v: unknown, lo: number, hi: number) => (Array.isArray(v) ? v.slice(0, 128).map((x) => (typeof x === "number" && Number.isFinite(x) ? clamp(x, lo, hi) : 0)) : []);
  const timing = nums(g.timing, -0.5, 0.95);
  if (typeof g.id !== "string" || !g.id || !timing.length) return null;
  const velocity = nums(g.velocity, 0, 2);
  return {
    id: g.id.slice(0, 80),
    name: typeof g.name === "string" && g.name ? g.name.slice(0, 80) : "Groove",
    division: [1, 2, 3, 4, 6, 8].includes(g.division as number) ? (g.division as number) : 4,
    timing,
    velocity: timing.map((_, i) => (velocity[i] ? velocity[i] : 1)),
  };
}

/** Moves note starts (and accents) toward a groove. */
export function applyGroove<T extends { start: number; velocity: number }>(notes: T[], groove: Groove, map: Tempo, amount = 1, velocityAmount = 1, window = 0.5): T[] {
  const n = groove.timing.length;
  return notes.map((note) => {
    const q = quartersAt(map, note.start) * groove.division;
    const i = Math.round(q);
    if (Math.abs(q - i) > window) return note;
    const slot = ((i % n) + n) % n;
    const target = i + groove.timing[slot];
    const start = Math.max(0, timeAtQuarters(map, (q + (target - q) * clamp(amount, 0, 1.5)) / groove.division));
    const velocity = clamp(note.velocity * (1 + ((groove.velocity[slot] ?? 1) - 1) * velocityAmount), 0.01, 1);
    return { ...note, start, velocity };
  });
}

/* ---------------- Chord track ---------------- */

export type ChordEvent = { id: string; time: number; root: number; quality: string; bass?: number };

export const sortChords = (chords: ChordEvent[]) => [...chords].sort((a, b) => a.time - b.time);

export function chordAt(chords: ChordEvent[] | undefined, time: number): ChordEvent | undefined {
  let found: ChordEvent | undefined;
  for (const c of chords ?? []) if (c.time <= time + 1e-6 && (!found || c.time >= found.time)) found = c;
  return found;
}

export function cleanChord(raw: unknown, id: string): ChordEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.time !== "number" || !Number.isFinite(c.time)) return null;
  return {
    id: typeof c.id === "string" && c.id ? c.id.slice(0, 80) : id,
    time: clamp(c.time, 0, 4 * 3600),
    root: Math.round(clamp(typeof c.root === "number" ? c.root : 0, 0, 11)),
    quality: typeof c.quality === "string" && CHORDS.some((x) => x.id === c.quality) ? c.quality : "maj",
    ...(typeof c.bass === "number" && Number.isFinite(c.bass) ? { bass: Math.round(clamp(c.bass, 0, 11)) } : {}),
  };
}

/** Chord events for a progression from a bar, one chord per bar (or per `bars`). */
export function progressionChords(progressionId: string, key: number, barStart: (bar: number) => number, firstBar: number, newId: () => string): ChordEvent[] {
  const prog = PROGRESSIONS.find((p) => p.id === progressionId) ?? PROGRESSIONS[0];
  const steps = scaleSteps(prog.scale);
  const out: ChordEvent[] = [];
  let bar = firstBar;
  for (const c of prog.chords) {
    out.push({ id: newId(), time: barStart(bar), root: (key + steps[c.degree % steps.length]) % 12, quality: c.quality });
    bar += c.bars ?? 1;
  }
  return out;
}

/** Names the chords a clip's notes make, one per window (in seconds), merging repeats. */
export function chordsFromNotes(notes: TimedNote[], windows: number[], newId: () => string): ChordEvent[] {
  const out: ChordEvent[] = [];
  for (let i = 0; i < windows.length; i++) {
    const from = windows[i], to = windows[i + 1] ?? Infinity;
    const sounding = notes.filter((n) => n.start < to - 1e-6 && n.start + n.length > from + 1e-6).map((n) => n.pitch);
    const found = detectChord(sounding);
    if (!found) continue;
    const last = out[out.length - 1];
    if (last && last.root === found.root && last.quality === found.quality) continue;
    out.push({ id: newId(), time: from, root: found.root, quality: found.quality, ...(found.bass !== found.root ? { bass: found.bass } : {}) });
  }
  return out;
}

export type ChordVoicing = "block" | "bass" | "arpeggio" | "pad" | "stabs";
export const CHORD_VOICINGS: { id: ChordVoicing; label: string }[] = [
  { id: "block", label: "Block chords" },
  { id: "pad", label: "Pad (held, close voicing)" },
  { id: "stabs", label: "Stabs on the beat" },
  { id: "arpeggio", label: "Arpeggio (eighths)" },
  { id: "bass", label: "Bass line (root, eighths)" },
];

/** Notes that play the chord track from `from` to `to`, for a new MIDI clip (times from `from`). */
export function chordTrackNotes(chords: ChordEvent[], from: number, to: number, voicing: ChordVoicing, map: Tempo, octave = 4): { pitch: number; velocity: number; time: number; length: number }[] {
  const sorted = sortChords(chords).filter((c) => c.time < to);
  const out: { pitch: number; velocity: number; time: number; length: number }[] = [];
  sorted.forEach((c, i) => {
    const start = Math.max(from, c.time);
    const end = Math.min(to, sorted[i + 1]?.time ?? to);
    if (end <= start + 1e-3) return;
    const base = 12 * (octave + 1) + c.root;
    const chord = chordTones(c.quality).map((t) => base + t);
    const bassPitch = 12 * (octave - 1) + (c.bass ?? c.root);
    const at = (q: number) => timeAtQuarters(map, q);
    const q0 = quartersAt(map, start), q1 = quartersAt(map, end);
    const add = (pitch: number, s: number, e: number, v = 0.75) => out.push({ pitch, velocity: v, time: s - from, length: Math.max(0.02, e - s) });
    if (voicing === "block" || voicing === "pad") {
      const notes = voicing === "pad" ? voice(chord, 0, 0) : [bassPitch + 12, ...chord];
      for (const p of notes) add(p, start, end - 0.01, voicing === "pad" ? 0.6 : 0.78);
    } else if (voicing === "stabs") {
      for (let q = Math.ceil(q0 - 1e-6); q < q1 - 1e-6; q++) for (const p of chord) add(p, at(q), Math.min(end, at(q + 0.25)), 0.8);
    } else if (voicing === "arpeggio") {
      const seq = [...chord, chord[0] + 12, ...chord.slice(1).reverse()];
      let k = 0;
      for (let q = Math.ceil(q0 * 2 - 1e-6) / 2; q < q1 - 1e-6; q += 0.5) add(seq[k++ % seq.length], at(q), Math.min(end, at(q + 0.45)), 0.7);
    } else {
      let k = 0;
      for (let q = Math.ceil(q0 * 2 - 1e-6) / 2; q < q1 - 1e-6; q += 0.5) add(bassPitch + (k++ % 4 === 3 ? 7 : 0), at(q), Math.min(end, at(q + 0.4)), k % 2 ? 0.85 : 0.65);
    }
  });
  return out;
}

/* ---------------- Running the effects ---------------- */

export type FxContext = Tempo & { chords?: ChordEvent[]; grooves?: Groove[] };

const MAX_FX_NOTES = 200_000;

function arpOrder(held: TimedNote[], mode: number, octaves: number, step: number, seed: number, walk: { pos: number }): TimedNote[] {
  const byPitch = [...held].sort((a, b) => a.pitch - b.pitch);
  const expanded: TimedNote[] = [];
  for (let o = 0; o < octaves; o++) for (const n of byPitch) expanded.push({ ...n, pitch: n.pitch + 12 * o });
  const byStart = [...held].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const playedOrder: TimedNote[] = [];
  for (let o = 0; o < octaves; o++) for (const n of byStart) playedOrder.push({ ...n, pitch: n.pitch + 12 * o });
  const len = expanded.length;
  if (!len) return [];
  const pick = (i: number) => [expanded[((i % len) + len) % len]];
  switch (mode) {
    case 0: return pick(step);
    case 1: return pick(len - 1 - (step % len));
    case 2: case 3: {
      const cycle = Math.max(1, len * 2 - 2);
      const i = step % cycle;
      const up = i < len ? i : cycle - i;
      return pick(mode === 2 ? up : len - 1 - up);
    }
    case 4: {
      const i = step % (len * 2);
      return pick(i < len ? i : len * 2 - 1 - i);
    }
    case 5: return [playedOrder[step % playedOrder.length]];
    case 6: return pick(Math.floor(hash01(seed, step, 3) * len));
    case 7: {
      walk.pos = clamp(walk.pos + (hash01(seed, step, 5) < 0.5 ? -1 : 1), 0, len - 1);
      return pick(walk.pos);
    }
    case 8: return expanded;
    case 9: case 10: {
      const order: number[] = [];
      for (let a = 0, b = len - 1; a <= b; a++, b--) {
        order.push(a);
        if (b !== a) order.push(b);
      }
      if (mode === 10) order.reverse();
      return pick(order[step % order.length]);
    }
    case 11: return step % 2 === 0 ? pick(0) : pick(1 + ((Math.floor(step / 2)) % Math.max(1, len - 1)));
    case 12: return step % 2 === 0 ? pick(len - 1) : pick((Math.floor(step / 2)) % Math.max(1, len - 1));
    default: return pick(step);
  }
}

function runArp(notes: TimedNote[], p: Record<string, number>, ctx: FxContext): TimedNote[] {
  if (!notes.length) return notes;
  const rateQ = RATES[Math.round(p.rate)]?.quarters ?? 0.25;
  const first = Math.min(...notes.map((n) => n.start));
  const last = Math.max(...notes.map((n) => n.start + n.length));
  const tol = 0.03;
  const out: TimedNote[] = [];
  let k = Math.floor(quartersAt(ctx, Math.max(0, first - tol)) / rateQ);
  const endQ = quartersAt(ctx, last);
  let count = 0;
  let wasEmpty = true;
  const walk = { pos: 0 };
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  for (; k * rateQ < endQ && out.length < MAX_FX_NOTES; k++) {
    const swung = k % 2 === 1 ? (p.swing ?? 0) : 0;
    const t = timeAtQuarters(ctx, (k + swung) * rateQ);
    const held = sorted.filter((n) => n.start <= t + tol && n.start + n.length > t + tol);
    if (!held.length) {
      wasEmpty = true;
      continue;
    }
    if (wasEmpty) {
      count = 0;
      walk.pos = 0;
    }
    wasEmpty = false;
    const step = p.steps > 0 ? count % p.steps : count;
    const len = Math.max(0.01, (timeAtQuarters(ctx, (k + 1) * rateQ) - timeAtQuarters(ctx, k * rateQ)) * (p.gate ?? 0.6));
    const accent = p.accent > 0 && count % p.accent === 0;
    for (const n of arpOrder(held, Math.round(p.mode), Math.round(p.octaves || 1), step, p.seed ?? 1, walk)) {
      const base = p.velocity > 0 ? p.velocity : n.velocity;
      out.push({ pitch: clamp(n.pitch, 0, 127), velocity: clamp(accent ? base * 1.25 : p.accent > 0 ? base * 0.85 : base, 0.01, 1), start: Math.max(0, t), length: len });
    }
    count++;
  }
  return out;
}

function chordNotes(n: TimedNote, p: Record<string, number>, index: number): TimedNote[] {
  const shape = Math.round(p.shape);
  let pitches: number[];
  if (shape >= CHORDS.length) {
    const scale = SCALES[Math.round(p.scale)]?.id ?? "major";
    pitches = diatonicChord(n.pitch, Math.round(p.root), scale, 3 + (shape - CHORDS.length));
  } else pitches = CHORDS[shape].tones.map((t) => n.pitch + t);
  pitches = voice(pitches, Math.round(p.inversion), Math.round(p.spread));
  const dir = Math.round(p.direction);
  const order = dir === 1 || (dir === 2 && index % 2 === 1) ? [...pitches].reverse() : pitches;
  return order.map((pitch, i) => ({
    pitch: clamp(pitch, 0, 127),
    velocity: clamp(n.velocity * (1 - (p.decay ?? 0) * (i / Math.max(1, order.length - 1))), 0.01, 1),
    start: n.start + i * (p.strum ?? 0),
    length: Math.max(0.01, n.length - i * (p.strum ?? 0)),
  }));
}

function followNote(n: TimedNote, p: Record<string, number>, chords: ChordEvent[] | undefined): TimedNote | null {
  const c = chordAt(chords, n.start);
  if (!c) return n;
  const mode = Math.round(p.mode);
  const tones = new Set(chordTones(c.quality).map((t) => (t + c.root) % 12));
  if (mode === 0) return { ...n, pitch: fitPitch(n.pitch, tones) ?? n.pitch };
  if (mode === 1) {
    const minorish = ["min", "m7", "m9", "m11", "m6", "madd9", "dim", "m7b5", "dim7", "mMaj7"].includes(c.quality);
    const classes = scaleClasses(c.root, minorish ? "dorian" : c.quality === "7" || c.quality === "9" || c.quality === "13" ? "mixolydian" : "major");
    for (const t of tones) classes.add(t);
    return { ...n, pitch: fitPitch(n.pitch, classes) ?? n.pitch };
  }
  if (mode === 2) {
    const root = c.bass ?? c.root;
    const octave = Math.floor(n.pitch / 12);
    let pitch = octave * 12 + root;
    if (pitch - n.pitch > 6) pitch -= 12;
    if (n.pitch - pitch > 6) pitch += 12;
    return { ...n, pitch };
  }
  if (mode === 3) {
    let shift = (((c.root - Math.round(p.key ?? 0)) % 12) + 12) % 12;
    if (shift > 6) shift -= 12;
    return { ...n, pitch: n.pitch + shift };
  }
  return tones.has(((n.pitch % 12) + 12) % 12) ? n : null;
}

/** Runs a track's MIDI effects over its notes, in order. */
export function runMidiFx(notes: TimedNote[], chain: MidiFx[] | undefined, ctx: FxContext): TimedNote[] {
  let out = notes;
  for (const fx of chain ?? []) {
    if (!fx.on) continue;
    const p = fx.params;
    switch (fx.type) {
      case "arp":
        out = runArp(out, p, ctx);
        break;
      case "chord":
        out = out.flatMap((n, i) => chordNotes(n, p, i));
        break;
      case "scale": {
        const scale = SCALES[Math.round(p.scale)]?.id ?? "major";
        const mode = Math.round(p.mode);
        if (mode === 4) out = out.flatMap((n) => { const pitch = whiteKeyToScale(n.pitch, Math.round(p.root), scale); return pitch === null ? [] : [{ ...n, pitch }]; });
        else {
          const classes = scaleClasses(Math.round(p.root), scale);
          const how = (["nearest", "up", "down", "remove"] as const)[mode] ?? "nearest";
          out = out.flatMap((n) => { const pitch = fitPitch(n.pitch, classes, how); return pitch === null ? [] : [{ ...n, pitch }]; });
        }
        break;
      }
      case "follow":
        out = out.flatMap((n) => { const f = followNote(n, p, ctx.chords); return f ? [f] : []; });
        break;
      case "groove": {
        const g = grooveById(fx.groove, ctx);
        if (g) out = applyGroove(out, g, ctx, p.amount, p.velocity, p.window);
        break;
      }
      case "humanize":
        out = out.map((n, i) => {
          const seed = Math.round(p.seed ?? 1);
          const r = (salt: number) => hash01(seed, i, n.pitch, Math.round(n.start * 1000), salt) * 2 - 1;
          return {
            ...n,
            start: Math.max(0, n.start + r(1) * (p.timing ?? 0)),
            velocity: clamp(n.velocity + r(2) * (p.velocity ?? 0), 0.01, 1),
            length: Math.max(0.01, n.length * (1 + r(3) * (p.length ?? 0))),
          };
        });
        break;
      case "velocity":
        out = out.map((n) => {
          let v = n.velocity * (p.gain ?? 1) + (p.offset ?? 0);
          v = v + (0.65 - v) * (p.compress ?? 0);
          return { ...n, velocity: clamp(v, Math.min(p.min ?? 0, p.max ?? 1), Math.max(p.min ?? 0, p.max ?? 1)) || 0.01 };
        });
        break;
      case "transpose":
        out = out.flatMap((n) => {
          const pitch = n.pitch + Math.round(p.semitones ?? 0) + 12 * Math.round(p.octaves ?? 0);
          if (pitch < 0 || pitch > 127) return [];
          return pitch >= (p.low ?? 0) && pitch <= (p.high ?? 127) ? [{ ...n, pitch }] : [n];
        });
        break;
      case "echo": {
        const rateQ = RATES[Math.round(p.rate)]?.quarters ?? 0.75;
        out = out.flatMap((n) => {
          const list = [n];
          const q = quartersAt(ctx, n.start);
          for (let r = 1; r <= Math.round(p.repeats ?? 3); r++) {
            const velocity = n.velocity * (p.feedback ?? 0.6) ** r;
            const pitch = n.pitch + r * Math.round(p.pitch ?? 0);
            if (velocity < 0.02 || pitch < 0 || pitch > 127) break;
            list.push({ pitch, velocity, start: timeAtQuarters(ctx, q + r * rateQ), length: n.length });
          }
          return list;
        });
        break;
      }
      case "random":
        out = out.flatMap((n, i) => {
          const seed = Math.round(p.seed ?? 1);
          const key = Math.round(n.start * 1000);
          if (hash01(seed, i, key, 1) < (p.drop ?? 0)) return [];
          let pitch = n.pitch;
          if (hash01(seed, i, key, 2) < (p.chance ?? 0)) pitch += Math.round((hash01(seed, i, key, 3) * 2 - 1) * (p.range ?? 0));
          if (hash01(seed, i, key, 4) < (p.octave ?? 0)) pitch += hash01(seed, i, key, 5) < 0.5 ? -12 : 12;
          return [{ ...n, pitch: clamp(pitch, 0, 127) }];
        });
        break;
      case "length": {
        const mode = Math.round(p.mode);
        if (mode === 0) out = out.map((n) => ({ ...n, length: Math.max(0.01, n.length * (p.amount ?? 1)) }));
        else if (mode === 1) out = out.map((n) => ({ ...n, length: Math.max(0.01, timeAtQuarters(ctx, quartersAt(ctx, n.start) + (p.amount ?? 1)) - n.start) }));
        else {
          const sorted = [...out].sort((a, b) => a.start - b.start);
          out = sorted.map((n, i) => {
            const next = sorted.slice(i + 1).find((x) => x.start > n.start + 1e-4);
            return next ? { ...n, length: Math.max(0.01, next.start - n.start) } : n;
          });
        }
        break;
      }
    }
    if (out.length > MAX_FX_NOTES) out = out.slice(0, MAX_FX_NOTES);
  }
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** True when the chain needs to see whole notes over time (so live input goes through the live arpeggiator). */
export const needsTimeline = (chain: MidiFx[] | undefined) => !!chain?.some((fx) => fx.on && (fx.type === "arp" || fx.type === "echo" || fx.type === "length"));

/** Effects that can change a single live key press right away (no arpeggiator, echo or legato). */
export function liveNotes(pitch: number, velocity: number, at: number, chain: MidiFx[] | undefined, ctx: FxContext): TimedNote[] {
  const live = (chain ?? []).filter((fx) => fx.on && fx.type !== "arp" && fx.type !== "echo" && fx.type !== "length" && fx.type !== "groove");
  return runMidiFx([{ pitch, velocity, start: at, length: 1 }], live, ctx);
}

/** One step of the live arpeggiator: the notes to play for `held` keys at step `step`. */
export function liveArpStep(held: { pitch: number; velocity: number; order: number }[], fx: MidiFx, step: number, walk: { pos: number }): { pitch: number; velocity: number }[] {
  const notes = held.map((h) => ({ pitch: h.pitch, velocity: h.velocity, start: h.order, length: 1 }));
  const p = fx.params;
  const s = p.steps > 0 ? step % p.steps : step;
  return arpOrder(notes, Math.round(p.mode), Math.round(p.octaves || 1), s, p.seed ?? 1, walk).map((n) => {
    const accent = p.accent > 0 && step % p.accent === 0;
    const base = p.velocity > 0 ? p.velocity : n.velocity;
    return { pitch: clamp(n.pitch, 0, 127), velocity: clamp(accent ? base * 1.25 : p.accent > 0 ? base * 0.85 : base, 0.01, 1) };
  });
}

/**
 * The notes a MIDI clip really plays, step pattern and the track's MIDI
 * effects included, in seconds from the clip's start: for MIDI file export and
 * instrument-plugin renders.
 */
export function playedClipNotes(
  session: FxContext,
  track: { midiFx?: MidiFx[] },
  clip: Pick<Clip, "start" | "offset" | "length" | "notes" | "pattern" | "gain" | "envelope">,
): Note[] {
  const notes = runMidiFx(clipNotes(clip as Clip, session), track.midiFx, session);
  const out: Note[] = [];
  for (const n of notes) {
    const time = n.start - clip.start;
    if (time < -1e-9 || time >= clip.length) continue;
    out.push({ pitch: n.pitch, velocity: n.velocity, time: Math.max(0, time), length: Math.max(0.01, Math.min(n.length, clip.length - time)) });
  }
  return out;
}
