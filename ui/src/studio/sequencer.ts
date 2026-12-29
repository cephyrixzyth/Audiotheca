/**
 * Step sequencing for MIDI clips: a drum grid (or melodic step lane) that
 * lives on the clip and turns into notes when the clip plays, so it can be
 * edited at any time.
 *
 * Each row is one pitch with its own number of steps (rows of different
 * lengths make polymeters). A step carries velocity, probability, a trig
 * condition, ratchets, a nudge off the grid, a gate length and a pitch
 * offset. Randomness is seeded from the pattern's seed, the pass through the
 * pattern, the row and the step, so a bounce plays exactly what was heard.
 */
import type { Clip, Note } from "./model";
import { clamp, quartersAt, timeAtQuarters } from "./model";
import type { TempoChange } from "./model";

/** When a step plays, beyond its probability. */
export type TrigCondition =
  | ""
  /** Pass A of every B passes, as "2:4". */
  | `${number}:${number}`
  | "first"
  | "notFirst"
  /** Only when the step before it in the row played. */
  | "prev"
  | "notPrev";

export type Step = {
  /** Velocity 0..1; 0 is an empty step. */
  v: number;
  /** Probability 0..1 (1 when unset). */
  p?: number;
  /** Notes squeezed into the step, 1..8. */
  r?: number;
  /** Velocity change across ratchets, -1 (fade out) .. 1 (fade in). */
  rv?: number;
  /** Nudge off the grid, as a fraction of a step, -0.5..0.5. */
  n?: number;
  /** Note length in steps, 0.05..16 (longer than 1 ties into later steps). */
  g?: number;
  /** Semitones added to the row's pitch, -24..24 (melodic lanes). */
  t?: number;
  c?: TrigCondition;
};

export type StepRow = {
  id: string;
  pitch: number;
  name?: string;
  steps: Step[];
  mute?: boolean;
  solo?: boolean;
};

export type StepPattern = {
  /** Steps per quarter note: 4 is sixteenths, 3 and 6 are triplets. */
  division: number;
  /** Swing 0..0.75: how far every second step is pushed toward the next one. */
  swing: number;
  /** Seed for probabilities. */
  seed: number;
  rows: StepRow[];
};

export const DIVISIONS = [
  { value: 1, label: "1/4" },
  { value: 2, label: "1/8" },
  { value: 3, label: "1/8 triplet" },
  { value: 4, label: "1/16" },
  { value: 6, label: "1/16 triplet" },
  { value: 8, label: "1/32" },
];
export const MAX_STEPS = 64;
export const MAX_ROWS = 32;
export const MAX_PATTERN_NOTES = 100_000;

export const CONDITIONS: { id: TrigCondition; label: string }[] = [
  { id: "", label: "Always" },
  { id: "first", label: "First pass" },
  { id: "notFirst", label: "Not first pass" },
  { id: "prev", label: "If previous step played" },
  { id: "notPrev", label: "If previous step did not play" },
  ...[2, 3, 4, 8].flatMap((b) => Array.from({ length: b }, (_, a) => ({ id: `${a + 1}:${b}` as TrigCondition, label: `Pass ${a + 1} of ${b}` }))),
];

export const emptyStep = (): Step => ({ v: 0 });

/** A General MIDI drum row set for a new drum pattern. */
export const DRUM_ROWS: { pitch: number; name: string }[] = [
  { pitch: 36, name: "Kick" },
  { pitch: 38, name: "Snare" },
  { pitch: 39, name: "Clap" },
  { pitch: 42, name: "Closed hat" },
  { pitch: 46, name: "Open hat" },
  { pitch: 41, name: "Low tom" },
  { pitch: 45, name: "Mid tom" },
  { pitch: 49, name: "Crash" },
];

export function newPattern(kind: "drums" | "melodic", steps = 16, root = 48): StepPattern {
  const rows =
    kind === "drums"
      ? DRUM_ROWS.map((r, i) => ({ id: "row" + i, pitch: r.pitch, name: r.name, steps: Array.from({ length: steps }, emptyStep) }))
      : [{ id: "row0", pitch: root, name: "Notes", steps: Array.from({ length: steps }, emptyStep) }];
  return { division: 4, swing: 0, seed: 1, rows };
}

/** Starter grooves for a drum pattern (16 steps). x is a hit, o a ghost note. */
export const PATTERN_PRESETS: { name: string; rows: Record<number, string> }[] = [
  { name: "Four on the floor", rows: { 36: "x...x...x...x...", 39: "....x.......x...", 42: "..x...x...x...x.", 46: "......x.......x." } },
  { name: "Backbeat", rows: { 36: "x.......x.x.....", 38: "....x.......x...", 42: "x.x.x.x.x.x.x.x." } },
  { name: "Breakbeat", rows: { 36: "x.........x.....", 38: "....x..o.o..x..o", 42: "x.x.x.x.x.x.x.x." } },
  { name: "Trap", rows: { 36: "x......x..x.....", 38: "........x.......", 42: "x.xxx.x.x.xxx.xx" } },
  { name: "Boom bap", rows: { 36: "x..x......x.....", 38: "....x.......x..o", 42: "x.x.x.x.x.x.x.x." } },
  { name: "Two-step", rows: { 36: "x.......x.......", 38: "....x.......x..o", 42: "..x...x...x...x.", 39: "............x..." } },
  { name: "Dembow", rows: { 36: "x...x...x...x...", 38: "...x..x....x..x." } },
  { name: "Bossa", rows: { 36: "x..x....x..x....", 37: "x..x..x...x..x..", 42: "x.x.x.x.x.x.x.x." } },
];

export function applyPreset(pattern: StepPattern, name: string): StepPattern {
  const preset = PATTERN_PRESETS.find((p) => p.name === name);
  if (!preset) return pattern;
  const rows = pattern.rows.map((r) => ({ ...r, steps: r.steps.map(() => emptyStep()) }));
  for (const [pitchText, text] of Object.entries(preset.rows)) {
    const pitch = Number(pitchText);
    let row = rows.find((r) => r.pitch === pitch);
    if (!row && rows.length < MAX_ROWS) {
      row = { id: "row" + Date.now().toString(36) + pitch, pitch, steps: Array.from({ length: 16 }, emptyStep) };
      rows.push(row);
    }
    if (!row) continue;
    row.steps = Array.from({ length: Math.max(row.steps.length, text.length) }, (_, i) => {
      const ch = text[i % text.length];
      return ch === "x" ? { v: 0.85 } : ch === "o" ? { v: 0.35 } : emptyStep();
    });
  }
  return { ...pattern, rows };
}

/** A fast deterministic hash of a few integers to 0..1. */
export function hash01(...values: number[]) {
  let h = 2166136261;
  for (const v of values) {
    h ^= v | 0;
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return (h >>> 0) / 4294967296;
}

function conditionPasses(c: TrigCondition | undefined, pass: number, prevPlayed: boolean) {
  if (!c) return true;
  if (c === "first") return pass === 0;
  if (c === "notFirst") return pass > 0;
  if (c === "prev") return prevPlayed;
  if (c === "notPrev") return !prevPlayed;
  const [a, b] = c.split(":").map(Number);
  return b > 0 ? pass % b === a - 1 : true;
}

type Tempo = { tempo: number; meter: [number, number]; tempoMap?: TempoChange[] };

/**
 * The notes a pattern plays inside a clip window, in seconds from the clip's
 * content origin (like Note.time). The pattern starts at the content origin
 * and loops; tempo changes and ramps move the steps with the beat.
 */
export function patternNotes(pattern: StepPattern, clip: Pick<Clip, "start" | "offset" | "length">, map: Tempo): Note[] {
  const out: Note[] = [];
  const origin = clip.start - clip.offset;
  const q0 = origin >= 0 ? quartersAt(map, origin) : (origin * map.tempo) / 60;
  const end = clip.offset + clip.length;
  const div = clamp(pattern.division || 4, 1, 16);
  const swing = clamp(pattern.swing || 0, 0, 0.75);
  const toContent = (q: number) => (q < 0 ? (q * 60) / map.tempo : timeAtQuarters(map, q)) - origin;
  const audible = pattern.rows.some((r) => r.solo) ? pattern.rows.filter((r) => r.solo) : pattern.rows;
  pattern.rows.forEach((row, rowIndex) => {
    if (row.mute || !audible.includes(row) || !row.steps.length) return;
    const len = row.steps.length;
    let prevPlayed = false;
    for (let k = 0; ; k++) {
      const stepQ = q0 + k / div;
      const at = toContent(stepQ);
      if (at >= end - 1e-9) break;
      const step = row.steps[k % len];
      const pass = Math.floor(k / len);
      if (step.v <= 0) {
        prevPlayed = false;
        continue;
      }
      const chance = step.p ?? 1;
      const roll = chance >= 1 ? 0 : hash01(pattern.seed, pass, rowIndex, k % len);
      const plays: boolean = roll < chance && conditionPasses(step.c, pass, prevPlayed);
      prevPlayed = plays;
      if (!plays) continue;
      const swung = k % 2 === 1 ? swing : 0;
      const startQ = stepQ + (swung + clamp(step.n ?? 0, -0.5, 0.5)) / div;
      const ratchets = Math.round(clamp(step.r ?? 1, 1, 8));
      const gate = clamp(step.g ?? 0.5, 0.05, 16);
      const sub = 1 / div / ratchets;
      for (let r = 0; r < ratchets; r++) {
        const q = startQ + r * sub;
        const time = toContent(q);
        if (time < clip.offset - 1e-9 || time >= end) continue;
        const lengthQ = ratchets > 1 ? sub * Math.min(gate * 2, 0.95) : gate / div;
        const length = Math.max(0.01, toContent(q + lengthQ) - time);
        const ramp = ratchets > 1 ? (step.rv ?? 0) * ((r / (ratchets - 1)) * 2 - 1) : 0;
        out.push({ pitch: clamp(Math.round(row.pitch + (step.t ?? 0)), 0, 127), velocity: clamp(step.v * (1 + ramp * 0.6), 0.01, 1), time, length });
        if (out.length >= MAX_PATTERN_NOTES) return;
      }
    }
  });
  return out.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
}

/** Pattern length in steps (its longest row). */
export const patternLength = (p: StepPattern) => Math.max(1, ...p.rows.map((r) => r.steps.length));

/** Seconds one pass of the pattern takes at a steady tempo. */
export const patternSeconds = (p: StepPattern, tempo: number) => (patternLength(p) / (p.division || 4)) * (60 / tempo);

/** Sets the number of steps in one row, or in every row when row is omitted. */
export function resizePattern(p: StepPattern, steps: number, rowId?: string): StepPattern {
  const n = Math.round(clamp(steps, 1, MAX_STEPS));
  return {
    ...p,
    rows: p.rows.map((r) =>
      rowId && r.id !== rowId ? r : { ...r, steps: Array.from({ length: n }, (_, i) => r.steps[i] ?? (r.steps.length ? { ...r.steps[i % r.steps.length] } : emptyStep())) },
    ),
  };
}

/** Rotates a row's steps left (negative) or right (positive). */
export function shiftRow(p: StepPattern, rowId: string, by: number): StepPattern {
  return {
    ...p,
    rows: p.rows.map((r) => {
      if (r.id !== rowId || !r.steps.length) return r;
      const n = r.steps.length;
      return { ...r, steps: r.steps.map((_, i) => r.steps[(((i - by) % n) + n) % n]) };
    }),
  };
}

/** Euclidean rhythm: `hits` spread as evenly as possible over `steps`, rotated by `rotate`. */
export function euclid(hits: number, steps: number, rotate = 0): boolean[] {
  const h = Math.round(clamp(hits, 0, steps));
  const base = Array.from({ length: steps }, (_, i) => h > 0 && Math.floor((i * h) / steps) !== Math.floor(((i - 1) * h) / steps));
  const r = ((Math.round(rotate) % steps) + steps) % steps;
  return base.map((_, i) => base[(i - r + steps) % steps]);
}

export function fillEuclid(p: StepPattern, rowId: string, hits: number, rotate = 0): StepPattern {
  return {
    ...p,
    rows: p.rows.map((r) => {
      if (r.id !== rowId) return r;
      const on = euclid(Math.min(hits, r.steps.length), r.steps.length, rotate);
      return { ...r, steps: on.map((x, i) => (x ? { ...r.steps[i], v: r.steps[i].v > 0 ? r.steps[i].v : 0.8 } : emptyStep())) };
    }),
  };
}

/** Random hits on a row at a density 0..1, from a seed. */
export function randomRow(p: StepPattern, rowId: string, density: number, seed: number): StepPattern {
  return {
    ...p,
    rows: p.rows.map((r) =>
      r.id !== rowId
        ? r
        : { ...r, steps: r.steps.map((_, i) => (hash01(seed, i, 7) < density ? { v: 0.45 + 0.5 * hash01(seed, i, 11) } : emptyStep())) },
    ),
  };
}

/** Builds a pattern from a clip's notes (each pitch becomes a row), quantized to the division. */
export function patternFromNotes(notes: Note[], clipLength: number, tempo: number, division = 4): StepPattern {
  const stepSeconds = 60 / tempo / division;
  const steps = Math.round(clamp(clipLength / stepSeconds, 1, MAX_STEPS));
  const pitches = [...new Set(notes.map((n) => n.pitch))].sort((a, b) => b - a).slice(0, MAX_ROWS);
  const rows: StepRow[] = pitches.map((pitch, i) => {
    const row: Step[] = Array.from({ length: steps }, emptyStep);
    for (const n of notes) {
      if (n.pitch !== pitch) continue;
      const k = Math.round(n.time / stepSeconds);
      if (k < 0 || k >= steps) continue;
      const nudge = clamp(n.time / stepSeconds - k, -0.5, 0.5);
      row[k] = { v: n.velocity || 0.8, g: clamp(n.length / stepSeconds, 0.05, 16), ...(Math.abs(nudge) > 0.02 ? { n: Math.round(nudge * 100) / 100 } : {}) };
    }
    return { id: "row" + i, pitch, steps: row };
  });
  return { division, swing: 0, seed: 1, rows: rows.length ? rows : newPattern("melodic").rows };
}

/** Checks a pattern read from a file. */
export function cleanPattern(raw: unknown): StepPattern | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const p = raw as Record<string, unknown>;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : d);
  const rows = (Array.isArray(p.rows) ? p.rows : []).slice(0, MAX_ROWS).map((x, i): StepRow => {
    const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const steps = (Array.isArray(r.steps) ? r.steps : []).slice(0, MAX_STEPS).map((y): Step => {
      const s = (y && typeof y === "object" ? y : {}) as Record<string, unknown>;
      const step: Step = { v: num(s.v, 0, 1, 0) };
      if (s.p !== undefined) step.p = num(s.p, 0, 1, 1);
      if (s.r !== undefined) step.r = Math.round(num(s.r, 1, 8, 1));
      if (s.rv !== undefined) step.rv = num(s.rv, -1, 1, 0);
      if (s.n !== undefined) step.n = num(s.n, -0.5, 0.5, 0);
      if (s.g !== undefined) step.g = num(s.g, 0.05, 16, 0.5);
      if (s.t !== undefined) step.t = Math.round(num(s.t, -24, 24, 0));
      if (typeof s.c === "string" && CONDITIONS.some((c) => c.id === s.c)) step.c = s.c as TrigCondition;
      return step;
    });
    return {
      id: typeof r.id === "string" && r.id ? r.id.slice(0, 40) : "row" + i,
      pitch: Math.round(num(r.pitch, 0, 127, 36)),
      ...(typeof r.name === "string" && r.name ? { name: r.name.slice(0, 40) } : {}),
      steps: steps.length ? steps : Array.from({ length: 16 }, emptyStep),
      ...(r.mute === true ? { mute: true } : {}),
      ...(r.solo === true ? { solo: true } : {}),
    };
  });
  if (!rows.length) return undefined;
  const division = DIVISIONS.some((d) => d.value === p.division) ? (p.division as number) : 4;
  return { division, swing: num(p.swing, 0, 0.75, 0), seed: Math.round(num(p.seed, 0, 2 ** 31, 1)), rows };
}
