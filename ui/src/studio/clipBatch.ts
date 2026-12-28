/**
 * Batch clip work: strip silence, split at transients, and the same gain,
 * fade, normalize or rename change made to every selected clip at once.
 * Everything here is pure; audio is read through a lookup so tests can pass
 * plain arrays.
 */
import type { IdFactory } from "./edit";
import { sortClips, unlinked } from "./edit";
import type { Clip, FadeShape, Session } from "./model";
import { MIN_CLIP, clamp, clipEnd, isMidi, normalizeClip, sourceOf } from "./model";
import { integratedLoudness } from "./loudness";

export type ClipAudio = { channels: Float32Array[]; rate: number };
export type AudioLookup = (sourceId: string) => ClipAudio | undefined;

export type SplitMode = "silence" | "transients";

export type StripOptions = {
  mode: SplitMode;
  /** Silence: anything quieter than this (dBFS, peak over a 10 ms window) is silent. */
  thresholdDb: number;
  /** Silence must last at least this long (seconds) to count. */
  minSilence: number;
  /** Sound shorter than this (seconds) is dropped as a blip. */
  minSound: number;
  /** Seconds of the silence kept before each sound (so the attack is not cut). */
  preRoll: number;
  /** Seconds kept after each sound (so the tail is not cut). */
  postRoll: number;
  /** Transients: 0..1, higher finds softer onsets. */
  sensitivity: number;
  /** Transients: shortest gap between two splits, seconds. */
  minGap: number;
  /** Fades laid on every new edge, seconds. */
  fade: number;
  /** Silence: delete the silent parts (true) or only split around them (false). */
  remove: boolean;
};

export const DEFAULT_STRIP: StripOptions = {
  mode: "silence",
  thresholdDb: -45,
  minSilence: 0.25,
  minSound: 0.05,
  preRoll: 0.02,
  postRoll: 0.08,
  sensitivity: 0.5,
  minGap: 0.1,
  fade: 0.005,
  remove: true,
};

export function clampStrip(o: Partial<StripOptions>): StripOptions {
  const d = { ...DEFAULT_STRIP, ...o };
  return {
    mode: d.mode === "transients" ? "transients" : "silence",
    thresholdDb: clamp(d.thresholdDb, -96, 0),
    minSilence: clamp(d.minSilence, 0.01, 10),
    minSound: clamp(d.minSound, 0, 10),
    preRoll: clamp(d.preRoll, 0, 2),
    postRoll: clamp(d.postRoll, 0, 5),
    sensitivity: clamp(d.sensitivity, 0, 1),
    minGap: clamp(d.minGap, 0.01, 10),
    fade: clamp(d.fade, 0, 0.5),
    remove: !!d.remove,
  };
}

/** Peak level (absolute, all channels) of 10 ms windows over [from, to) seconds of audio. */
function windowPeaks(a: ClipAudio, from: number, to: number, hop: number) {
  const start = Math.max(0, Math.floor(from * a.rate));
  const end = Math.min(a.channels[0]?.length ?? 0, Math.ceil(to * a.rate));
  const step = Math.max(1, Math.round(hop * a.rate));
  const peaks: number[] = [];
  for (let i = start; i < end; i += step) {
    let p = 0;
    const stop = Math.min(end, i + step);
    for (const ch of a.channels) for (let j = i; j < stop; j++) p = Math.max(p, Math.abs(ch[j]));
    peaks.push(p);
  }
  return { peaks, step: step / a.rate, start: start / a.rate };
}

/**
 * Where the sound is inside [from, to) of the audio, as [start, end) pairs in
 * the audio's own seconds. Gaps shorter than minSilence are bridged, blips
 * shorter than minSound are dropped, and each region is padded by the pre- and
 * post-roll as far as the window allows.
 */
export function soundRegions(a: ClipAudio, from: number, to: number, o: StripOptions): [number, number][] {
  const hop = 0.01;
  const { peaks, step, start } = windowPeaks(a, from, to, hop);
  const threshold = 10 ** (o.thresholdDb / 20);
  const raw: [number, number][] = [];
  let open = -1;
  peaks.forEach((p, i) => {
    if (p > threshold && open < 0) open = i;
    if (p <= threshold && open >= 0) {
      raw.push([start + open * step, start + i * step]);
      open = -1;
    }
  });
  if (open >= 0) raw.push([start + open * step, Math.min(to, start + peaks.length * step)]);
  // Bridge short silences.
  const bridged: [number, number][] = [];
  for (const r of raw) {
    const last = bridged[bridged.length - 1];
    if (last && r[0] - last[1] < o.minSilence) last[1] = r[1];
    else bridged.push([r[0], r[1]]);
  }
  const kept = bridged.filter((r) => r[1] - r[0] >= o.minSound);
  // Pad, then merge anything the padding made overlap.
  const padded: [number, number][] = [];
  for (const r of kept) {
    const a0 = Math.max(from, r[0] - o.preRoll),
      b0 = Math.min(to, r[1] + o.postRoll);
    const last = padded[padded.length - 1];
    if (last && a0 <= last[1]) last[1] = Math.max(last[1], b0);
    else padded.push([a0, b0]);
  }
  return padded;
}

/** Onset times inside [from, to) of the audio, at least minGap apart (spectral-flux-free energy rise). */
export function transientTimes(a: ClipAudio, from: number, to: number, o: Pick<StripOptions, "sensitivity" | "minGap">): number[] {
  const hop = 0.005;
  const { peaks, step, start } = windowPeaks(a, from, to, hop);
  if (!peaks.length) return [];
  const loudest = Math.max(...peaks);
  if (loudest <= 0) return [];
  // Ratio over the recent average that counts as an onset: 8x at 0 down to 1.6x at 1.
  const ratio = 8 - 6.4 * o.sensitivity;
  const floor = loudest * (0.25 - 0.23 * o.sensitivity);
  const out: number[] = [];
  let avg = peaks[0];
  for (let i = 1; i < peaks.length; i++) {
    const t = start + i * step;
    if (peaks[i] > floor && peaks[i] > avg * ratio && (!out.length || t - out[out.length - 1] >= o.minGap) && t - from > o.minGap / 2) out.push(t);
    avg = avg * 0.85 + peaks[i] * 0.15;
  }
  return out;
}

/** Converts a span of a clip's timeline to the span of its source it plays (reverse clips play backwards). */
function sourceSpan(c: Clip): [number, number] {
  return [c.offset, c.offset + c.length];
}
const toTimeline = (c: Clip, srcTime: number) => (c.reverse ? c.start + (c.offset + c.length - srcTime) : c.start + (srcTime - c.offset));

/** A piece of a clip between two timeline times, with fades only on cut edges. */
function piece(c: Clip, from: number, to: number, id: string, fade: number): Clip | null {
  const a = Math.max(c.start, from),
    b = Math.min(clipEnd(c), to);
  if (b - a < MIN_CLIP) return null;
  const cutIn = a - c.start,
    cutOut = clipEnd(c) - b;
  const length = b - a;
  // A reversed clip's audio window runs the other way.
  const offset = c.reverse ? c.offset + cutOut : c.offset + cutIn;
  return {
    ...unlinked(c),
    id,
    start: a,
    offset,
    length,
    fadeIn: cutIn > 1e-9 ? Math.min(fade, length / 2) : Math.min(c.fadeIn, length),
    fadeOut: cutOut > 1e-9 ? Math.min(fade, length / 2) : Math.min(c.fadeOut, length),
    envelope: c.envelope,
  };
}

export type StripResult = { session: Session; created: string[]; removed: number; regions: number };

/**
 * Strip silence or split at transients on each listed audio clip. Silence
 * mode keeps only the regions with sound (or splits at their edges when
 * `remove` is off); transient mode splits at every onset.
 */
export function stripClips(s: Session, ids: string[], audio: AudioLookup, opts: Partial<StripOptions>, newId: IdFactory): StripResult {
  const o = clampStrip(opts);
  const created: string[] = [];
  let removed = 0,
    regions = 0;
  const tracks = s.tracks.map((t) => {
    if (!t.clips.some((c) => ids.includes(c.id) && !isMidi(c))) return t;
    const clips: Clip[] = [];
    for (const c of t.clips) {
      const a = ids.includes(c.id) && !isMidi(c) ? audio(c.sourceId) : undefined;
      if (!a) {
        clips.push(c);
        continue;
      }
      const [from, to] = sourceSpan(c);
      let cuts: [number, number][];
      if (o.mode === "transients") {
        const times = transientTimes(a, from, to, o).map((x) => toTimeline(c, x)).sort((x, y) => x - y);
        const edges = [c.start, ...times.filter((x) => x > c.start + MIN_CLIP && x < clipEnd(c) - MIN_CLIP), clipEnd(c)];
        cuts = edges.slice(1).map((e, i) => [edges[i], e]);
      } else {
        const found = soundRegions(a, from, to, o).map(([x, y]): [number, number] => {
          const p = toTimeline(c, x),
            q = toTimeline(c, y);
          return [Math.min(p, q), Math.max(p, q)];
        }).sort((x, y) => x[0] - y[0]);
        if (o.remove) cuts = found;
        else {
          // Split only: every boundary becomes an edge, silent parts stay.
          const edges = [c.start, ...found.flat().filter((x) => x > c.start + MIN_CLIP && x < clipEnd(c) - MIN_CLIP), clipEnd(c)];
          cuts = edges.slice(1).map((e, i) => [edges[i], e]);
        }
      }
      if (!cuts.length) {
        if (o.mode === "silence" && o.remove) removed++;
        else clips.push(c);
        continue;
      }
      regions += cuts.length;
      cuts.forEach(([x, y], i) => {
        const p = piece(c, x, y, i === 0 ? c.id : newId(), o.fade);
        if (!p) return;
        if (i > 0) created.push(p.id);
        clips.push(p);
      });
    }
    return { ...t, clips: sortClips(clips) };
  });
  return { session: { ...s, tracks }, created, removed, regions };
}

/* ---------------- Batch changes ---------------- */

export type BatchChange =
  | { kind: "gain"; db: number; relative: boolean }
  | { kind: "normalize"; mode: "peak" | "loudness"; target: number }
  | { kind: "fades"; fadeIn?: number; fadeOut?: number; inShape?: FadeShape; outShape?: FadeShape }
  | { kind: "reverse"; on: boolean }
  | { kind: "mute"; on: boolean }
  | { kind: "rename"; pattern: string }
  | { kind: "butt"; gap: number }
  | { kind: "quantize"; step: number }
  | { kind: "trimSilence"; thresholdDb: number; pad: number };

/** Peak and loudness of the part of the source a clip plays. */
export function clipLevels(c: Clip, a: ClipAudio) {
  const from = Math.max(0, Math.floor(c.offset * a.rate)),
    to = Math.min(a.channels[0]?.length ?? 0, Math.ceil((c.offset + c.length) * a.rate));
  const parts = a.channels.map((ch) => ch.subarray(from, to));
  let peak = 0;
  for (const p of parts) for (let i = 0; i < p.length; i++) peak = Math.max(peak, Math.abs(p[i]));
  return { peak, lufs: integratedLoudness(parts, a.rate) };
}

/** Fills # in a rename pattern with a 1-based number and {name} with the clip's name. */
export function renameFrom(pattern: string, index: number, name: string) {
  return pattern.replace(/\{name\}/g, name).replace(/#+/g, (m) => String(index + 1).padStart(m.length, "0")).slice(0, 200) || name;
}

/** Applies one change to every listed clip (audio and MIDI where it makes sense). */
export function batchClips(s: Session, ids: string[], change: BatchChange, audio?: AudioLookup): Session {
  const picked = s.tracks.flatMap((t) => t.clips.filter((c) => ids.includes(c.id))).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  const order = new Map(picked.map((c, i) => [c.id, i]));
  // Butt-join and quantize work per track in time order.
  const nextStart = new Map<string, number>();
  if (change.kind === "butt") {
    for (const t of s.tracks) {
      let at = -1;
      for (const c of sortClips(t.clips)) {
        if (!ids.includes(c.id)) continue;
        const start = at < 0 ? c.start : at + change.gap;
        nextStart.set(c.id, start);
        at = start + c.length;
      }
    }
  }
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      if (!t.clips.some((c) => ids.includes(c.id))) return t;
      const clips = t.clips.map((c) => {
        if (!ids.includes(c.id)) return c;
        const src = sourceOf(s, c.sourceId);
        const fix = (patch: Partial<Clip>) => normalizeClip({ ...c, ...patch }, src);
        switch (change.kind) {
          case "gain": {
            const g = 10 ** (change.db / 20);
            return fix({ gain: change.relative ? c.gain * g : g });
          }
          case "normalize": {
            const a = !isMidi(c) && audio?.(c.sourceId);
            if (!a) return c;
            const { peak, lufs } = clipLevels(c, a);
            let gain = c.gain;
            if (change.mode === "peak" && peak > 0) gain = 10 ** (change.target / 20) / peak;
            if (change.mode === "loudness" && Number.isFinite(lufs)) {
              gain = 10 ** ((change.target - lufs) / 20);
              // Never push peaks over -0.5 dBFS.
              if (peak * gain > 10 ** (-0.5 / 20)) gain = 10 ** (-0.5 / 20) / Math.max(1e-9, peak);
            }
            return fix({ gain: clamp(gain, 0, 4) });
          }
          case "fades":
            return fix({
              ...(change.fadeIn !== undefined ? { fadeIn: change.fadeIn } : {}),
              ...(change.fadeOut !== undefined ? { fadeOut: change.fadeOut } : {}),
              ...(change.inShape ? { fadeInShape: change.inShape } : {}),
              ...(change.outShape ? { fadeOutShape: change.outShape } : {}),
            });
          case "reverse":
            return isMidi(c) ? c : fix({ reverse: change.on || undefined });
          case "mute":
            return fix({ mute: change.on || undefined });
          case "rename":
            return { ...c, name: renameFrom(change.pattern, order.get(c.id) ?? 0, c.name) };
          case "butt":
            return nextStart.has(c.id) ? fix({ start: nextStart.get(c.id)! }) : c;
          case "quantize":
            return change.step > 0 ? fix({ start: Math.round(c.start / change.step) * change.step }) : c;
          case "trimSilence": {
            const a = !isMidi(c) && !c.reverse && audio?.(c.sourceId);
            if (!a) return c;
            const found = soundRegions(a, c.offset, c.offset + c.length, { ...DEFAULT_STRIP, thresholdDb: change.thresholdDb, minSilence: 0.05, minSound: 0, preRoll: change.pad, postRoll: change.pad });
            if (!found.length) return c;
            const head = found[0][0] - c.offset,
              tail = c.offset + c.length - found[found.length - 1][1];
            return fix({ start: c.start + head, offset: c.offset + head, length: c.length - head - tail, fadeIn: Math.min(c.fadeIn, c.length - head - tail) });
          }
        }
      });
      return { ...t, clips: sortClips(clips) };
    }),
  };
}
