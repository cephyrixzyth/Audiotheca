/**
 * Linked clips: copies that share their contents. Editing the notes, gain,
 * fades, trim, direction or audio of one clip makes the same edit to every
 * clip that carries its link id; moving a clip moves only that clip.
 */
import type { Clip, Session } from "./model";
import { sortClips, unlinked } from "./edit";
import type { IdFactory } from "./edit";
import { clipEnd } from "./model";

/** Fields that belong to a clip's contents rather than its place on the timeline. */
const CONTENT = ["sourceId", "offset", "length", "gain", "fadeIn", "fadeOut", "fadeInShape", "fadeOutShape", "reverse", "notes", "envelope", "pattern"] as const;

function sameContent(a: Clip, b: Clip) {
  return CONTENT.every((k) => a[k] === b[k]);
}

/**
 * Copies content edits made between `before` and `after` onto linked clips.
 * When a trim moved a clip's start along with its offset, linked clips move
 * their start by the same amount so their audio stays where it was.
 */
export function propagateLinks(before: Session, after: Session): Session {
  if (!after.tracks.some((t) => t.clips.some((c) => c.link))) return after;
  const old = new Map<string, Clip>();
  for (const t of before.tracks) for (const c of t.clips) old.set(c.id, c);
  const winners = new Map<string, { clip: Clip; shift: number }>();
  for (const t of after.tracks)
    for (const c of t.clips) {
      if (!c.link || winners.has(c.link)) continue;
      const prev = old.get(c.id);
      if (!prev || prev.link !== c.link || sameContent(prev, c)) continue;
      winners.set(c.link, { clip: c, shift: prev.offset !== c.offset ? c.start - prev.start : 0 });
    }
  if (!winners.size) return after;
  let touched = false;
  const tracks = after.tracks.map((t) => {
    let changed = false;
    const clips = t.clips.map((c) => {
      const w = c.link ? winners.get(c.link) : undefined;
      if (!w || w.clip.id === c.id || sameContent(c, w.clip)) return c;
      changed = true;
      const next: Clip = { ...c, start: Math.max(0, c.start + w.shift) };
      for (const k of CONTENT) {
        if (w.clip[k] === undefined) delete next[k];
        else (next as Record<string, unknown>)[k] = w.clip[k];
      }
      return next;
    });
    if (!changed) return t;
    touched = true;
    return { ...t, clips: sortClips(clips) };
  });
  return touched ? { ...after, tracks } : after;
}

/** Duplicates the selection after itself as linked copies. */
export function duplicateLinked(s: Session, ids: string[], newId: IdFactory) {
  const picked = s.tracks.flatMap((t) => t.clips.filter((c) => ids.includes(c.id)));
  if (!picked.length) return { session: s, created: [] as string[] };
  const span = Math.max(...picked.map(clipEnd)) - Math.min(...picked.map((c) => c.start));
  const links = new Map(picked.map((c) => [c.id, c.link ?? newId()]));
  const created: string[] = [];
  const session = {
    ...s,
    tracks: s.tracks.map((t) => {
      if (!t.clips.some((c) => links.has(c.id))) return t;
      const copies: Clip[] = [];
      const clips = t.clips.map((c) => {
        const link = links.get(c.id);
        if (!link) return c;
        const copy = { ...c, id: newId(), start: c.start + span, link };
        created.push(copy.id);
        copies.push(copy);
        return { ...c, link };
      });
      return { ...t, clips: sortClips([...clips, ...copies]) };
    }),
  };
  return { session, created };
}

/** Makes clips independent again. A link left with one clip is dropped too. */
export function unlinkClips(s: Session, ids: string[]): Session {
  const count = new Map<string, number>();
  for (const t of s.tracks) for (const c of t.clips) if (c.link && !ids.includes(c.id)) count.set(c.link, (count.get(c.link) ?? 0) + 1);
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      if (!t.clips.some((c) => c.link && (ids.includes(c.id) || count.get(c.link) === 1))) return t;
      return {
        ...t,
        clips: t.clips.map((c) => (!c.link || (!ids.includes(c.id) && count.get(c.link) !== 1) ? c : unlinked(c))),
      };
    }),
  };
}

/** How many clips share this clip's link (1 when it has none). */
export function linkCount(s: Session, clip: Clip) {
  if (!clip.link) return 1;
  return s.tracks.reduce((n, t) => n + t.clips.filter((c) => c.link === clip.link).length, 0);
}

const reversed = new WeakMap<AudioBuffer, AudioBuffer>();

/** A cached backwards copy of a buffer, for reversed clips. */
export function reversedBuffer(buffer: AudioBuffer): AudioBuffer {
  const hit = reversed.get(buffer);
  if (hit) return hit;
  const out = new AudioBuffer({ length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const a = buffer.getChannelData(ch);
    const b = out.getChannelData(ch);
    for (let i = 0, n = a.length; i < n; i++) b[i] = a[n - 1 - i];
  }
  reversed.set(buffer, out);
  return out;
}
