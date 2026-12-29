/**
 * Track freeze: a track's clips, instrument and insert effects rendered once
 * to audio, so playback costs one clip instead of the whole chain. The
 * original track stays in the document; the freeze only stands in for it
 * while nothing it was rendered from has changed. Editing the clips, the
 * inserts, the instrument or the tempo makes the freeze stale and playback
 * goes back to the live track by itself (auto-unfreeze).
 */
import type { AutomationLane, Clip, Session, Track } from "./model";
import { newClip, sourceOf } from "./model";

/** FNV-1a over a string, as hex (two 32-bit lanes, enough to tell edits apart). */
function hash(text: string) {
  let a = 0x811c9dc5,
    b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c ^ (a >>> 7), 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** What a freeze was rendered from. */
export function freezeKey(s: Pick<Session, "tempo" | "meter" | "tempoMap">, t: Track): string {
  return hash(JSON.stringify([
    t.kind,
    t.clips,
    t.inserts,
    t.instrument ?? null,
    t.choke ?? 0,
    t.phase,
    t.automation.filter((l) => l.param.startsWith("fx:")),
    t.automationMode,
    t.tempo ?? 0,
    s.tempo,
    s.meter,
    s.tempoMap ?? [],
  ]));
}

export type FreezeState = "none" | "frozen" | "stale";

export function freezeState(s: Session, t: Track): FreezeState {
  if (!t.freeze) return "none";
  return t.freeze.key === freezeKey(s, t) && sourceOf(s, t.freeze.sourceId) ? "frozen" : "stale";
}

/** The track a freeze render needs: pre-fader, centred, no sends, on its own. */
export function freezeRenderTrack(t: Track): Track {
  const rest = { ...t };
  delete rest.freeze;
  return {
    ...rest,
    volume: 1,
    pan: 0,
    panMode: "stereo",
    mute: false,
    solo: false,
    sends: [],
    output: "master",
    automation: t.automation.filter((l) => l.param.startsWith("fx:")),
  };
}

/** Where the frozen audio begins on the timeline. */
export function freezeStart(t: Track) {
  const live = t.clips.filter((c) => !c.mute);
  return live.length ? Math.min(...live.map((c) => c.start)) : 0;
}

/**
 * The session as the mix engine should play it: each track with a current
 * freeze plays its frozen audio through the fader, pan and sends only.
 */
export function playableSession(s: Session): Session {
  if (!s.tracks.some((t) => t.freeze)) return s;
  let changed = false;
  const tracks = s.tracks.map((t) => {
    if (freezeState(s, t) !== "frozen") return t;
    const source = sourceOf(s, t.freeze!.sourceId)!;
    changed = true;
    const clip: Clip = { ...newClip(t.id + ":frozen", source, t.freeze!.start), name: t.name + " (frozen)" };
    const keep: AutomationLane[] = t.automation.filter((l) => !l.param.startsWith("fx:"));
    const frozen: Track = { ...t, kind: "audio", clips: [clip], inserts: [], automation: keep, takes: undefined };
    delete frozen.instrument;
    delete frozen.choke;
    return frozen;
  });
  return changed ? { ...s, tracks } : s;
}

/** Drops a track's freeze (unfreeze). */
export function unfreeze(s: Session, trackId: string): Session {
  return {
    ...s,
    tracks: s.tracks.map((t) => {
      if (t.id !== trackId || !t.freeze) return t;
      const rest = { ...t };
      delete rest.freeze;
      return rest;
    }),
  };
}
