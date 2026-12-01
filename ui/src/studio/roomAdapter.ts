/**
 * The 3D listening room predates multi-clip tracks. It shows one speaker per
 * audio track and edits that track's focus clip (the selected clip on the
 * track, or its first clip). This adapter translates both ways.
 */
import type { Project as RoomProject, Track as RoomTrack } from "./session";
import type { Session, Track, Clip } from "./model";
import { sourceOf } from "./model";
import { trimEnd, trimStart } from "./edit";

export function focusClip(track: Track, selected: string[]): Clip | undefined {
  return track.clips.find((c) => selected.includes(c.id)) ?? track.clips[0];
}

export function roomProject(s: Session, selected: string[]): RoomProject {
  return {
    version: 1,
    name: s.name,
    tracks: s.tracks
      .filter((t) => t.kind === "audio")
      .map((t): RoomTrack => {
        const c = focusClip(t, selected);
        const duration = c ? (sourceOf(s, c.sourceId)?.duration ?? c.length) : 1;
        return {
          id: t.id,
          name: t.name,
          duration,
          start: c ? c.offset : 0,
          end: c ? c.offset + c.length : duration,
          offset: c ? c.start : 0,
          volume: Math.min(1.5, t.volume),
          mute: t.mute,
          solo: t.solo,
          position: t.position,
          color: t.color,
        };
      }),
  };
}

/** Applies a room drag (position, gain or trim handles) to the session. */
export function applyRoomPatch(s: Session, trackId: string, patch: Partial<RoomTrack>, selected: string[]): Session {
  const track = s.tracks.find((t) => t.id === trackId);
  if (!track) return s;
  let next = s;
  if (patch.position || patch.volume !== undefined) {
    next = {
      ...next,
      tracks: next.tracks.map((t) =>
        t.id === trackId
          ? {
              ...t,
              ...(patch.position ? { position: patch.position, panMode: "3d" as const } : {}),
              ...(patch.volume !== undefined ? { volume: patch.volume } : {}),
            }
          : t,
      ),
    };
  }
  const c = focusClip(track, selected);
  if (c && patch.start !== undefined) next = trimStart(next, c.id, c.start + (patch.start - c.offset));
  if (c && patch.end !== undefined) {
    const now = next.tracks.find((t) => t.id === trackId)?.clips.find((x) => x.id === c.id);
    if (now) next = trimEnd(next, c.id, now.start + (patch.end - now.offset));
  }
  return next;
}

/** Audio for the room's waveform display. */
export function roomBuffer(s: Session, trackId: string, selected: string[], bank: Map<string, AudioBuffer>) {
  const t = s.tracks.find((x) => x.id === trackId);
  const c = t && focusClip(t, selected);
  return c ? bank.get(c.sourceId) : undefined;
}
