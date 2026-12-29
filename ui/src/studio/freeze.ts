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
import { blockTracks } from "./blocks";
import type { BlockScope } from "./blocks";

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

/** Whether a timeline block acts on the track. */
const covers = (s: Pick<Session, "tracks">, b: BlockScope, t: Track) => blockTracks(s, b).some((x) => x.id === t.id);

/** What a freeze was rendered from. */
export function freezeKey(s: Pick<Session, "tempo" | "meter" | "tempoMap" | "tracks" | "blocks" | "modulators">, t: Track): string {
  // Effect blocks and effect-control automation blocks over the track are part of its frozen sound,
  // and so are modulators that move its inserts.
  const fxBlocks = (s.blocks?.fx ?? []).filter((b) => covers(s, b, t)).map(({ name: _n, bake: _b, ...b }) => b);
  const fxAuto = (s.blocks?.automation ?? []).filter((b) => b.param.startsWith("fx:") && covers(s, b, t)).map(({ name: _n, ...b }) => b);
  const mods = (s.modulators ?? []).filter((m) => m.targets.some((x) => x.strip === t.id && x.param.startsWith("fx:")));
  return hash(JSON.stringify([
    fxBlocks,
    fxAuto,
    mods,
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
  const frozenIds = new Set<string>();
  const tracks = s.tracks.map((t) => {
    if (freezeState(s, t) !== "frozen") return t;
    const source = sourceOf(s, t.freeze!.sourceId)!;
    changed = true;
    const clip: Clip = { ...newClip(t.id + ":frozen", source, t.freeze!.start), name: t.name + " (frozen)" };
    const keep: AutomationLane[] = t.automation.filter((l) => !l.param.startsWith("fx:"));
    const frozen: Track = { ...t, kind: "audio", clips: [clip], inserts: [], automation: keep, takes: undefined };
    frozenIds.add(t.id);
    delete frozen.instrument;
    delete frozen.choke;
    return frozen;
  });
  if (!changed) return s;
  const out: Session = { ...s, tracks };
  if (s.blocks) {
    // The frozen audio already has the effect blocks over it (and their effect-control automation)
    // rendered in, so those blocks leave the frozen tracks out. Fader, pan, mute and send blocks still apply.
    const without = <B extends BlockScope>(b: B): B => {
      const ids = blockTracks(s, b).map((x) => x.id);
      if (!ids.some((id) => frozenIds.has(id))) return b;
      return { ...b, scope: "tracks", under: undefined, tracks: ids.filter((id) => !frozenIds.has(id)) };
    };
    out.blocks = {
      ...s.blocks,
      fx: s.blocks.fx.map(without),
      automation: s.blocks.automation.map((b) => (b.param.startsWith("fx:") ? without(b) : b)),
    };
  }
  return out;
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
