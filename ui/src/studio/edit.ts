/** Clip editing operations. Each takes a session and returns a new one (pure). */
import { shiftAutomation } from "./automation";
import type { Clip, Session, Source, Track } from "./model";
import { MAX_TIME, MIN_CLIP, clamp, clipEnd, holdsClips, includeOriginals, isMidi, normalizeClip, sourceOf, usedSources } from "./model";

export type IdFactory = () => string;

function mapClips(s: Session, fn: (c: Clip, t: Track) => Clip | Clip[] | null): Session {
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      let changed = false;
      const clips: Clip[] = [];
      for (const c of t.clips) {
        const r = fn(c, t);
        if (r !== c) changed = true;
        if (Array.isArray(r)) clips.push(...r);
        else if (r) clips.push(r);
      }
      return changed ? { ...t, clips: sortClips(clips) } : t;
    }),
  };
}

export const sortClips = (clips: Clip[]) => [...clips].sort((a, b) => a.start - b.start);

/** A clip without its link to linked copies. */
export function unlinked(c: Clip): Clip {
  if (!c.link) return c;
  const rest = { ...c };
  delete rest.link;
  return rest;
}

/** Splits each listed clip that the time falls inside. Returns the ids of the new right-hand halves. */
export function splitClips(s: Session, ids: string[], time: number, newId: IdFactory) {
  const created: string[] = [];
  const session = mapClips(s, (c) => {
    if (!ids.includes(c.id) || time <= c.start + MIN_CLIP || time >= clipEnd(c) - MIN_CLIP) return c;
    const cut = time - c.start;
    // Halves of a linked clip no longer share their contents with its copies.
    const left: Clip = unlinked({ ...c, length: cut, fadeOut: Math.min(c.fadeOut, 0) });
    left.fadeIn = Math.min(left.fadeIn, cut);
    const right: Clip = unlinked({
      ...c,
      id: newId(),
      start: time,
      offset: c.offset + cut,
      length: c.length - cut,
      fadeIn: 0,
      fadeOut: Math.min(c.fadeOut, c.length - cut),
    });
    created.push(right.id);
    return [left, right];
  });
  return { session, created };
}

/** Clips under a time on the given tracks (used by split with no clip selected). */
export function clipsAt(s: Session, trackIds: string[], time: number) {
  return s.tracks
    .filter((t) => trackIds.includes(t.id))
    .flatMap((t) => t.clips.filter((c) => c.start < time && clipEnd(c) > time).map((c) => c.id));
}

export function deleteClips(s: Session, ids: string[], shuffle = false): Session {
  if (!shuffle) return mapClips(s, (c) => (ids.includes(c.id) ? null : c));
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      const removed = t.clips.filter((c) => ids.includes(c.id)).sort((a, b) => b.start - a.start);
      if (!removed.length) return t;
      let clips = t.clips.filter((c) => !ids.includes(c.id));
      let automation = t.automation;
      for (const r of removed) {
        clips = clips.map((c) => (c.start >= clipEnd(r) - 1e-9 ? { ...c, start: c.start - r.length } : c));
        automation = shiftAutomation(automation, clipEnd(r), -r.length);
      }
      return { ...t, clips: sortClips(clips), automation };
    }),
  };
}

/**
 * Moves clips in time and, with trackShift, to other audio tracks. The group
 * keeps its shape: it stops at zero rather than squashing together.
 */
export function moveClips(s: Session, ids: string[], delta: number, trackShift = 0): Session {
  const moving = s.tracks.flatMap((t) => t.clips.filter((c) => ids.includes(c.id)));
  if (!moving.length) return s;
  const earliest = Math.min(...moving.map((c) => c.start));
  const d = Math.max(delta, -earliest);
  // Clips move between tracks of their own kind: audio to audio, MIDI to MIDI.
  const midi = moving.every(isMidi);
  const mixed = !midi && moving.some(isMidi);
  const lanes = s.tracks.filter((t) => t.kind === (midi ? "midi" : "audio")).map((t) => t.id);
  const indexes = s.tracks
    .filter((t) => t.clips.some((c) => ids.includes(c.id)))
    .map((t) => lanes.indexOf(t.id));
  const shift = mixed || indexes.includes(-1) ? 0 : clamp(trackShift, -Math.min(...indexes), lanes.length - 1 - Math.max(...indexes));
  const destination = new Map<string, Clip[]>();
  const tracks = s.tracks.map((t) => {
    const keep: Clip[] = [];
    for (const c of t.clips) {
      if (!ids.includes(c.id)) {
        keep.push(c);
        continue;
      }
      const moved = { ...c, start: c.start + d };
      const target = shift ? lanes[lanes.indexOf(t.id) + shift] : t.id;
      if (target === t.id) keep.push(moved);
      else destination.set(target, [...(destination.get(target) ?? []), moved]);
    }
    return { ...t, clips: keep };
  });
  return {
    ...s,
    tracks: tracks.map((t) =>
      destination.has(t.id) || t.clips.some((c) => ids.includes(c.id))
        ? { ...t, clips: sortClips([...t.clips, ...(destination.get(t.id) ?? [])]) }
        : t,
    ),
  };
}

/** Moves a clip's left edge, keeping its audio anchored to the timeline. */
export function trimStart(s: Session, id: string, newStart: number): Session {
  return mapClips(s, (c) => {
    if (c.id !== id) return c;
    const d = clamp(newStart - c.start, -c.offset, c.length - MIN_CLIP);
    const d2 = Math.max(d, -c.start);
    return normalizeClip(
      { ...c, start: c.start + d2, offset: c.offset + d2, length: c.length - d2, fadeIn: Math.max(0, c.fadeIn - Math.max(0, d2)) },
      sourceOf(s, c.sourceId),
    );
  });
}

export function trimEnd(s: Session, id: string, newEnd: number): Session {
  return mapClips(s, (c) => {
    if (c.id !== id) return c;
    const src = sourceOf(s, c.sourceId);
    const max = isMidi(c) ? MAX_TIME - c.start : (src?.duration ?? c.offset + c.length) - c.offset;
    const length = clamp(newEnd - c.start, MIN_CLIP, max);
    return normalizeClip({ ...c, length, fadeOut: Math.min(c.fadeOut, length) }, src);
  });
}

/** Duplicates the selection directly after itself on the same tracks. */
export function duplicateClips(s: Session, ids: string[], newId: IdFactory) {
  const picked = s.tracks.flatMap((t) => t.clips.filter((c) => ids.includes(c.id)));
  if (!picked.length) return { session: s, created: [] as string[] };
  const span = Math.max(...picked.map(clipEnd)) - Math.min(...picked.map((c) => c.start));
  const created: string[] = [];
  const session = {
    ...s,
    tracks: s.tracks.map((t) => {
      const copies = t.clips
        .filter((c) => ids.includes(c.id))
        .map((c) => {
          const copy = { ...unlinked(c), id: newId(), start: c.start + span };
          created.push(copy.id);
          return copy;
        });
      return copies.length ? { ...t, clips: sortClips([...t.clips, ...copies]) } : t;
    }),
  };
  return { session, created };
}

export type Clipboard = { items: { lane: number; clip: Clip }[]; span: number; sources: Source[] };

export function copyClips(s: Session, ids: string[]): Clipboard | null {
  const audio = s.tracks.filter(holdsClips);
  const items = audio.flatMap((t, lane) => t.clips.filter((c) => ids.includes(c.id)).map((clip) => ({ lane, clip })));
  if (!items.length) return null;
  const first = Math.min(...items.map((x) => x.clip.start));
  const topLane = Math.min(...items.map((x) => x.lane));
  const needed = includeOriginals(s.sources, new Set(items.map(({ clip }) => clip.sourceId)));
  return {
    sources: s.sources.filter((source) => needed.has(source.id)),
    span: Math.max(...items.map((x) => clipEnd(x.clip))) - first,
    items: items.map(({ lane, clip }) => ({ lane: lane - topLane, clip: { ...clip, start: clip.start - first } })),
  };
}

/** Pastes at a time onto a track (and the tracks below it for multi-track copies). */
export function pasteClips(
  s: Session,
  board: Clipboard,
  trackId: string,
  time: number,
  newId: IdFactory,
  shuffle = false,
) {
  const lanes = s.tracks.filter(holdsClips);
  const base = Math.max(0, lanes.findIndex((t) => t.id === trackId));
  const created: string[] = [];
  const byTrack = new Map<string, Clip[]>();
  for (const { lane, clip } of board.items) {
    const track = lanes[base + lane];
    // MIDI clips only land on MIDI tracks and audio clips on audio tracks.
    if (!track || track.kind !== (isMidi(clip) ? "midi" : "audio")) continue;
    if (!isMidi(clip) && !board.sources.some((source) => source.id === clip.sourceId)) continue;
    const target = track.id;
    const c = { ...unlinked(clip), id: newId(), start: time + clip.start };
    created.push(c.id);
    byTrack.set(target, [...(byTrack.get(target) ?? []), c]);
  }
  const session = {
    ...s,
    sources: [...s.sources, ...board.sources.filter((source) => !sourceOf(s, source.id))],
    tracks: s.tracks.map((t) => {
      const add = byTrack.get(t.id);
      if (!add) return t;
      const existing = shuffle
        ? t.clips.map((c) => (c.start >= time - 1e-9 ? { ...c, start: c.start + board.span } : c))
        : t.clips;
      return {
        ...t,
        clips: sortClips([...existing, ...add]),
        automation: shuffle ? shiftAutomation(t.automation, time, board.span) : t.automation,
      };
    }),
  };
  return { session, created };
}

/**
 * Crossfades neighbouring clips on a track. Clips that overlap fade across the
 * overlap; clips that butt together are extended into each other by half the
 * length on each side, as far as their sources allow.
 */
export function crossfade(s: Session, ids: string[], length: number): Session {
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      const clips = sortClips(t.clips);
      let changed = false;
      for (let i = 0; i + 1 < clips.length; i++) {
        const a = clips[i],
          b = clips[i + 1];
        if (!ids.includes(a.id) && !ids.includes(b.id)) continue;
        if (isMidi(a) || isMidi(b)) continue;
        let overlap = clipEnd(a) - b.start;
        if (overlap < -1e-6) continue;
        if (overlap < MIN_CLIP) {
          const half = length / 2;
          const room = (sourceOf(s, a.sourceId)?.duration ?? 0) - a.offset - a.length;
          const extendA = clamp(half, 0, room);
          const extendB = clamp(half, 0, Math.min(b.offset, b.start));
          clips[i] = { ...a, length: a.length + extendA };
          clips[i + 1] = { ...b, start: b.start - extendB, offset: b.offset - extendB, length: b.length + extendB };
          overlap = extendA + extendB;
        }
        if (overlap < MIN_CLIP) continue;
        const fa = clips[i],
          fb = clips[i + 1];
        clips[i] = normalizeClip({ ...fa, fadeOut: Math.min(overlap, fa.length - fa.fadeIn) }, sourceOf(s, fa.sourceId));
        clips[i + 1] = normalizeClip({ ...fb, fadeIn: Math.min(overlap, fb.length) }, sourceOf(s, fb.sourceId));
        changed = true;
      }
      return changed ? { ...t, clips } : t;
    }),
  };
}

/** Removes sources that nothing uses any more (clips, takes, the video or a stretch's original). */
export function pruneSources(s: Session): Session {
  const used = usedSources(s);
  return s.sources.every((x) => used.has(x.id)) ? s : { ...s, sources: s.sources.filter((x) => used.has(x.id)) };
}

/** Gain of a clip's fade envelope at a time inside the clip (0..1). */
export function fadeGain(c: Clip, at: number): number {
  let g = 1;
  if (c.fadeIn > 0 && at < c.fadeIn) g *= shape(c.fadeInShape, clamp(at / c.fadeIn, 0, 1));
  const fromEnd = c.length - at;
  if (c.fadeOut > 0 && fromEnd < c.fadeOut) g *= shape(c.fadeOutShape, clamp(fromEnd / c.fadeOut, 0, 1));
  return g;
}

/** Rising fade curve for x in 0..1. */
export function shape(kind: Clip["fadeInShape"], x: number): number {
  switch (kind) {
    case "linear":
      return x;
    case "equalPower":
      return Math.sin((x * Math.PI) / 2);
    case "exponential":
      return x <= 0 ? 0 : (10 ** (3 * x) - 1) / 999;
    case "sCurve":
      return 0.5 - 0.5 * Math.cos(Math.PI * x);
  }
}

/** Samples a fade for Web Audio's setValueCurveAtTime. */
export function fadeCurve(kind: Clip["fadeInShape"], from: number, to: number, rising: boolean, gain: number, points = 64) {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = from + ((to - from) * i) / (points - 1);
    curve[i] = gain * shape(kind, rising ? x : 1 - x);
  }
  return curve;
}

/**
 * Opens a gap of `length` seconds at `at` on every track: clips under the
 * point are split, and clips, automation and markers after it move later.
 */
export function insertTime(s: Session, at: number, length: number, newId: IdFactory): Session {
  if (length <= 0) return s;
  const crossing = s.tracks.flatMap((t) => t.clips.filter((c) => c.start < at && clipEnd(c) > at).map((c) => c.id));
  const cut = splitClips(s, crossing, at, newId).session;
  return {
    ...cut,
    tracks: cut.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => (c.start >= at - 1e-9 ? { ...c, start: Math.min(MAX_TIME, c.start + length) } : c)),
      automation: shiftAutomation(t.automation, at, length),
    })),
    master: { ...cut.master, automation: shiftAutomation(cut.master.automation, at, length) },
    markers: cut.markers.map((m) => (m.time >= at ? { ...m, time: m.time + length } : m)),
    ...(cut.comments ? { comments: cut.comments.map((c) => (c.time >= at ? { ...c, time: c.time + length, ...(c.end !== undefined ? { end: c.end + length } : {}) } : c)) } : {}),
    ...(cut.adr ? { adr: cut.adr.map((c) => (c.start >= at ? { ...c, start: c.start + length, end: c.end + length } : c)) } : {}),
    ...(cut.video && cut.video.start >= at ? { video: { ...cut.video, start: cut.video.start + length } } : {}),
  };
}

/**
 * Removes the span [at, at + length) from every track and closes the gap:
 * clips are cut at both edges, what lies inside is deleted, and everything
 * after moves earlier.
 */
export function removeTime(s: Session, at: number, length: number, newId: IdFactory): Session {
  if (length <= 0) return s;
  const end = at + length;
  const edge = (x: Session, time: number) =>
    splitClips(x, x.tracks.flatMap((t) => t.clips.filter((c) => c.start < time && clipEnd(c) > time).map((c) => c.id)), time, newId).session;
  const cut = edge(edge(s, at), end);
  return {
    ...cut,
    tracks: cut.tracks.map((t) => ({
      ...t,
      clips: t.clips
        .filter((c) => c.start < at - 1e-9 || c.start >= end - 1e-9)
        .map((c) => (c.start >= end - 1e-9 ? { ...c, start: Math.max(0, c.start - length) } : c)),
      automation: shiftAutomation(t.automation, end, -length),
    })),
    master: { ...cut.master, automation: shiftAutomation(cut.master.automation, end, -length) },
    markers: cut.markers.filter((m) => m.time < at || m.time >= end).map((m) => (m.time >= end ? { ...m, time: m.time - length } : m)),
    ...(cut.comments ? { comments: cut.comments.map((c) => (c.time >= end ? { ...c, time: c.time - length, ...(c.end !== undefined ? { end: c.end - length } : {}) } : c.time >= at ? { ...c, time: at } : c)) } : {}),
    ...(cut.adr ? { adr: cut.adr.map((c) => (c.start >= end ? { ...c, start: c.start - length, end: c.end - length } : c)) } : {}),
    ...(cut.video && cut.video.start >= end ? { video: { ...cut.video, start: cut.video.start - length } } : {}),
  };
}
