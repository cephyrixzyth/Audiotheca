/**
 * Randomize and mutate for sound design: new random settings for an
 * instrument, an insert effect or a MIDI effect, or small random steps away
 * from the current ones. Seeded, so the same seed gives the same sound, and
 * levels are held back so a random patch never jumps to full volume.
 */
import { clamp } from "./model";
import { hash01 } from "./sequencer";

export type MutableSpec = { key: string; min: number; max: number; step: number; value: number; log?: boolean; options?: string[] };

/** Keys left alone: levels, mix and output controls, and choices like the voice or sample root. */
const KEEP = new Set(["gain", "level", "output", "volume", "mix", "root", "profile", "seed", "sample"]);

function quantize(v: number, spec: MutableSpec) {
  const stepped = spec.step > 0 ? Math.round((v - spec.min) / spec.step) * spec.step + spec.min : v;
  return clamp(Number(stepped.toFixed(6)), spec.min, spec.max);
}

const toUnit = (v: number, spec: MutableSpec) =>
  spec.log && spec.min > 0 ? Math.log(v / spec.min) / Math.log(spec.max / spec.min) : (v - spec.min) / (spec.max - spec.min || 1);
const fromUnit = (u: number, spec: MutableSpec) =>
  spec.log && spec.min > 0 ? spec.min * (spec.max / spec.min) ** u : spec.min + u * (spec.max - spec.min);

/**
 * amount 1 is a full randomize; smaller amounts move each control that far
 * (as a share of its range) from where it is. Option lists jump to another
 * option with a chance of `amount`.
 */
export function mutateParams(specs: MutableSpec[], params: Record<string, number>, amount: number, seed: number, keep: Set<string> = KEEP): Record<string, number> {
  const out = { ...params };
  specs.forEach((spec, i) => {
    if (keep.has(spec.key)) return;
    const current = params[spec.key] ?? spec.value;
    const r = hash01(seed, i, 101);
    if (spec.options) {
      if (hash01(seed, i, 202) < amount) out[spec.key] = Math.floor(r * spec.options.length);
      return;
    }
    const u = clamp(toUnit(current, spec), 0, 1);
    const next = amount >= 1 ? r : clamp(u + (r * 2 - 1) * amount, 0, 1);
    out[spec.key] = quantize(fromUnit(next, spec), spec);
  });
  return out;
}

let counter = Math.floor(Math.random() * 1e6);
/** A fresh seed for a button press. */
export const freshSeed = () => (counter = (counter * 1103515245 + 12345) & 0x7fffffff);
