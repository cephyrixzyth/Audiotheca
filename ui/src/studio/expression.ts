/**
 * Per-note expression (MPE): pitch bend, pressure and timbre curves on a
 * note, recorded from an MPE controller or drawn in the note editor, and
 * played back by giving each note its own bend source, level and filter.
 */
import type { ExprPoint, NoteExpression } from "./model";
import { clamp } from "./model";

export const EXPR_KINDS = [
  { id: "bend", label: "Pitch bend", min: -48, max: 48, unit: "st", neutral: 0 },
  { id: "pressure", label: "Pressure", min: 0, max: 1, unit: "%", neutral: 1 },
  { id: "timbre", label: "Timbre (slide)", min: 0, max: 1, unit: "%", neutral: 1 },
] as const;
export type ExprKind = (typeof EXPR_KINDS)[number]["id"];

export const MAX_EXPR_POINTS = 2000;

/** Value of an expression curve at `t` seconds into the note (linear, held at the ends). */
export function exprAt(points: ExprPoint[] | undefined, t: number, neutral: number): number {
  if (!points?.length) return neutral;
  if (t <= points[0].t) return points[0].v;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (t <= b.t) return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
  }
  return points[points.length - 1].v;
}

export function cleanExpression(raw: unknown): NoteExpression | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const out: NoteExpression = {};
  for (const k of EXPR_KINDS) {
    const list = r[k.id];
    if (!Array.isArray(list)) continue;
    const points = list
      .slice(0, MAX_EXPR_POINTS)
      .filter((p): p is { t: number; v: number } => !!p && typeof p.t === "number" && typeof p.v === "number" && Number.isFinite(p.t) && Number.isFinite(p.v))
      .map((p) => ({ t: clamp(p.t, 0, 3600), v: clamp(p.v, k.min, k.max) }))
      .sort((a, b) => a.t - b.t);
    if (points.length) out[k.id] = points;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Thins a recorded curve: drops points that a straight line through their neighbours already gives within `tolerance`. */
export function thin(points: ExprPoint[], tolerance: number): ExprPoint[] {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1], b = points[i], c = points[i + 1];
    const guess = c.t === a.t ? a.v : a.v + ((c.v - a.v) * (b.t - a.t)) / (c.t - a.t);
    if (Math.abs(guess - b.v) > tolerance) out.push(b);
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * The nodes one expressive note plays through: a bend source (cents) for
 * every oscillator's detune, a gain for pressure and a low-pass for timbre.
 * Live notes get `set` calls; scheduled notes get their curves up front.
 */
export class NoteExpressionNodes {
  readonly bend: ConstantSourceNode;
  readonly level: GainNode;
  readonly filter: BiquadFilterNode;
  constructor(readonly ctx: BaseAudioContext, dest: AudioNode, at: number) {
    this.bend = new ConstantSourceNode(ctx, { offset: 0 });
    this.level = new GainNode(ctx, { gain: 1 });
    this.filter = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 20000, Q: 0.7 });
    this.level.connect(this.filter).connect(dest);
    this.bend.start(at);
  }
  get input(): AudioNode {
    return this.level;
  }
  /** Timbre 0..1 maps to a low-pass from 300 Hz to fully open. */
  private static cutoff(v: number) {
    return 300 * 2 ** (clamp(v, 0, 1) * 6.06);
  }
  schedule(expr: NoteExpression, at: number) {
    const apply = (param: AudioParam, points: ExprPoint[] | undefined, map: (v: number) => number) => {
      if (!points?.length) return;
      param.setValueAtTime(map(points[0].v), at);
      for (const p of points) param.linearRampToValueAtTime(map(p.v), at + p.t);
    };
    apply(this.bend.offset, expr.bend, (v) => v * 100);
    apply(this.level.gain, expr.pressure, (v) => 0.25 + 0.75 * v);
    apply(this.filter.frequency, expr.timbre, NoteExpressionNodes.cutoff);
  }
  set(kind: ExprKind, value: number) {
    const now = this.ctx.currentTime;
    const param = kind === "bend" ? this.bend.offset : kind === "pressure" ? this.level.gain : this.filter.frequency;
    const v = kind === "bend" ? value * 100 : kind === "pressure" ? 0.25 + 0.75 * value : NoteExpressionNodes.cutoff(value);
    param.setTargetAtTime(v, now, 0.008);
  }
  /** Lets go of the nodes once the note is silent. */
  release(at: number) {
    try {
      this.bend.stop(at);
    } catch {
      /* already stopped */
    }
    this.bend.onended = () => {
      this.bend.disconnect();
      this.level.disconnect();
      this.filter.disconnect();
    };
  }
}

/** MPE input: the pitch-bend range for note channels (48 semitones is the MPE default) and for the master channel. */
export const MPE_BEND_RANGE = 48;
export const MASTER_BEND_RANGE = 2;

export type ExpressionEvent = { channel: number; kind: ExprKind; value: number; pitch?: number };

/** Decodes pitch bend, channel pressure, polyphonic pressure and CC 74 into expression, or null. */
export function decodeExpression(data: ArrayLike<number>, bendRange = MPE_BEND_RANGE): ExpressionEvent | null {
  const type = data[0] & 0xf0;
  const channel = data[0] & 0x0f;
  if (type === 0xe0 && data.length >= 3) {
    const raw = (data[1] & 0x7f) | ((data[2] & 0x7f) << 7);
    const range = channel === 0 ? MASTER_BEND_RANGE : bendRange;
    return { channel, kind: "bend", value: ((raw - 8192) / 8192) * range };
  }
  if (type === 0xd0 && data.length >= 2) return { channel, kind: "pressure", value: (data[1] & 0x7f) / 127 };
  if (type === 0xa0 && data.length >= 3) return { channel, kind: "pressure", value: (data[2] & 0x7f) / 127, pitch: data[1] & 0x7f };
  if (type === 0xb0 && data.length >= 3 && (data[1] & 0x7f) === 74) return { channel, kind: "timbre", value: (data[2] & 0x7f) / 127 };
  return null;
}

/** Ready-made curves for the note editor's expression buttons. */
export const EXPR_SHAPES = [
  { id: "scoop", label: "Scoop", kind: "bend" },
  { id: "fall", label: "Fall", kind: "bend" },
  { id: "bendUp", label: "Bend up a tone", kind: "bend" },
  { id: "vibrato", label: "Vibrato", kind: "bend" },
  { id: "swell", label: "Swell", kind: "pressure" },
  { id: "fade", label: "Fade", kind: "pressure" },
  { id: "open", label: "Open up", kind: "timbre" },
  { id: "close", label: "Close down", kind: "timbre" },
] as const;
export type ExprShape = (typeof EXPR_SHAPES)[number]["id"];

/** The curve a shape button writes onto a note of `length` seconds. */
export function exprShape(shape: ExprShape, length: number): { kind: ExprKind; points: ExprPoint[] } {
  const L = Math.max(0.02, length);
  const kind = EXPR_SHAPES.find((s) => s.id === shape)!.kind;
  switch (shape) {
    case "scoop":
      return { kind, points: [{ t: 0, v: -2 }, { t: Math.min(0.12, L / 2), v: 0 }] };
    case "fall":
      return { kind, points: [{ t: 0, v: 0 }, { t: L * 0.6, v: 0 }, { t: L, v: -5 }] };
    case "bendUp":
      return { kind, points: [{ t: 0, v: 0 }, { t: L * 0.25, v: 0 }, { t: Math.min(L, L * 0.25 + 0.15), v: 2 }] };
    case "vibrato": {
      const points: ExprPoint[] = [{ t: 0, v: 0 }, { t: L * 0.3, v: 0 }];
      const rate = 5.5, step = 1 / (rate * 8);
      for (let t = L * 0.3 + step; t <= L; t += step) {
        const depth = Math.min(1, (t - L * 0.3) / 0.25) * 0.35;
        points.push({ t, v: depth * Math.sin(2 * Math.PI * rate * (t - L * 0.3)) });
      }
      return { kind, points };
    }
    case "swell":
      return { kind, points: [{ t: 0, v: 0.25 }, { t: L, v: 1 }] };
    case "fade":
      return { kind, points: [{ t: 0, v: 1 }, { t: L, v: 0.1 }] };
    case "open":
      return { kind, points: [{ t: 0, v: 0.2 }, { t: L, v: 1 }] };
    case "close":
      return { kind, points: [{ t: 0, v: 1 }, { t: L, v: 0.25 }] };
  }
}

/** Sets (or clears, with no points) one expression curve on a note. */
export function withExpression<T extends { expr?: NoteExpression }>(n: T, kind: ExprKind, points: ExprPoint[] | undefined): T {
  const expr: NoteExpression = { ...n.expr };
  if (points?.length) expr[kind] = [...points].sort((a, b) => a.t - b.t);
  else delete expr[kind];
  const { expr: _old, ...rest } = n;
  void _old;
  return (Object.keys(expr).length ? { ...rest, expr } : rest) as T;
}
