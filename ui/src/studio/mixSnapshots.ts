/**
 * Mix snapshots (scenes): the faders, pans, mutes, insert settings and send
 * levels of every strip, saved with the project. A snapshot can be recalled in
 * part (only levels, say), with some tracks kept safe, or morphed toward from
 * the current mix.
 */
import type { Effect } from "./effects";
import { MASTER } from "./model";
import type { Session, Track } from "./model";

export type StripState = {
  volume: number;
  pan?: number;
  mute?: boolean;
  inserts: Pick<Effect, "id" | "type" | "bypass" | "params">[];
  sends: { id: string; level: number; mute?: boolean }[];
};

export type MixSnapshot = { id: string; name: string; strips: Record<string, StripState> };

export type RecallScope = { levels: boolean; pans: boolean; mutes: boolean; inserts: boolean; sends: boolean };
export const FULL_RECALL: RecallScope = { levels: true, pans: true, mutes: true, inserts: true, sends: true };
export const MAX_SNAPSHOTS = 64;

const stateOf = (t: Pick<Track, "volume" | "inserts"> & Partial<Pick<Track, "pan" | "mute" | "sends">>): StripState => ({
  volume: t.volume,
  ...(t.pan !== undefined ? { pan: t.pan } : {}),
  ...(t.mute !== undefined ? { mute: t.mute } : {}),
  inserts: t.inserts.map((e) => ({ id: e.id, type: e.type, bypass: e.bypass, params: { ...e.params } })),
  sends: (t.sends ?? []).map((x) => ({ id: x.id, level: x.level, ...(x.mute ? { mute: true } : {}) })),
});

export function captureSnapshot(s: Session, id: string, name: string): MixSnapshot {
  const strips: Record<string, StripState> = { [MASTER]: stateOf(s.master) };
  for (const t of s.tracks) strips[t.id] = stateOf(t);
  return { id, name, strips };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** One strip moved `t` of the way (0..1) toward a saved state, within the scope. Steps (mutes, bypass) switch at the halfway point. */
function blend<T extends Pick<Track, "volume" | "inserts"> & Partial<Pick<Track, "pan" | "mute" | "sends">>>(strip: T, saved: StripState, scope: RecallScope, t: number): T {
  const step = t >= 0.5;
  const out = { ...strip };
  if (scope.levels) out.volume = lerp(strip.volume, saved.volume, t);
  if (scope.pans && strip.pan !== undefined && saved.pan !== undefined) out.pan = lerp(strip.pan, saved.pan, t);
  if (scope.mutes && strip.mute !== undefined && saved.mute !== undefined && step) out.mute = saved.mute;
  if (scope.inserts)
    out.inserts = strip.inserts.map((e) => {
      const was = saved.inserts.find((x) => x.id === e.id && x.type === e.type);
      if (!was) return e;
      const params = { ...e.params };
      for (const [k, v] of Object.entries(was.params)) if (k in params) params[k] = lerp(params[k], v, t);
      return { ...e, params, bypass: step ? was.bypass : e.bypass };
    });
  if (scope.sends && strip.sends)
    out.sends = strip.sends.map((x) => {
      const was = saved.sends.find((y) => y.id === x.id);
      return was ? { ...x, level: lerp(x.level, was.level, t), mute: step ? !!was.mute : x.mute } : x;
    });
  return out;
}

/**
 * The session with a snapshot recalled (`t` = 1) or morphed toward (`t` < 1).
 * Tracks in `safe` keep their settings; tracks added since the snapshot stay as they are.
 */
export function recallSnapshot(s: Session, snap: MixSnapshot, scope: RecallScope = FULL_RECALL, safe: ReadonlySet<string> = new Set(), t = 1): Session {
  const master = snap.strips[MASTER] && !safe.has(MASTER) ? blend({ ...s.master, sends: [] }, snap.strips[MASTER], { ...scope, pans: false, mutes: false, sends: false }, t) : null;
  return {
    ...s,
    ...(master ? { master: { ...s.master, volume: master.volume, inserts: master.inserts } } : {}),
    tracks: s.tracks.map((tr) => (snap.strips[tr.id] && !safe.has(tr.id) ? blend(tr, snap.strips[tr.id], scope, t) : tr)),
  };
}

/** Morphs between two snapshots: 0 is `a`, 1 is `b`. */
export function morphSnapshots(s: Session, a: MixSnapshot, b: MixSnapshot, t: number, scope: RecallScope = FULL_RECALL, safe: ReadonlySet<string> = new Set()) {
  return recallSnapshot(recallSnapshot(s, a, scope, safe, 1), b, scope, safe, Math.max(0, Math.min(1, t)));
}

/** How many strips differ from the snapshot, for a "changed since" hint. */
export function changedSince(s: Session, snap: MixSnapshot) {
  const now = captureSnapshot(s, snap.id, snap.name);
  return Object.keys(now.strips).filter((id) => snap.strips[id] && JSON.stringify(now.strips[id]) !== JSON.stringify(snap.strips[id])).length;
}
