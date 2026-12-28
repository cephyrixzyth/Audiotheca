/**
 * The effect builder: one insert made of parallel lanes of built-in effects,
 * with LFO modulators on any of their controls and four macro knobs that
 * each move several controls at once. Pure data; dsp.ts builds the audio.
 */
import { EFFECTS, clampParam, defaultEffect } from "./effects";
import type { Effect, EffectType } from "./effects";

export const MAX_GRAPH_LANES = 4;
export const MAX_LANE_EFFECTS = 6;
export const MAX_GRAPH_MODS = 8;
export const GRAPH_MACROS = 4;
export const MAX_MACRO_TARGETS = 4;
export const MOD_SHAPES = ["Sine", "Triangle", "Square", "Saw", "Random steps"] as const;

/** Where a modulator or macro points: lane, slot in the lane, and the control's key. */
export type GraphTarget = { lane: number; slot: number; param: string };
export type GraphMod = GraphTarget & { shape: number; rate: number; depth: number };
export type GraphMacroTarget = GraphTarget & { min: number; max: number };
export type GraphLane = { effects: Effect[]; level: number; pan: number; mute: boolean };
export type EffectGraph = {
  lanes: GraphLane[];
  mods: GraphMod[];
  macros: { name: string; targets: GraphMacroTarget[] }[];
};

const clamp = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback);

export const emptyLane = (): GraphLane => ({ effects: [], level: 0, pan: 0, mute: false });

export function defaultGraph(): EffectGraph {
  return { lanes: [emptyLane()], mods: [], macros: Array.from({ length: GRAPH_MACROS }, (_, i) => ({ name: `Macro ${i + 1}`, targets: [] })) };
}

/** The effect a target points at, if it is still there. */
export const targetEffect = (g: EffectGraph, t: GraphTarget) => g.lanes[t.lane]?.effects[t.slot];

/** Controls an LFO can move: any automatable, continuous control of the effect. */
export const modulatable = (e: Effect | undefined) => (e ? EFFECTS[e.type].params.filter((p) => p.automatable !== false && !p.choices) : []);
/** Controls a macro can set: any continuous control (ones that rebuild a curve or buffer follow the knob when it stops). */
export const macroable = (e: Effect | undefined) => (e ? EFFECTS[e.type].params.filter((p) => !p.choices) : []);

const okTarget = (g: EffectGraph, t: GraphTarget) => modulatable(targetEffect(g, t)).some((p) => p.key === t.param);
const okMacro = (g: EffectGraph, t: GraphTarget) => macroable(targetEffect(g, t)).some((p) => p.key === t.param);

/** Checks and clamps a graph from storage or a file. Unknown parts are dropped, never trusted. */
export function cleanGraph(raw: unknown, newId: () => string): EffectGraph {
  const g = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const lanes: GraphLane[] = (Array.isArray(g.lanes) ? g.lanes : []).slice(0, MAX_GRAPH_LANES).map((l) => {
    const lane = (l && typeof l === "object" ? l : {}) as Record<string, unknown>;
    const effects = (Array.isArray(lane.effects) ? lane.effects : [])
      .filter((e): e is { type: EffectType; bypass?: unknown; params?: Record<string, unknown>; id?: unknown } =>
        !!e && typeof e === "object" && (e as { type?: string }).type! in EFFECTS && (e as { type?: string }).type !== "graph")
      .slice(0, MAX_LANE_EFFECTS)
      .map((e) => {
        const params: Record<string, number> = {};
        for (const spec of EFFECTS[e.type].params) params[spec.key] = clampParam(e.type, spec.key, Number(e.params?.[spec.key] ?? spec.value));
        return { id: typeof e.id === "string" && e.id.length <= 80 ? e.id : newId(), type: e.type, bypass: e.bypass === true, params };
      });
    return { effects, level: clamp(lane.level, -60, 12, 0), pan: clamp(lane.pan, -1, 1, 0), mute: lane.mute === true };
  });
  if (!lanes.length) lanes.push(emptyLane());
  const out: EffectGraph = { lanes, mods: [], macros: [] };
  const target = (t: Record<string, unknown>): GraphTarget => ({
    lane: Math.round(clamp(t.lane, 0, MAX_GRAPH_LANES - 1, 0)),
    slot: Math.round(clamp(t.slot, 0, MAX_LANE_EFFECTS - 1, 0)),
    param: typeof t.param === "string" ? t.param.slice(0, 40) : "",
  });
  out.mods = (Array.isArray(g.mods) ? g.mods : [])
    .slice(0, MAX_GRAPH_MODS)
    .map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>) : {}))
    .map((m) => ({ ...target(m), shape: Math.round(clamp(m.shape, 0, MOD_SHAPES.length - 1, 0)), rate: clamp(m.rate, 0.01, 40, 1), depth: clamp(m.depth, 0, 1, 0.5) }))
    .filter((m) => okTarget(out, m));
  const macros = Array.isArray(g.macros) ? g.macros : [];
  out.macros = Array.from({ length: GRAPH_MACROS }, (_, i) => {
    const m = (macros[i] && typeof macros[i] === "object" ? macros[i] : {}) as Record<string, unknown>;
    const targets = (Array.isArray(m.targets) ? m.targets : [])
      .slice(0, MAX_MACRO_TARGETS)
      .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : {}))
      .map((t) => {
        const base = target(t);
        const spec = macroable(targetEffect(out, base)).find((p) => p.key === base.param);
        return spec ? { ...base, min: clamp(t.min, spec.min, spec.max, spec.min), max: clamp(t.max, spec.min, spec.max, spec.max) } : null;
      })
      .filter((t): t is GraphMacroTarget => !!t);
    return { name: typeof m.name === "string" && m.name.trim() ? m.name.trim().slice(0, 24) : `Macro ${i + 1}`, targets };
  });
  return out;
}

/** Drops modulators and macro links that point at an effect or control that is gone. */
export function pruneGraph(g: EffectGraph): EffectGraph {
  return {
    ...g,
    mods: g.mods.filter((m) => okTarget(g, m)),
    macros: g.macros.map((m) => ({ ...m, targets: m.targets.filter((t) => okMacro(g, t)) })),
  };
}

/** Removes the effect at `slot` of `lane`, moving later targets down so they keep pointing at the same effect. */
export function removeFromLane(g: EffectGraph, lane: number, slot: number): EffectGraph {
  const lanes = g.lanes.map((l, i) => (i === lane ? { ...l, effects: l.effects.filter((_, j) => j !== slot) } : l));
  const move = <T extends GraphTarget>(t: T): T | null => (t.lane !== lane ? t : t.slot === slot ? null : t.slot > slot ? { ...t, slot: t.slot - 1 } : t);
  return {
    lanes,
    mods: g.mods.map(move).filter((m): m is GraphMod => !!m),
    macros: g.macros.map((m) => ({ ...m, targets: m.targets.map(move).filter((t): t is GraphMacroTarget => !!t) })),
  };
}

/** Removes a whole lane, renumbering targets in the lanes after it. */
export function removeLane(g: EffectGraph, lane: number): EffectGraph {
  const move = <T extends GraphTarget>(t: T): T | null => (t.lane === lane ? null : t.lane > lane ? { ...t, lane: t.lane - 1 } : t);
  const lanes = g.lanes.filter((_, i) => i !== lane);
  return {
    lanes: lanes.length ? lanes : [emptyLane()],
    mods: g.mods.map(move).filter((m): m is GraphMod => !!m),
    macros: g.macros.map((m) => ({ ...m, targets: m.targets.map(move).filter((t): t is GraphMacroTarget => !!t) })),
  };
}

const fx = (type: EffectType, params: Record<string, number> = {}, n = 0): Effect => {
  const e = defaultEffect(type, `${type}-${n}`);
  for (const [k, v] of Object.entries(params)) e.params[k] = clampParam(type, k, v);
  return e;
};
const macros = (...list: { name: string; targets: GraphMacroTarget[] }[]) =>
  Array.from({ length: GRAPH_MACROS }, (_, i) => list[i] ?? { name: `Macro ${i + 1}`, targets: [] });

export type GraphPreset = { name: string; about: string; graph: EffectGraph };
let presets: GraphPreset[] | null = null;

/** Starting points for the builder (built on first use, after the effect catalog has loaded). */
export const graphPresets = (): GraphPreset[] => (presets ??= buildPresets());

const buildPresets = (): GraphPreset[] => [
  {
    name: "Parallel crush",
    about: "The clean signal with a crushed, saturated copy blended underneath.",
    graph: {
      lanes: [
        { effects: [], level: 0, pan: 0, mute: false },
        { effects: [fx("lofi", { bits: 6, tone: 6000, mix: 1 }), fx("saturation", { drive: 18, output: -10, mix: 1 }, 1)], level: -8, pan: 0, mute: false },
      ],
      mods: [],
      macros: macros({ name: "Grit", targets: [{ lane: 1, slot: 1, param: "drive", min: 0, max: 30 }] }),
    },
  },
  {
    name: "Wobble filter",
    about: "A resonant filter swept by a tempo-free LFO, with a macro for the depth of the sweep.",
    graph: {
      lanes: [{ effects: [fx("filter", { mode: 0, cutoff: 800, resonance: 8, lfoDepth: 0 })], level: 0, pan: 0, mute: false }],
      mods: [{ lane: 0, slot: 0, param: "cutoff", shape: 0, rate: 3, depth: 0.15 }],
      macros: macros({ name: "Cutoff", targets: [{ lane: 0, slot: 0, param: "cutoff", min: 150, max: 6000 }] }, { name: "Resonance", targets: [{ lane: 0, slot: 0, param: "resonance", min: 0.5, max: 18 }] }),
    },
  },
  {
    name: "Wide wash",
    about: "Chorus on the left, delay on the right and a big reverb behind both.",
    graph: {
      lanes: [
        { effects: [], level: 0, pan: 0, mute: false },
        { effects: [fx("chorus", { rate: 0.7, depth: 0.004, mix: 1 })], level: -6, pan: -0.8, mute: false },
        { effects: [fx("delay", { sync: 3, feedback: 0.4, mix: 1 })], level: -9, pan: 0.8, mute: false },
        { effects: [fx("reverb", { decay: 4, mix: 1 })], level: -10, pan: 0, mute: false },
      ],
      mods: [],
      macros: macros({ name: "Space", targets: [{ lane: 3, slot: 0, param: "decay", min: 0.5, max: 8 }, { lane: 3, slot: 0, param: "mix", min: 0.4, max: 1 }] }),
    },
  },
  {
    name: "New York compression",
    about: "A heavily squashed copy under the dry sound, for punch without losing the peaks.",
    graph: {
      lanes: [
        { effects: [], level: 0, pan: 0, mute: false },
        { effects: [fx("compressor", { threshold: -35, ratio: 12, attack: 0.002, release: 0.08, makeup: 14 })], level: -6, pan: 0, mute: false },
      ],
      mods: [],
      macros: macros({ name: "Squash", targets: [{ lane: 1, slot: 0, param: "threshold", min: -10, max: -50 }] }),
    },
  },
  {
    name: "Stutter gate",
    about: "A square-wave tremolo chopping a filtered copy, for rhythmic edits.",
    graph: {
      lanes: [{ effects: [fx("filter", { mode: 0, cutoff: 3000, resonance: 2, lfoDepth: 0 }), fx("tremolo", { mode: 0, shape: 1, rate: 8, depth: 1 }, 1)], level: 0, pan: 0, mute: false }],
      mods: [{ lane: 0, slot: 0, param: "cutoff", shape: 4, rate: 4, depth: 0.3 }],
      macros: macros({ name: "Chop speed", targets: [{ lane: 0, slot: 1, param: "rate", min: 1, max: 16 }] }),
    },
  },
  {
    name: "Radio voice",
    about: "Band-limited, driven and slightly ring-modulated, like a cheap speaker.",
    graph: {
      lanes: [{ effects: [fx("eq", { hpf: 450, midFreq: 1600, midGain: 8, midQ: 1.4, highFreq: 3200, highGain: -18 }), fx("saturation", { drive: 14, output: -8, mix: 1 }, 1), fx("ringmod", { frequency: 30, mix: 0.15 }, 2)], level: 0, pan: 0, mute: false }],
      mods: [],
      macros: macros({ name: "Drive", targets: [{ lane: 0, slot: 1, param: "drive", min: 0, max: 30 }] }),
    },
  },
];
