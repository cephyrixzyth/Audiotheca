/**
 * Brings the tracks of one session into another ("Import project into this
 * session"). Every id in the incoming session is replaced so nothing collides
 * with the open session, and its timeline is shifted to start at `at`.
 */
import { MASTER, MAX_TIME, clamp } from "./model";
import type { AutomationLane, Clip, Session, Track } from "./model";
import { encodeManifest } from "./validate";

export type MergeResult = { session: Session; tracks: string[]; markers: number };

function remapParam(param: string, sends: Map<string, string>, fx: Map<string, string>) {
  if (param.startsWith("send:")) return "send:" + (sends.get(param.slice(5)) ?? param.slice(5));
  if (param.startsWith("fx:")) {
    const [, id, key] = param.split(":");
    return `fx:${fx.get(id) ?? id}:${key}`;
  }
  return param;
}

/**
 * Appends `incoming`'s tracks, sources and markers to `target`, starting at `at` seconds.
 * The target keeps its tempo, meter, master strip, loop and video. Incoming sources are
 * expected to have fresh ids already (unpackProject gives them fresh ids); voice sources
 * that the target already has are shared.
 */
export function mergeSession(target: Session, incoming: Session, at: number, fresh: () => string, assets?: ReadonlyMap<string, Blob>): MergeResult {
  const shift = (t: number) => clamp(t + at, 0, MAX_TIME);
  const trackIds = new Map<string, string>(),
    sendIds = new Map<string, string>(),
    fxIds = new Map<string, string>(),
    linkIds = new Map<string, string>();
  for (const t of incoming.tracks) {
    trackIds.set(t.id, fresh());
    for (const s of t.sends) sendIds.set(s.id, fresh());
    for (const f of t.inserts) fxIds.set(f.id, fresh());
  }
  const clip = (c: Clip): Clip => ({
    ...c,
    id: fresh(),
    start: shift(c.start),
    ...(c.link ? { link: linkIds.get(c.link) ?? (linkIds.set(c.link, fresh()), linkIds.get(c.link)!) } : {}),
  });
  const lane = (l: AutomationLane): AutomationLane => ({
    ...l,
    id: fresh(),
    param: remapParam(l.param, sendIds, fxIds),
    points: l.points.map((p) => ({ ...p, time: shift(p.time) })),
  });
  const tracks: Track[] = incoming.tracks.map((t) => ({
    ...t,
    id: trackIds.get(t.id)!,
    armed: false,
    solo: false,
    output: t.output === MASTER ? MASTER : (trackIds.get(t.output) ?? MASTER),
    clips: t.clips.map(clip),
    inserts: t.inserts.map((f) => ({ ...f, id: fxIds.get(f.id)!, params: { ...f.params } })),
    sends: t.sends.filter((s) => trackIds.has(s.target)).map((s) => ({ ...s, id: sendIds.get(s.id)!, target: trackIds.get(s.target)! })),
    automation: t.automation.map(lane),
    ...(t.takes ? { takes: t.takes.map((k) => ({ ...k, id: fresh(), clips: k.clips.map(clip) })) } : {}),
  }));
  const known = new Set(target.sources.map((s) => s.id));
  const sources = incoming.sources.filter((s) => s.kind !== "video" && !known.has(s.id));
  const markers = incoming.markers.map((m) => ({ ...m, id: fresh(), time: shift(m.time) }));
  const midiMap = (incoming.midiMap ?? [])
    .filter((m) => trackIds.has(m.strip))
    .map((m) => ({ ...m, id: fresh(), strip: trackIds.get(m.strip)!, param: remapParam(m.param, sendIds, fxIds) }));
  const session: Session = {
    ...target,
    sources: [...target.sources, ...sources],
    tracks: [...target.tracks, ...tracks],
    markers: [...target.markers, ...markers].sort((a, b) => a.time - b.time),
    ...(midiMap.length ? { midiMap: [...(target.midiMap ?? []), ...midiMap] } : {}),
  };
  encodeManifest(session, session.sources.map((s) => assets?.get(s.id)?.size ?? 0));
  return { session, tracks: tracks.map((t) => t.id), markers: markers.length };
}
