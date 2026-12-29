/**
 * Always-on capture, nested clip groups, "apply in place" and tempo guides.
 *
 * Capture: while an input is open, the last minutes of what it heard are kept
 * in a ring buffer, so an idea played before pressing Record can still be
 * kept ("capture what I just played").
 *
 * Clip groups: clips on any tracks can be grouped into one block that selects
 * and moves together; groups can hold other groups without limit.
 *
 * Apply in place: bakes a clip's gain, envelope, fades and direction (and the
 * render chain behind its audio) into plain audio, so the edit no longer
 * depends on the original.
 *
 * Tempo guides: a session can start with no tempo (free time); taps or
 * markers placed later on bar lines turn into a tempo map that fits them.
 */
import type { IdFactory } from "./edit";
import { fadeGain } from "./edit";
import { envelopeAt } from "./shape";
import type { Clip, ClipGroup, Session, TempoChange } from "./model";
import { clamp, clipEnd, isMidi } from "./model";

/* ---------------- Capture buffer ---------------- */

export class RingCapture {
  private data: Float32Array[];
  private at = 0;
  private filled = 0;
  constructor(readonly channels: number, readonly rate: number, readonly seconds: number) {
    const frames = Math.max(1, Math.round(rate * seconds));
    this.data = Array.from({ length: channels }, () => new Float32Array(frames));
  }
  get capacity() {
    return this.data[0].length;
  }
  /** Seconds of audio held. */
  get held() {
    return this.filled / this.rate;
  }
  push(chunk: Float32Array[]) {
    const n = chunk[0]?.length ?? 0;
    const cap = this.capacity;
    for (let c = 0; c < this.channels; c++) {
      const src = chunk[c] ?? chunk[0];
      const dst = this.data[c];
      let from = Math.max(0, n - cap);
      let to = (this.at + from) % cap;
      while (from < n) {
        const run = Math.min(n - from, cap - to);
        dst.set(src.subarray(from, from + run), to);
        from += run;
        to = (to + run) % cap;
      }
    }
    this.at = (this.at + n) % cap;
    this.filled = Math.min(cap, this.filled + n);
  }
  /** The last `seconds` (all of it when longer than what is held), oldest first. */
  read(seconds = this.seconds): Float32Array[] {
    const n = Math.min(this.filled, Math.round(seconds * this.rate));
    const cap = this.capacity;
    const start = (this.at - n + cap) % cap;
    return this.data.map((d) => {
      const out = new Float32Array(n);
      const first = Math.min(n, cap - start);
      out.set(d.subarray(start, start + first), 0);
      if (first < n) out.set(d.subarray(0, n - first), first);
      return out;
    });
  }
  clear() {
    this.at = 0;
    this.filled = 0;
  }
}

/** Trims silence off both ends of captured audio (below thresholdDb), keeping `pad` seconds. */
export function trimCapture(ch: Float32Array[], rate: number, thresholdDb = -50, pad = 0.05): { channels: Float32Array[]; from: number } {
  const t = 10 ** (thresholdDb / 20);
  const n = ch[0]?.length ?? 0;
  let a = 0,
    b = n;
  const loud = (i: number) => ch.some((c) => Math.abs(c[i]) > t);
  while (a < n && !loud(a)) a++;
  while (b > a && !loud(b - 1)) b--;
  if (a >= b) return { channels: ch.map(() => new Float32Array(0)), from: 0 };
  const p = Math.round(pad * rate);
  a = Math.max(0, a - p);
  b = Math.min(n, b + p);
  return { channels: ch.map((c) => c.slice(a, b)), from: a / rate };
}

/* ---------------- Clip groups ---------------- */

/** The chain of groups a clip sits in, innermost first. */
export function groupChain(s: Pick<Session, "groups">, groupId: string | undefined): string[] {
  const out: string[] = [];
  let g = groupId;
  while (g && !out.includes(g) && out.length < 64) {
    out.push(g);
    g = s.groups?.find((x) => x.id === g)?.parent;
  }
  return out;
}

/** The outermost group of a clip, or undefined. */
export const topGroup = (s: Pick<Session, "groups">, c: Pick<Clip, "group">) => groupChain(s, c.group).at(-1);

/** Every group inside `groupId`, itself included. */
export function groupTree(s: Pick<Session, "groups">, groupId: string): Set<string> {
  const out = new Set([groupId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of s.groups ?? []) if (g.parent && out.has(g.parent) && !out.has(g.id)) out.add(g.id), (grew = true);
  }
  return out;
}

/** Clip ids in a group and its sub-groups, on every track. */
export function groupMembers(s: Session, groupId: string): string[] {
  const tree = groupTree(s, groupId);
  return s.tracks.flatMap((t) => t.clips.filter((c) => c.group && tree.has(c.group)).map((c) => c.id));
}

/** What a click on these clips selects: each clip with everything in its outermost group. */
export function expandToGroups(s: Session, ids: string[]): string[] {
  const out = new Set(ids);
  for (const t of s.tracks)
    for (const c of t.clips) {
      if (!ids.includes(c.id)) continue;
      const top = topGroup(s, c);
      if (top) for (const m of groupMembers(s, top)) out.add(m);
    }
  return [...out];
}

/** Groups clips (and the groups they are already in) into a new group. */
export function groupClips(s: Session, ids: string[], newId: IdFactory, name?: string): { session: Session; group?: string } {
  if (ids.length < 2) return { session: s };
  const id = newId();
  const picked = new Set(ids);
  const tops = new Set<string>();
  for (const t of s.tracks) for (const c of t.clips) if (picked.has(c.id)) {
    const top = topGroup(s, c);
    if (top) tops.add(top);
  }
  const count = (s.groups?.length ?? 0) + 1;
  const groups: ClipGroup[] = [...(s.groups ?? []).map((g) => (tops.has(g.id) ? { ...g, parent: id } : g)), { id, name: (name ?? "").trim().slice(0, 100) || "Group " + count }];
  return {
    group: id,
    session: {
      ...s,
      groups,
      tracks: s.tracks.map((t) => (t.clips.some((c) => picked.has(c.id) && !c.group) ? { ...t, clips: t.clips.map((c) => (picked.has(c.id) && !c.group ? { ...c, group: id } : c)) } : t)),
    },
  };
}

/** Removes one level of grouping: the group's clips and sub-groups move up to its parent. */
export function ungroup(s: Session, groupId: string): Session {
  const g = s.groups?.find((x) => x.id === groupId);
  if (!g) return s;
  const up = g.parent;
  return {
    ...s,
    groups: (s.groups ?? []).filter((x) => x.id !== groupId).map((x) => (x.parent === groupId ? { ...x, parent: up } : x)),
    tracks: s.tracks.map((t) =>
      t.clips.some((c) => c.group === groupId)
        ? {
            ...t,
            clips: t.clips.map((c) => {
              if (c.group !== groupId) return c;
              const rest = { ...c };
              if (up) rest.group = up;
              else delete rest.group;
              return rest;
            }),
          }
        : t,
    ),
  };
}

/** Drops groups no clip uses any more (directly or through sub-groups). */
export function pruneGroups(s: Session): Session {
  if (!s.groups?.length) {
    if (!s.groups) return s;
    const rest = { ...s };
    delete rest.groups;
    return rest;
  }
  const used = new Set<string>();
  for (const t of s.tracks) for (const c of t.clips) for (const g of groupChain(s, c.group)) used.add(g);
  const groups = s.groups.filter((g) => used.has(g.id));
  if (groups.length === s.groups.length) return s;
  const rest: Session = { ...s, groups };
  if (!groups.length) delete rest.groups;
  return rest;
}

/* ---------------- Apply in place ---------------- */

/**
 * The audio a clip plays: its window of the source with reverse, clip gain,
 * envelope and fades applied. The result is the clip's length, ready to stand
 * as a plain source.
 */
export function bakeClip(c: Clip, channels: Float32Array[], rate: number): Float32Array[] {
  const n = Math.max(1, Math.round(c.length * rate));
  const a = Math.round(c.offset * rate);
  return channels.map((src) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const j = c.reverse ? a + n - 1 - i : a + i;
      // The envelope runs on content time (source seconds), like playback does.
      const content = c.reverse ? c.offset + c.length - t : c.offset + t;
      const env = c.envelope?.length ? envelopeAt(c.envelope, content) : 1;
      out[i] = (src[j] ?? 0) * c.gain * env * fadeGain(c, t);
    }
    return out;
  });
}

/** Clip fields reset after its audio is baked: the new source holds exactly what the clip played. */
export function bakedClip(c: Clip, sourceId: string): Clip {
  const out: Clip = { ...c, sourceId, offset: 0, gain: 1, fadeIn: 0, fadeOut: 0 };
  delete out.envelope;
  delete out.reverse;
  delete out.link;
  return out;
}

/* ---------------- Tempo guides ---------------- */

/**
 * A tempo map that puts a bar line on every guide. Guides are timeline times
 * of bar starts; the stretch before the first becomes a pickup bar of its own
 * length. Each bar between two guides gets the tempo that fits it.
 */
export function tempoFromGuides(guides: number[], meter: [number, number]): { tempo: number; tempoMap: TempoChange[] } | null {
  const g = [...new Set(guides.map((x) => Math.round(x * 1e6) / 1e6))].filter((x) => x >= 0).sort((a, b) => a - b);
  if (g.length < 2) return null;
  const bpm = (len: number) => clamp((60 * meter[0] * (4 / meter[1])) / len, 20, 300);
  const bars: number[] = [];
  if (g[0] > 0.05) bars.push(g[0]);
  for (let i = 0; i + 1 < g.length; i++) bars.push(g[i + 1] - g[i]);
  const tempos = bars.map((len) => Math.round(bpm(len) * 1000) / 1000);
  const tempoMap: TempoChange[] = [];
  for (let i = 1; i < tempos.length; i++) if (Math.abs(tempos[i] - tempos[i - 1]) > 0.0005) tempoMap.push({ bar: i, tempo: tempos[i], meter });
  return { tempo: tempos[0], tempoMap };
}

/** The tempo implied by taps (seconds), as the median of the gaps, in BPM. */
export function tapTempo(taps: number[]): number | null {
  const t = [...taps].sort((a, b) => a - b);
  const gaps = t.slice(1).map((x, i) => x - t[i]).filter((x) => x > 0.15 && x < 3);
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  return Math.round((60 / gaps[Math.floor(gaps.length / 2)]) * 10) / 10;
}

/** For a track with its own tempo, the speed its audio needs to play in the session's tempo. */
export function fitSpeed(trackTempo: number, sessionTempo: number) {
  return clamp(sessionTempo / trackTempo, 0.25, 4);
}

/** Clips between two times on any track, for selecting a song part. */
export function clipsBetween(s: Session, from: number, to: number) {
  return s.tracks.flatMap((t) => t.clips.filter((c) => c.start < to && clipEnd(c) > from && !isMidi(c)).map((c) => c.id));
}

/* ---------------- Tempo from free playing ---------------- */

/**
 * Beat times that fit a list of onsets (seconds), for a performance played
 * without a click. The beat length starts at the most common gap between
 * onsets (folded into 0.3 to 1.2 s) and then follows the player: each beat
 * snaps to a nearby onset and the beat length drifts towards the gaps found.
 */
export function beatsFromOnsets(onsets: number[], length: number): number[] {
  const t = [...onsets].sort((a, b) => a - b);
  if (t.length < 4) return [];
  // Histogram of gaps (and their halves and doubles) in 10 ms bins.
  const bins = new Map<number, number>();
  // Only the opening onsets set the starting beat, so a performance that drifts later does not blur it.
  for (let i = 0; i + 1 < Math.min(t.length, 17); i++) {
    let g = t[i + 1] - t[i];
    if (g <= 0.02) continue;
    while (g < 0.3) g *= 2;
    while (g > 1.2) g /= 2;
    const k = Math.round(g * 100);
    bins.set(k, (bins.get(k) ?? 0) + 1);
  }
  let best = 50,
    score = -1;
  for (const [k, v] of bins) {
    const near = v + 0.5 * ((bins.get(k - 1) ?? 0) + (bins.get(k + 1) ?? 0));
    if (near > score) (score = near), (best = k);
  }
  let beat = best / 100;
  const beats: number[] = [t[0]];
  let at = t[0];
  let k = 1;
  while (at + beat < length + beat / 2 && beats.length < 100000) {
    const expect = at + beat;
    while (k < t.length && t[k] < expect - beat * 0.25) k++;
    const hit = k < t.length && Math.abs(t[k] - expect) < beat * 0.2 ? t[k] : null;
    const next = hit ?? expect;
    if (hit !== null) beat = clamp(beat * 0.8 + (hit - at) * 0.2, 0.2, 2);
    beats.push(next);
    at = next;
  }
  return beats.filter((x) => x <= length);
}

/** Bar-start guides from beat times: every `perBar` beats from the first downbeat. */
export function guidesFromBeats(beats: number[], perBar: number, downbeat = 0): number[] {
  return beats.filter((_, i) => i >= downbeat && (i - downbeat) % Math.max(1, perBar) === 0);
}

/* ---------------- Scrub ---------------- */

/** A short windowed grain of audio around `at` (seconds), for scrubbing: `dir` -1 plays it backwards. */
export function grain(ch: Float32Array[], rate: number, at: number, seconds = 0.06, dir = 1): Float32Array[] {
  const n = Math.max(2, Math.round(seconds * rate));
  const a = Math.round(at * rate - n / 2);
  return ch.map((c) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = dir < 0 ? a + n - 1 - i : a + i;
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      out[i] = (c[j] ?? 0) * w;
    }
    return out;
  });
}

/* ---------------- Stamp ---------------- */

/** Pastes copies of clips with their first start moved to `at` (stamp mode). Returns the new clip ids. */
export function stampClips(s: Session, ids: string[], at: number, newId: IdFactory): { session: Session; created: string[] } {
  const picked = s.tracks.flatMap((t) => t.clips.filter((c) => ids.includes(c.id)));
  if (!picked.length) return { session: s, created: [] };
  const first = Math.min(...picked.map((c) => c.start));
  const created: string[] = [];
  return {
    created,
    session: {
      ...s,
      tracks: s.tracks.map((t) => {
        const copies = t.clips.filter((c) => ids.includes(c.id)).map((c) => {
          const copy: Clip = { ...c, id: newId(), start: Math.max(0, at + c.start - first) };
          delete copy.link;
          delete copy.group;
          created.push(copy.id);
          return copy;
        });
        return copies.length ? { ...t, clips: [...t.clips, ...copies].sort((a, b) => a.start - b.start) } : t;
      }),
    },
  };
}

/* ---------- Gated rolling buffer ---------- */

export type GatedPiece = { id: number; at: number; channels: Float32Array[] };

/**
 * Keeps only the sound that crossed a threshold, as separate pieces (each a moment the gate
 * opened), up to `seconds` in all; the oldest pieces go first. The gate stays open for `hold`
 * seconds after the level drops, so words and notes are not chopped.
 */
export class GatedCapture {
  pieces: GatedPiece[] = [];
  private open: Float32Array[][] | null = null;
  private quiet = 0;
  private next = 1;
  private total = 0;
  constructor(
    readonly channels: number,
    readonly rate: number,
    public seconds: number,
    public thresholdDb = -40,
    public hold = 0.4,
  ) {}
  push(chunk: Float32Array[], now = Date.now()) {
    const n = chunk[0]?.length ?? 0;
    if (!n) return;
    const t = 10 ** (this.thresholdDb / 20);
    let peak = 0;
    for (const c of chunk) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(c[i]));
    const copy = Array.from({ length: this.channels }, (_, c) => (chunk[c] ?? chunk[0]).slice(0, n));
    if (peak >= t) {
      this.quiet = 0;
      if (!this.open) {
        this.open = [];
        this.pieces.push({ id: this.next++, at: now, channels: [] });
      }
    } else if (this.open) {
      this.quiet += n / this.rate;
      if (this.quiet > this.hold) {
        this.close();
        return;
      }
    }
    if (this.open) {
      this.open.push(copy);
      this.total += n;
      const piece = this.pieces[this.pieces.length - 1];
      piece.channels = joinChunks(this.open, this.channels);
      this.trim();
    }
  }
  private close() {
    this.open = null;
    this.quiet = 0;
  }
  private trim() {
    const cap = this.seconds * this.rate;
    while (this.total > cap && this.pieces.length > 1) {
      const gone = this.pieces.shift()!;
      this.total -= gone.channels[0]?.length ?? 0;
    }
  }
  take(id: number) {
    return this.pieces.find((p) => p.id === id);
  }
  clear() {
    this.pieces = [];
    this.open = null;
    this.total = 0;
  }
}

function joinChunks(chunks: Float32Array[][], channels: number) {
  const n = chunks.reduce((a, c) => a + c[0].length, 0);
  return Array.from({ length: channels }, (_, ch) => {
    const out = new Float32Array(n);
    let at = 0;
    for (const c of chunks) {
      out.set(c[ch], at);
      at += c[ch].length;
    }
    return out;
  });
}

/* ---------- Scrub mix and retrigger train ---------- */

type Lookup = (sourceId: string) => { channels: Float32Array[]; rate: number } | undefined;

/** A short stereo mix of every audible audio clip at a time, for scrubbing. */
export function scrubMix(s: Session, lookup: Lookup, time: number, seconds: number, rate: number): Float32Array[] {
  const n = Math.max(2, Math.round(seconds * rate));
  const out = [new Float32Array(n), new Float32Array(n)];
  const solo = s.tracks.some((t) => t.solo);
  for (const t of s.tracks) {
    if (t.mute || (solo && !t.solo) || t.kind !== "audio") continue;
    for (const c of t.clips) {
      if (c.mute || isMidi(c) || time < c.start || time >= clipEnd(c)) continue;
      const a = lookup(c.sourceId);
      if (!a) continue;
      const g = c.gain * t.volume;
      const from = (c.offset + (time - c.start)) * a.rate;
      for (let i = 0; i < n; i++) {
        const j = Math.floor(from + (i * a.rate) / rate);
        const k = c.reverse ? Math.round((2 * c.offset + c.length) * a.rate) - j : j;
        if (k < 0) continue;
        for (let ch = 0; ch < 2; ch++) {
          const src = a.channels[ch] ?? a.channels[0];
          if (k < src.length) out[ch][i] += src[k] * g;
        }
      }
    }
  }
  return out;
}

/**
 * The retrigger scrub: the first `period` seconds of `mix` repeated to fill `total`
 * seconds, each repeat with a tiny fade so it buzzes instead of clicking.
 */
export function retrigger(mix: Float32Array[], rate: number, period: number, total: number): Float32Array[] {
  const p = Math.max(1, Math.min(mix[0].length, Math.round(period * rate)));
  const n = Math.max(p, Math.round(total * rate));
  const edge = Math.min(Math.floor(p / 4), Math.round(0.002 * rate));
  return mix.map((src) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = i % p;
      const w = edge > 0 ? Math.min(1, j / edge, (p - 1 - j) / edge) : 1;
      out[i] = src[j] * w;
    }
    return out;
  });
}

/** Retrigger period from how far down a row the pointer is: 1 s at the top to 0.1 ms at the bottom. */
export const scrubPeriod = (depth: number) => 10 ** (-4 * clamp(depth, 0, 1));
