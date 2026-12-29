/**
 * Texture field: a handful of sound nodes scattered on a plane (tones,
 * voices, grains of a sample, noise). Every node feeds its sound into its
 * neighbours' pitch and level, more strongly the closer they are, so the
 * field moves on its own. Nodes drift slowly unless the field is frozen.
 * The field is rendered offline from its seed, so a preview and the clip it
 * puts on the timeline are the same sound.
 */
import { instrumentFromPreset, startVoice } from "./instrument";
import type { Instrument } from "./instrument";
import { hash01 } from "./sequencer";
import { SCALES } from "./theory";

export const FIELD_KINDS = ["tone", "voice", "grain", "noise"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];
export const FIELD_KIND_LABELS: Record<FieldKind, string> = { tone: "Tone", voice: "Voice", grain: "Grains", noise: "Noise" };

export type FieldNode = {
  id: string;
  kind: FieldKind;
  /** Base position, 0..1 on each axis. */
  x: number;
  y: number;
  pitch: number;
  level: number;
  /** Which preset sound the node uses within its kind. */
  variant: number;
  on: boolean;
};

export type FieldSpec = {
  seed: number;
  nodes: FieldNode[];
  /** How strongly nearby nodes bend each other, 0..1. */
  coupling: number;
  /** Distance (0..1.4) beyond which nodes stop touching. */
  reach: number;
  /** How far nodes wander, 0..1; 0 when frozen. */
  drift: number;
  frozen: boolean;
  root: number;
  scale: string;
};

const VARIANTS: Record<FieldKind, string[]> = {
  tone: ["Warm pad", "Formant pad", "Harmonic shimmer", "FM bell", "Organ"],
  voice: ["Choir aah", "Ooh to aah", "Throat singer", "Small voice", "Whisper"],
  grain: ["Granular cloud", "Granular shimmer", "Granular stutter"],
  noise: ["Wind", "Ocean"],
};

/** A fresh field from a seed: `count` nodes of the chosen kinds, pitched in the scale. */
export function randomField(seed: number, count: number, opts: Partial<Pick<FieldSpec, "root" | "scale" | "coupling" | "reach" | "drift">> & { kinds?: FieldKind[] } = {}): FieldSpec {
  const kinds = opts.kinds?.length ? opts.kinds : [...FIELD_KINDS];
  const root = opts.root ?? 48;
  const scale = opts.scale ?? "minorPent";
  const steps = (SCALES.find((s) => s.id === scale) ?? SCALES[0]).steps;
  const r = (i: number, k: number) => hash01(seed, i, k);
  const nodes: FieldNode[] = [];
  for (let i = 0; i < Math.max(1, Math.min(16, count)); i++) {
    const kind = kinds[Math.floor(r(i, 1) * kinds.length) % kinds.length];
    const octave = Math.floor(r(i, 2) * 3);
    const degree = steps[Math.floor(r(i, 3) * steps.length) % steps.length];
    nodes.push({
      id: "n" + i,
      kind,
      x: 0.08 + r(i, 4) * 0.84,
      y: 0.08 + r(i, 5) * 0.84,
      pitch: root + octave * 12 + degree,
      level: 0.4 + r(i, 6) * 0.6,
      variant: Math.floor(r(i, 7) * VARIANTS[kind].length) % VARIANTS[kind].length,
      on: true,
    });
  }
  return { seed, nodes, coupling: opts.coupling ?? 0.4, reach: opts.reach ?? 0.5, drift: opts.drift ?? 0.5, frozen: false, root, scale };
}

/** Where a node is at time `t`: its base position plus a slow, seeded wander. */
export function nodeAt(spec: FieldSpec, node: FieldNode, index: number, t: number): { x: number; y: number } {
  if (spec.frozen || spec.drift <= 0) return { x: node.x, y: node.y };
  const f1 = 0.02 + hash01(spec.seed, index, 11) * 0.08;
  const f2 = 0.02 + hash01(spec.seed, index, 12) * 0.08;
  const p1 = hash01(spec.seed, index, 13) * Math.PI * 2;
  const p2 = hash01(spec.seed, index, 14) * Math.PI * 2;
  const a = spec.drift * 0.18;
  return {
    x: Math.min(1, Math.max(0, node.x + a * Math.sin(2 * Math.PI * f1 * t + p1))),
    y: Math.min(1, Math.max(0, node.y + a * Math.sin(2 * Math.PI * f2 * t + p2))),
  };
}

/** How much node a bends node b at these positions: 0 beyond reach, rising to 1 as they meet. */
export function couplingBetween(spec: FieldSpec, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const d = Math.hypot(a.x - b.x, a.y - b.y);
  const reach = Math.max(0.05, spec.reach);
  return d >= reach ? 0 : spec.coupling * (1 - d / reach) ** 2;
}

function instrumentFor(node: FieldNode): Instrument {
  return instrumentFromPreset(VARIANTS[node.kind][node.variant] ?? VARIANTS[node.kind][0]);
}

/**
 * Builds the field in a context and plays it from `at` for `seconds`. A grain
 * node without a sample falls back to a tone. Returns when everything is scheduled.
 */
export function scheduleField(ctx: BaseAudioContext, spec: FieldSpec, dest: AudioNode, at: number, seconds: number, sample?: AudioBuffer) {
  const live = spec.nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.on);
  const out = new GainNode(ctx, { gain: 0.9 / Math.sqrt(Math.max(1, live.length)) });
  out.connect(dest);
  type Built = { bend: ConstantSourceNode; am: GainNode; tap: GainNode; pan: StereoPannerNode; index: number; node: FieldNode };
  const built: Built[] = [];
  for (const { n, i } of live) {
    const bend = new ConstantSourceNode(ctx, { offset: 0 });
    bend.start(at);
    bend.stop(at + seconds + 4);
    const am = new GainNode(ctx, { gain: n.level });
    const tap = new GainNode(ctx, { gain: 1 });
    const pan = new StereoPannerNode(ctx, { pan: n.x * 2 - 1 });
    const inst = n.kind === "grain" && !sample ? instrumentFromPreset("Warm pad") : instrumentFor(n);
    if (n.kind === "grain" && sample) inst.params.position = hash01(spec.seed, i, 21);
    const voice = startVoice(ctx, inst, n.pitch, 0.7, at, tap, n.kind === "grain" ? sample : undefined, { detune: [bend] });
    voice.stop(at + seconds);
    tap.connect(am).connect(pan).connect(out);
    built.push({ bend, am, tap, pan, index: i, node: n });
  }
  // Couplings: every node's sound bends its neighbours' pitch (in cents) and level. A short delay in
  // each path lets two nodes bend each other, which a graph only allows through a delay.
  const step = 0.1;
  for (const a of built) {
    for (const b of built) {
      if (a === b) continue;
      const delay = new DelayNode(ctx, { delayTime: 128 / ctx.sampleRate, maxDelayTime: 0.01 });
      const toPitch = new GainNode(ctx, { gain: 0 });
      const toLevel = new GainNode(ctx, { gain: 0 });
      a.tap.connect(delay);
      delay.connect(toPitch).connect(b.bend.offset);
      delay.connect(toLevel).connect(b.am.gain);
      for (let t = 0; t <= seconds + 1e-9; t += step) {
        const k = couplingBetween(spec, nodeAt(spec, a.node, a.index, t), nodeAt(spec, b.node, b.index, t));
        toPitch.gain.linearRampToValueAtTime(k * 600, at + t);
        toLevel.gain.linearRampToValueAtTime(k * 0.8 * b.node.level, at + t);
        if (spec.frozen || spec.drift <= 0) break;
      }
    }
    // Panning follows the node as it drifts.
    if (!spec.frozen && spec.drift > 0) {
      for (let t = 0; t <= seconds + 1e-9; t += step) a.pan.pan.linearRampToValueAtTime(nodeAt(spec, a.node, a.index, t).x * 2 - 1, at + t);
    }
  }
}

/** Renders `seconds` of the field (plus its release tail, faded) to stereo channels. */
export async function renderField(spec: FieldSpec, seconds: number, rate: number, sample?: AudioBuffer): Promise<Float32Array[]> {
  const tail = 1.5;
  const length = Math.ceil((seconds + tail) * rate);
  const ctx = new OfflineAudioContext(2, length, rate);
  const master = new GainNode(ctx, { gain: 1 });
  master.connect(ctx.destination);
  master.gain.setValueAtTime(1, seconds);
  master.gain.linearRampToValueAtTime(0, seconds + tail);
  scheduleField(ctx, spec, master, 0, seconds, sample);
  const buffer = await ctx.startRendering();
  const channels = [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()];
  // Keep it from clipping: bring the peak to about -1 dBFS if it went over.
  let peak = 0;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
  if (peak > 0.89) for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= 0.89 / peak;
  return channels;
}

export function cleanField(raw: unknown): FieldSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<FieldSpec>;
  if (!Array.isArray(r.nodes)) return null;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  const nodes = r.nodes.slice(0, 16).flatMap((n, i): FieldNode[] => {
    if (!n || typeof n !== "object" || !FIELD_KINDS.includes(n.kind)) return [];
    return [{
      id: typeof n.id === "string" ? n.id.slice(0, 20) : "n" + i,
      kind: n.kind,
      x: num(n.x, 0, 1, 0.5),
      y: num(n.y, 0, 1, 0.5),
      pitch: Math.round(num(n.pitch, 0, 127, 60)),
      level: num(n.level, 0, 1, 0.6),
      variant: Math.round(num(n.variant, 0, VARIANTS[n.kind].length - 1, 0)),
      on: n.on !== false,
    }];
  });
  if (!nodes.length) return null;
  return {
    seed: Math.round(num(r.seed, 0, 1e9, 1)),
    nodes,
    coupling: num(r.coupling, 0, 1, 0.4),
    reach: num(r.reach, 0.05, 1.4, 0.5),
    drift: num(r.drift, 0, 1, 0.5),
    frozen: r.frozen === true,
    root: Math.round(num(r.root, 0, 127, 48)),
    scale: typeof r.scale === "string" && SCALES.some((s) => s.id === r.scale) ? r.scale : "minorPent",
  };
}
