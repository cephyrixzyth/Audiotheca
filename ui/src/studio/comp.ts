/**
 * Comping: a track keeps the passes recorded over the same span as takes, and
 * its clips are the comp, built by swiping the best ranges from each take.
 * Everything here is pure.
 */
import type { IdFactory } from "./edit";
import { sortClips } from "./edit";
import type { Clip, Session, Take, Track } from "./model";
import { MIN_CLIP, clipEnd, isMidi, mapTrack } from "./model";

/** Crossfade laid on comp edges so swaps do not click. */
export const COMP_FADE = 0.005;

/** The part of a clip inside [from, to), or null. Fades are kept only where an edge survives. */
export function sliceClip(c: Clip, from: number, to: number, id: string): Clip | null {
  const a = Math.max(c.start, from),
    b = Math.min(clipEnd(c), to);
  if (b - a < MIN_CLIP) return null;
  const cutIn = a - c.start;
  const length = b - a;
  return {
    ...c,
    id,
    start: a,
    offset: c.offset + cutIn,
    length,
    fadeIn: cutIn > 1e-9 ? 0 : Math.min(c.fadeIn, length),
    fadeOut: b < clipEnd(c) - 1e-9 ? 0 : Math.min(c.fadeOut, length),
  };
}

/** Removes [from, to) from a list of clips, splitting clips that straddle an edge. */
export function clearRange(clips: Clip[], from: number, to: number, newId: IdFactory): Clip[] {
  if (to - from <= 0) return clips;
  const out: Clip[] = [];
  for (const c of clips) {
    if (clipEnd(c) <= from || c.start >= to) {
      out.push(c);
      continue;
    }
    const left = sliceClip(c, c.start, from, c.id);
    const right = sliceClip(c, to, clipEnd(c), left ? newId() : c.id);
    if (left) out.push(left);
    if (right) out.push(right);
  }
  return sortClips(out);
}

/** Copies the parts of clips inside [from, to). */
export function copyRange(clips: Clip[], from: number, to: number, newId: IdFactory): Clip[] {
  return clips.flatMap((c) => sliceClip(c, from, to, newId()) ?? []);
}

/** Short fades where comp pieces meet, so edits do not click. */
function edgeFades(clips: Clip[], from: number, to: number): Clip[] {
  return clips.map((c) => {
    let next = c;
    const near = (t: number) => Math.abs(t - from) < 1e-6 || Math.abs(t - to) < 1e-6;
    if (near(c.start) && c.fadeIn < COMP_FADE) next = { ...next, fadeIn: Math.min(COMP_FADE, c.length / 2) };
    if (near(clipEnd(c)) && c.fadeOut < COMP_FADE) next = { ...next, fadeOut: Math.min(COMP_FADE, c.length / 2) };
    return next;
  });
}

/** Puts a take's audio for [from, to) into the comp, replacing what the comp had there. */
export function compRange(s: Session, trackId: string, takeId: string, from: number, to: number, newId: IdFactory): Session {
  const a = Math.min(from, to),
    b = Math.max(from, to);
  return mapTrack(s, trackId, (t) => {
    const take = t.takes?.find((k) => k.id === takeId);
    if (!take || b - a < MIN_CLIP) return t;
    const pieces = copyRange(take.clips, a, b, newId);
    if (!pieces.length) return t;
    const kept = clearRange(t.clips, a, b, newId);
    return { ...t, clips: sortClips(edgeFades([...kept, ...pieces], a, b)) };
  });
}

/** Uses a whole take as the comp over the take's span. */
export function promoteTake(s: Session, trackId: string, takeId: string, newId: IdFactory): Session {
  const take = s.tracks.find((t) => t.id === trackId)?.takes?.find((k) => k.id === takeId);
  if (!take?.clips.length) return s;
  const from = Math.min(...take.clips.map((c) => c.start));
  const to = Math.max(...take.clips.map(clipEnd));
  return compRange(s, trackId, takeId, from, to, newId);
}

export function removeTake(s: Session, trackId: string, takeId: string): Session {
  return mapTrack(s, trackId, (t) => {
    const takes = (t.takes ?? []).filter((k) => k.id !== takeId);
    return { ...t, takes, showTakes: takes.length ? t.showTakes : false };
  });
}

/** Ranges of a take clip that the comp currently plays (same source, same alignment). */
export function usedRanges(track: Track, take: Clip): [number, number][] {
  const out: [number, number][] = [];
  const anchor = take.start - take.offset;
  for (const c of track.clips) {
    if (isMidi(c) || c.sourceId !== take.sourceId || Math.abs(c.start - c.offset - anchor) > 1e-4) continue;
    const a = Math.max(c.start, take.start),
      b = Math.min(clipEnd(c), clipEnd(take));
    if (b > a) out.push([a, b]);
  }
  return out;
}

/**
 * Turns one recording into takes. Without a loop the recording is one take.
 * With a loop, every pass through the loop range becomes its own take, all
 * reading the same recorded source at different offsets.
 */
export function passesFromRecording(
  clip: Clip,
  loop: { start: number; end: number } | null,
  newId: IdFactory,
): Clip[] {
  if (!loop || loop.end - loop.start < 0.05 || clip.start >= loop.end) return [clip];
  const span = loop.end - loop.start;
  const passes: Clip[] = [];
  // The first pass runs from where recording began to the loop end.
  let timeline = clip.start;
  let used = 0;
  while (used < clip.length - MIN_CLIP) {
    const end = passes.length === 0 ? loop.end : timeline + span;
    const length = Math.min(end - timeline, clip.length - used);
    if (length < MIN_CLIP) break;
    passes.push({ ...clip, id: passes.length ? newId() : clip.id, start: timeline, offset: clip.offset + used, length, fadeIn: 0, fadeOut: 0 });
    used += length;
    timeline = loop.start;
  }
  return passes;
}

/**
 * Punch in/out: only the part of each pass inside the punch range is kept,
 * with short fades at the punch points so the join does not click.
 */
export function punchPasses(passes: Clip[], punch: { start: number; end: number } | null): Clip[] {
  if (!punch || punch.end - punch.start < MIN_CLIP) return passes;
  return passes.flatMap((p) => {
    const cut = sliceClip(p, punch.start, punch.end, p.id);
    if (!cut) return [];
    const fade = Math.min(COMP_FADE * 2, cut.length / 2);
    return [{ ...cut, fadeIn: Math.abs(cut.start - punch.start) < 1e-6 ? fade : cut.fadeIn, fadeOut: Math.abs(clipEnd(cut) - punch.end) < 1e-6 ? fade : cut.fadeOut }];
  });
}

/**
 * Lands a recording on a track. Each pass becomes a take and the last full
 * pass becomes the comp over its range. What the comp held there before is
 * kept as a take too, so nothing is lost.
 */
export function landRecording(
  s: Session,
  trackId: string,
  recorded: Clip,
  loop: { start: number; end: number } | null,
  newId: IdFactory,
  name: (n: number) => string,
  punch: { start: number; end: number } | null = null,
): { session: Session; comp: string[] } {
  const passes = punchPasses(passesFromRecording(recorded, loop, newId), punch);
  if (!passes.length) return { session: s, comp: [] };
  const comp: string[] = [];
  const session = mapTrack(s, trackId, (t) => {
    const takes: Take[] = [...(t.takes ?? [])];
    let clips = t.clips;
    const from = Math.min(...passes.map((p) => p.start));
    const to = Math.max(...passes.map(clipEnd));
    const previous = copyRange(t.clips.filter((c) => !isMidi(c)), from, to, newId);
    if (previous.length) takes.push({ id: newId(), name: takes.length ? "Comp before take " + (takes.length + 1) : "Original", clips: previous });
    for (const p of passes) takes.push({ id: newId(), name: name(takes.length + 1), clips: [{ ...p, id: newId() }] });
    // The last pass, or the longest one when the last is a short tail.
    const full = passes.length > 1 && passes[passes.length - 1].length < passes[passes.length - 2].length - 0.05 ? passes[passes.length - 2] : passes[passes.length - 1];
    clips = clearRange(clips, full.start, clipEnd(full), newId);
    const placed = { ...full, id: newId() };
    comp.push(placed.id);
    clips = sortClips([...clips, placed]);
    const hasChoice = takes.length > 1;
    return { ...t, clips, takes: hasChoice ? takes : t.takes ?? [], showTakes: hasChoice ? true : t.showTakes };
  });
  return { session, comp };
}
