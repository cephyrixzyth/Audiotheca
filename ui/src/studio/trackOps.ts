/** Whole-track edits used by the Studio's right-click menus. Pure: each returns a new session. */
import { MASTER } from "./model";
import type { Session, Track } from "./model";

/**
 * A copy of a track right under it, with new ids for its clips, lanes, inserts
 * and sends. Linked clips stay linked to their originals; takes are not copied.
 */
export function duplicateTrack(s: Session, id: string, newId: () => string): { session: Session; track?: Track } {
  const i = s.tracks.findIndex((t) => t.id === id);
  if (i < 0) return { session: s };
  const t = s.tracks[i];
  const copy: Track = {
    ...t,
    id: newId(),
    name: t.name + " copy",
    clips: t.clips.map((c) => ({ ...c, id: newId() })),
    inserts: t.inserts.map((e) => ({ ...e, id: newId(), params: { ...e.params } })),
    sends: t.sends.map((x) => ({ ...x, id: newId() })),
    automation: [],
    armed: false,
    solo: false,
  };
  // Send and effect lanes name their send or effect by id, so they follow the new ids.
  const sendIds = new Map(t.sends.map((x, n) => [x.id, copy.sends[n].id]));
  const fxIds = new Map(t.inserts.map((x, n) => [x.id, copy.inserts[n].id]));
  const param = (p: string) => {
    if (p.startsWith("send:")) return "send:" + (sendIds.get(p.slice(5)) ?? p.slice(5));
    const fx = /^fx:([^:]+):(.*)$/.exec(p);
    return fx ? `fx:${fxIds.get(fx[1]) ?? fx[1]}:${fx[2]}` : p;
  };
  copy.automation = t.automation.map((l) => ({ ...l, id: newId(), param: param(l.param), points: l.points.map((p) => ({ ...p })) }));
  delete copy.takes;
  delete copy.showTakes;
  const tracks = [...s.tracks.slice(0, i + 1), copy, ...s.tracks.slice(i + 1)];
  return { session: { ...s, tracks }, track: copy };
}

/** Moves a track up (-1) or down (1) in the list; nothing happens at either end. */
export function moveTrack(s: Session, id: string, by: number): Session {
  const i = s.tracks.findIndex((t) => t.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= s.tracks.length || j === i) return s;
  const tracks = [...s.tracks];
  const [t] = tracks.splice(i, 1);
  tracks.splice(j, 0, t);
  return { ...s, tracks };
}

/** Removes a track; anything routed or sent to it goes back to the master. */
export function removeTrack(s: Session, id: string): Session {
  if (!s.tracks.some((t) => t.id === id)) return s;
  const tracks = s.tracks
    .filter((x) => x.id !== id)
    .map((x) => ({
      ...x,
      output: x.output === id ? MASTER : x.output,
      sends: x.sends.filter((y) => y.target !== id),
      automation: x.automation.filter((l) => !x.sends.some((y) => y.target === id && l.param === "send:" + y.id)),
    }));
  return { ...s, tracks };
}
