/**
 * Modulators: LFOs, random steps, envelope followers and macro knobs that move
 * any automatable control on any track (or several at once). Each target has
 * its own depth, from -1 (full range down) to 1 (full range up), around the
 * control's own value or its automation.
 */
import { paramInfo } from "./automation";
import type { Session } from "./model";
import { MASTER } from "./model";

export type ModulatorKind = "lfo" | "random" | "envelope" | "macro";
export type LfoShape = "sine" | "triangle" | "square" | "sawtooth" | "ramp";

export type ModTarget = { strip: string; param: string; depth: number };

export type Modulator = {
  id: string;
  name: string;
  kind: ModulatorKind;
  /** Cycles (or steps) per second, unless synced. */
  rate: number;
  /** Beats per cycle when synced to the tempo (0 = free running). */
  sync: number;
  shape: LfoShape;
  /** Random: how far each step slides into the next (0 = hard steps). */
  smooth: number;
  /** Envelope follower: the track it listens to, and its attack and release (seconds). */
  source?: string;
  attack: number;
  release: number;
  /** Macro: the knob's position, 0 to 1. Unipolar kinds push one way only. */
  value: number;
  bypass: boolean;
  targets: ModTarget[];
};

export const MAX_MODULATORS = 32;
export const MAX_MOD_TARGETS = 32;
export const MOD_KINDS: Record<ModulatorKind, string> = { lfo: "LFO", random: "Random steps", envelope: "Envelope follower", macro: "Macro knob" };
export const LFO_SHAPES: Record<LfoShape, string> = { sine: "Sine", triangle: "Triangle", square: "Square", sawtooth: "Saw down", ramp: "Saw up" };
export const MOD_SYNCS = [0, 0.25, 0.5, 1, 2, 4, 8, 16] as const;

export function newModulator(id: string, kind: ModulatorKind, index: number): Modulator {
  return {
    id,
    name: `${MOD_KINDS[kind]} ${index + 1}`,
    kind,
    rate: kind === "random" ? 4 : 0.5,
    sync: kind === "lfo" || kind === "random" ? 1 : 0,
    shape: "sine",
    smooth: 0.2,
    attack: 0.01,
    release: 0.2,
    value: kind === "macro" ? 0 : 1,
    bypass: false,
    targets: [],
  };
}

/** Cycles per second, following the tempo when synced. */
export function modRate(m: Pick<Modulator, "rate" | "sync">, tempo: number) {
  return m.sync > 0 ? tempo / 60 / m.sync : m.rate;
}

/** Whether the modulator's signal runs -1..1 (LFO, random) or 0..1 (envelope, macro). */
export const bipolar = (kind: ModulatorKind) => kind === "lfo" || kind === "random";

/** One cycle of a shape, sampled, for drawing and for the wave the graph plays. */
export function shapeAt(shape: LfoShape, phase: number) {
  const p = phase - Math.floor(phase);
  switch (shape) {
    case "sine":
      return Math.sin(2 * Math.PI * p);
    case "triangle":
      return p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4;
    case "square":
      return p < 0.5 ? 1 : -1;
    case "sawtooth":
      return 1 - 2 * p;
    case "ramp":
      return 2 * p - 1;
  }
}

/** Deterministic random steps in -1..1 so two renders match. */
export function randomSteps(count: number, seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    out[i] = ((h >>> 0) / 4294967296) * 2 - 1;
  }
  return out;
}

/** The range a target moves over at full depth. */
export function targetSpan(s: Session, t: ModTarget) {
  const strip = t.strip === MASTER ? s.master : s.tracks.find((x) => x.id === t.strip);
  if (!strip) return null;
  const info = paramInfo({ ...strip, sends: "sends" in strip ? strip.sends : [] }, t.param, s, t.strip === MASTER);
  return info ? { min: info.min, max: info.max } : null;
}

/** Drops targets that no longer exist (deleted tracks, inserts or sends). */
export function liveTargets(s: Session, m: Modulator) {
  return m.targets.filter((t) => targetSpan(s, t) && !t.param.startsWith("mute"));
}
