import { normalizeClip } from "./model";
import type { Clip, Session, Source } from "./model";

/** The Library file a clip's audio came from, if any (renders follow their origin back). */
export function libraryPathOf(s: Session, clip: Clip): string | undefined {
  const seen = new Set<string>();
  let source = s.sources.find((x) => x.id === clip.sourceId);
  while (source && !source.library && !seen.has(source.id)) {
    seen.add(source.id);
    const from = source.origin?.from ?? source.script?.from ?? source.plugins?.from ?? source.repair?.from;
    source = from ? s.sources.find((x) => x.id === from) : undefined;
  }
  return source?.library;
}

/**
 * Points a clip (and its linked copies) at new audio. Start, gain, fades,
 * reverse and envelope stay; the clip plays the new sound from its start,
 * no longer than before and no longer than the new sound.
 */
export function swapClipSource(s: Session, clipId: string, source: Source, name = source.name): Session {
  const clip = s.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip) return s;
  const hit = (c: Clip) => c.id === clipId || (!!clip.link && c.link === clip.link);
  const withSource = s.sources.some((x) => x.id === source.id) ? s.sources : [...s.sources, source];
  return {
    ...s,
    sources: withSource,
    tracks: s.tracks.map((t) =>
      t.clips.some(hit)
        ? {
            ...t,
            clips: t.clips.map((c) =>
              hit(c)
                ? normalizeClip({ ...c, sourceId: source.id, name, offset: 0, length: Math.min(c.length, source.duration) }, source)
                : c,
            ),
          }
        : t,
    ),
  };
}
