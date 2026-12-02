/**
 * Clip envelopes, choke and warp markers: pure helpers shared by the engine,
 * the views and the renderers.
 */
import type { Clip, Note, Source } from "./model";
import { clamp, clipEnd } from "./model";

/* ---------------- Clip envelopes ---------------- */

/** How a segment travels to the next point: hold, straight, ease in, ease out, or both. */
export type CurveShape = "hold" | "linear" | "in" | "out" | "inOut";
export const CURVE_SHAPES: { id: CurveShape; label: string }[] = [
  { id: "linear", label: "Linear" },
  { id: "in", label: "Ease in" },
  { id: "out", label: "Ease out" },
  { id: "inOut", label: "S-curve" },
  { id: "hold", label: "Hold (step)" },
];
/**
 * A clip envelope point. `time` is in the clip's content time (seconds from
 * the start of its source or notes, like a clip offset), so trimming a clip
 * leaves the envelope where the sound is. `value` is a gain, 0 to 2.
 */
export type EnvPoint = { time: number; value: number; curve?: CurveShape };
export const MAX_ENV = 2;

export function ease(curve: CurveShape | undefined, x: number) {
  switch (curve) {
    case "hold":
      return 0;
    case "in":
      return x * x;
    case "out":
      return 1 - (1 - x) * (1 - x);
    case "inOut":
      return x * x * (3 - 2 * x);
    default:
      return x;
  }
}

/** The envelope's gain at a content time. An empty envelope is unity. */
export function envelopeAt(points: EnvPoint[] | undefined, t: number): number {
  if (!points?.length) return 1;
  if (t <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (t >= last.time) return last.value;
  let i = 0;
  while (i < points.length - 2 && points[i + 1].time <= t) i++;
  const a = points[i],
    b = points[i + 1];
  const span = b.time - a.time;
  const x = span > 0 ? (t - a.time) / span : 1;
  return a.value + (b.value - a.value) * ease(a.curve, x);
}

/** Samples the envelope over [from, to) of content time for an AudioParam curve. */
export function envelopeCurve(points: EnvPoint[], from: number, to: number, perSecond = 200) {
  const n = clamp(Math.ceil((to - from) * perSecond), 2, 8192);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = envelopeAt(points, from + ((to - from) * i) / (n - 1));
  return out;
}

export function sortPoints(points: EnvPoint[]) {
  return [...points].sort((a, b) => a.time - b.time);
}

/* ---------------- Choke ---------------- */

/**
 * On a choke track each clip stops when the next one starts, fading out over
 * `fade` seconds, like an open hi-hat cut by a closed one.
 */
export function chokeClips(clips: Clip[], fade: number): Clip[] {
  const live = [...clips].filter((c) => !c.mute).sort((a, b) => a.start - b.start);
  return clips.map((c) => {
    if (c.mute) return c;
    const next = live.find((x) => x !== c && x.start > c.start + 1e-6 && x.start < clipEnd(c) - 1e-6);
    if (!next) return c;
    const length = next.start - c.start;
    const fadeOut = Math.min(length, Math.max(c.fadeOut - (clipEnd(c) - next.start), fade, 0.002));
    return { ...c, length, fadeIn: Math.min(c.fadeIn, length - fadeOut), fadeOut, fadeOutShape: "linear" };
  });
}

/** On a choke MIDI track each note stops when a later note starts (chords still sound together). */
export function chokeNotes<N extends { start: number; length: number }>(notes: N[]): N[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start);
  return sorted.map((n) => {
    const next = sorted.find((x) => x.start > n.start + 1e-6);
    return next && next.start < n.start + n.length ? { ...n, length: Math.max(0.005, next.start - n.start) } : n;
  });
}

/** MIDI notes scaled by their clip's envelope at the moment each one starts. */
export function envelopeVelocity(c: Clip, n: Note) {
  return envelopeAt(c.envelope, n.time);
}

/* ---------------- Warp markers ---------------- */

/**
 * A warp marker pins a moment of the original audio (`src`, seconds into the
 * original source) to a place in the warped render (`at`, seconds from its
 * start). Audio between markers is stretched to fit; after the last marker it
 * plays at its own speed.
 */
export type WarpMarker = { src: number; at: number };
export type Warp = { start: number; end: number; markers: WarpMarker[] };

/** Anchors including the window edges, in order. */
export function warpAnchors(w: Warp): WarpMarker[] {
  const inside = w.markers.filter((m) => m.src > w.start + 1e-4 && m.src < w.end - 1e-4).sort((a, b) => a.src - b.src);
  const anchors: WarpMarker[] = [{ src: w.start, at: 0 }];
  for (const m of inside) if (m.at > anchors[anchors.length - 1].at + 1e-3) anchors.push(m);
  const last = anchors[anchors.length - 1];
  anchors.push({ src: w.end, at: last.at + (w.end - last.src) });
  return anchors;
}

export const warpLength = (w: Warp) => warpAnchors(w).at(-1)!.at;

function lerpBy(anchors: WarpMarker[], from: "src" | "at", to: "src" | "at", v: number) {
  if (v <= anchors[0][from]) return anchors[0][to] + (v - anchors[0][from]);
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1],
      b = anchors[i];
    if (v <= b[from]) return a[to] + ((v - a[from]) / Math.max(1e-9, b[from] - a[from])) * (b[to] - a[to]);
  }
  const z = anchors[anchors.length - 1];
  return z[to] + (v - z[from]);
}

/** Warped time for an original time, and back. */
export const warpForward = (w: Warp, src: number) => lerpBy(warpAnchors(w), "src", "at", src);
export const warpBack = (w: Warp, at: number) => lerpBy(warpAnchors(w), "at", "src", at);

/** Converts a time in a rendered source to the same moment in its original. */
export function toRoot(source: Source, t: number) {
  const o = source.origin;
  if (!o) return t;
  if (o.warp) return warpBack(o.warp, t);
  return t * o.speed;
}

/**
 * Finds onsets in audio: frames whose energy jumps well above the recent
 * average. Returns times in seconds, at least `gap` apart.
 */
export function detectTransients(data: Float32Array, rate: number, from = 0, to = data.length / rate, gap = 0.1) {
  const hop = Math.max(1, Math.round(rate * 0.01));
  const a = Math.max(0, Math.floor(from * rate)),
    b = Math.min(data.length, Math.floor(to * rate));
  const energy: number[] = [];
  for (let i = a; i + hop <= b; i += hop) {
    let e = 0;
    for (let j = i; j < i + hop; j++) e += data[j] * data[j];
    energy.push(e / hop);
  }
  const peak = Math.max(...energy, 0);
  const out: number[] = [];
  let avg = 0;
  for (let k = 0; k < energy.length; k++) {
    const e = energy[k];
    const t = (a + k * hop) / rate;
    if (k > 0 && e > peak * 0.08 && e > avg * 6 && (!out.length || t - out[out.length - 1] >= gap)) out.push(t);
    avg = avg * 0.8 + e * 0.2;
  }
  return out;
}
