/**
 * Timeline editing helpers: magnetic snapping, shifting everything past the cursor,
 * de-click fades on fresh slices, stretch-by-edge speed, saved track colours, loop and
 * choke regions, scenes that share one pool of sources, and single-object export. Pure.
 */
import type { Clip, GridSize, Region, Scene, Session, Track } from "./model";
import { MIN_CLIP, clamp, clipEnd, gridSeconds, isMidi, snapToGrid } from "./model";
import type { IdFactory } from "./edit";

/* ---------- Magnetic snapping ---------- */

/**
 * Pulls a time to the nearest grid line, clip edge, marker or tempo guide, but only when it is
 * close: `strength` 1 pulls from half a grid step away, 0.1 only from a tenth of that.
 * Clips in `skip` (the ones being dragged) are not snap targets.
 */
export function magnetSnap(s: Session, time: number, grid: GridSize, strength: number, skip: string[] = []): number {
  const step = gridSeconds(s, grid, time);
  const reach = (clamp(strength, 0, 1) * step) / 2;
  if (reach <= 0) return time;
  let best = time,
    dist = reach + 1e-9;
  const consider = (t: number) => {
    const d = Math.abs(t - time);
    if (d < dist) (dist = d), (best = t);
  };
  consider(snapToGrid(s, time, grid));
  for (const t of s.tracks)
    for (const c of t.clips) {
      if (skip.includes(c.id)) continue;
      consider(c.start);
      consider(clipEnd(c));
    }
  for (const m of s.markers) consider(m.time);
  for (const g of s.tempoGuides ?? []) consider(g);
  for (const r of s.regions ?? []) (consider(r.start), consider(r.end));
  return Math.max(0, best);
}

/* ---------- Shift everything past the cursor ---------- */

/**
 * Moves every clip that starts at or after `at` by `delta` seconds (on the given tracks, or all).
 * Moving left stops where a moved clip would run into one left of the cursor or past 0.
 * Markers, comments and regions past the cursor move with them when every track moves.
 */
export function shiftFrom(s: Session, at: number, delta: number, trackIds?: string[]): Session {
  const on = (t: Track) => !trackIds || trackIds.includes(t.id);
  let d = delta;
  if (d < 0) {
    for (const t of s.tracks) {
      if (!on(t)) continue;
      const moved = t.clips.filter((c) => c.start >= at - 1e-9);
      if (!moved.length) continue;
      const first = Math.min(...moved.map((c) => c.start));
      const before = t.clips.filter((c) => c.start < at - 1e-9).map(clipEnd);
      const floor = before.length ? Math.max(...before) : 0;
      d = Math.max(d, Math.min(0, floor - first));
    }
  }
  if (Math.abs(d) < 1e-9) return s;
  const move = (x: number) => (x >= at - 1e-9 ? Math.max(0, x + d) : x);
  const next: Session = {
    ...s,
    tracks: s.tracks.map((t) => (on(t) ? { ...t, clips: t.clips.map((c) => (c.start >= at - 1e-9 ? { ...c, start: c.start + d } : c)) } : t)),
  };
  if (trackIds) return next;
  return {
    ...next,
    markers: s.markers.map((m) => ({ ...m, time: move(m.time) })),
    ...(s.comments ? { comments: s.comments.map((c) => ({ ...c, time: move(c.time), ...(c.end !== undefined ? { end: move(c.end) } : {}) })) } : {}),
    ...(s.regions ? { regions: s.regions.map((r) => (r.start >= at - 1e-9 ? { ...r, start: r.start + d, end: r.end + d } : r)) } : {}),
  };
}

/* ---------- De-click ---------- */

export const DECLICK = 0.004;

/** Gives the cut edges of fresh slices a short fade so they don't click, unless they already fade. */
export function declick(s: Session, ids: string[], fade = DECLICK): Session {
  if (!ids.length) return s;
  return {
    ...s,
    tracks: s.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => {
        if (!ids.includes(c.id) || isMidi(c)) return c;
        const f = Math.min(fade, c.length / 4);
        return { ...c, fadeIn: Math.max(c.fadeIn, f), fadeOut: Math.max(c.fadeOut, f) };
      }),
    })),
  };
}

/* ---------- Stretch by edge ---------- */

/** The playback speed that makes `length` seconds of a clip fill `target` seconds, from the speed it plays at now. */
export function stretchSpeed(speedNow: number, length: number, target: number) {
  return clamp((speedNow * length) / Math.max(MIN_CLIP, target), 0.25, 4);
}

/* ---------- Saved track colours ---------- */

export const COLOR_PRESETS = "audiotheca.studio.colors";
export const MAX_COLOR_PRESETS = 24;
const hex = /^#[\da-f]{6}$/i;

export function parseColorPresets(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const c of raw) if (typeof c === "string" && hex.test(c) && !out.includes(c.toLowerCase())) out.push(c.toLowerCase());
  return out.slice(0, MAX_COLOR_PRESETS);
}
export function readColorPresets(): string[] {
  try {
    return parseColorPresets(JSON.parse(localStorage.getItem(COLOR_PRESETS) || "[]"));
  } catch {
    return [];
  }
}
export function saveColorPreset(list: string[], color: string): string[] {
  if (!hex.test(color)) return list;
  const next = [color.toLowerCase(), ...list.filter((c) => c !== color.toLowerCase())].slice(0, MAX_COLOR_PRESETS);
  try {
    localStorage.setItem(COLOR_PRESETS, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
  return next;
}
export function removeColorPreset(list: string[], color: string): string[] {
  const next = list.filter((c) => c !== color.toLowerCase());
  try {
    localStorage.setItem(COLOR_PRESETS, JSON.stringify(next));
  } catch {
    /* storage unavailable */
  }
  return next;
}

/* ---------- Loop, choke and start regions ---------- */

export function addRegion(s: Session, r: Region): Session {
  return { ...s, regions: [...(s.regions ?? []), r].sort((a, b) => a.start - b.start) };
}
export function editRegion(s: Session, id: string, patch: Partial<Omit<Region, "id">>): Session {
  return {
    ...s,
    regions: (s.regions ?? []).map((r) => {
      if (r.id !== id) return r;
      const n = { ...r, ...patch };
      n.start = Math.max(0, n.start);
      n.end = n.kind === "start" ? n.start : Math.max(n.start + MIN_CLIP, n.end);
      if (n.kind === "loop") n.span = clamp(n.span ?? n.end - n.start, MIN_CLIP, n.end - n.start);
      else delete n.span;
      return n;
    }),
  };
}
export function removeRegion(s: Session, id: string): Session {
  const regions = (s.regions ?? []).filter((r) => r.id !== id);
  const rest: Session = { ...s, regions };
  if (!regions.length) delete rest.regions;
  return rest;
}

/** The restart point at or before a time (0 when there is none): where Return to start goes. */
export function restartPoint(s: Session, time: number) {
  const starts = (s.regions ?? []).filter((r) => r.kind === "start" && r.start <= time + 1e-6).map((r) => r.start);
  return starts.length ? Math.max(...starts) : 0;
}

/** The song start for a render: the first restart point, or 0. */
export function renderStart(s: Session) {
  const starts = (s.regions ?? []).filter((r) => r.kind === "start").map((r) => r.start);
  return starts.length ? Math.min(...starts) : 0;
}

/** Clips cut to a window [a, b), keeping their source alignment. */
function windowClip(c: Clip, a: number, b: number): Clip | null {
  const s0 = Math.max(c.start, a),
    e0 = Math.min(clipEnd(c), b);
  if (e0 - s0 < MIN_CLIP) return null;
  const cut = s0 - c.start;
  if (isMidi(c)) return { ...c, start: s0, offset: c.offset + cut, length: e0 - s0 };
  return { ...c, start: s0, offset: c.reverse ? c.offset + (clipEnd(c) - e0) : c.offset + cut, length: e0 - s0, fadeIn: s0 > c.start ? Math.min(DECLICK, (e0 - s0) / 4) : c.fadeIn, fadeOut: e0 < clipEnd(c) ? Math.min(DECLICK, (e0 - s0) / 4) : c.fadeOut };
}

/**
 * The session as it plays with its regions applied: a loop region repeats the first `span`
 * seconds of every track under it until its end; a choke region cuts each clip where the next
 * clip on its track starts. The stored session is left as it is.
 */
export function regionSession(s: Session): Session {
  const regions = (s.regions ?? []).filter((r) => r.kind !== "start");
  if (!regions.length) return s;
  let tracks = s.tracks;
  for (const r of regions) {
    tracks = tracks.map((t) => {
      if (t.kind === "bus") return t;
      if (r.kind === "choke") {
        const sorted = [...t.clips].sort((a, b) => a.start - b.start);
        const clips = sorted.map((c, i) => {
          const next = sorted.slice(i + 1).find((x) => x.start > c.start + MIN_CLIP);
          if (!next || c.start < r.start || c.start >= r.end || clipEnd(c) <= next.start) return c;
          return { ...c, length: next.start - c.start, fadeOut: Math.min(Math.max(c.fadeOut, DECLICK), (next.start - c.start) / 2) };
        });
        return { ...t, clips };
      }
      const span = clamp(r.span ?? r.end - r.start, MIN_CLIP, r.end - r.start);
      const outside: Clip[] = [];
      for (const c of t.clips) {
        const left = windowClip(c, -Infinity, r.start);
        const right = windowClip(c, r.end, Infinity);
        if (left) outside.push(left);
        if (right) outside.push({ ...right, id: right.start === c.start ? c.id : c.id + ":after" });
      }
      const body = t.clips.map((c) => windowClip(c, r.start, r.start + span)).filter((c): c is Clip => !!c);
      const repeats: Clip[] = [];
      for (let k = 0, at = r.start; at < r.end - MIN_CLIP && k < 2000; k++, at += span)
        for (const c of body) {
          const moved = windowClip({ ...c, start: c.start + k * span }, at, r.end);
          if (moved) repeats.push({ ...moved, id: `${c.id}:loop${r.id}:${k}` });
        }
      return { ...t, clips: [...outside, ...repeats].sort((a, b) => a.start - b.start) };
    });
  }
  return { ...s, tracks };
}

/* ---------- Scenes ---------- */

/** The parts of a session that make up one arrangement; sources and project settings stay shared. */
function arrangementOf(s: Session): Session {
  const rest: Session = { ...s, sources: [] };
  delete rest.scenes;
  delete rest.scene;
  delete rest.versions;
  return rest;
}

export const currentSceneName = (s: Session) => s.scene || "Scene 1";

/**
 * Stores the arrangement shown now as a scene (under `id`) and starts another, empty or a copy,
 * which becomes the one shown.
 */
export function addScene(s: Session, id: string, name: string, copy: boolean): Session {
  const stored: Scene[] = s.scenes ?? [];
  const fresh: Session = copy
    ? s
    : { ...s, tracks: s.tracks.map((t) => ({ ...t, clips: [], takes: undefined, automation: [] })), markers: [], regions: undefined, comments: undefined, groups: undefined };
  return {
    ...fresh,
    sources: s.sources,
    scenes: [...stored, { id, name: currentSceneName(s), session: arrangementOf(s) }],
    scene: name.trim().slice(0, 100) || "Scene " + (stored.length + 2),
  };
}

/** Shows another scene: the one shown now is stored under its name and the chosen one comes out. */
export function switchScene(s: Session, sceneId: string): Session {
  const target = s.scenes?.find((x) => x.id === sceneId);
  if (!target) return s;
  const parked: Scene = { id: sceneId, name: currentSceneName(s), session: arrangementOf(s) };
  const scenes = (s.scenes ?? []).map((x) => (x.id === sceneId ? parked : x));
  return { ...target.session, sources: s.sources, ...(s.versions ? { versions: s.versions } : {}), scenes, scene: target.name, name: s.name };
}

export function renameScene(s: Session, sceneId: string | null, name: string): Session {
  const n = name.trim().slice(0, 100);
  if (!n) return s;
  if (sceneId === null) return { ...s, scene: n };
  return { ...s, scenes: (s.scenes ?? []).map((x) => (x.id === sceneId ? { ...x, name: n } : x)) };
}

export function deleteScene(s: Session, sceneId: string): Session {
  const scenes = (s.scenes ?? []).filter((x) => x.id !== sceneId);
  const rest: Session = { ...s, scenes };
  if (!scenes.length) {
    delete rest.scenes;
    delete rest.scene;
  }
  return rest;
}

/** Copies clips (with their tracks matched by name, or new tracks) from the arrangement shown now into a stored scene. */
export function copyToScene(s: Session, sceneId: string, clipIds: string[], newId: IdFactory): Session {
  const target = s.scenes?.find((x) => x.id === sceneId);
  if (!target || !clipIds.length) return s;
  let tracks = target.session.tracks;
  for (const t of s.tracks) {
    const picked = t.clips.filter((c) => clipIds.includes(c.id)).map((c) => ({ ...c, id: newId() }));
    if (!picked.length) continue;
    const match = tracks.find((x) => x.name === t.name && x.kind === t.kind);
    if (match) tracks = tracks.map((x) => (x === match ? { ...x, clips: [...x.clips, ...picked].sort((a, b) => a.start - b.start) } : x));
    else tracks = [...tracks, { ...t, id: newId(), clips: picked, takes: undefined, automation: [] }];
  }
  return { ...s, scenes: s.scenes!.map((x) => (x.id === sceneId ? { ...x, session: { ...x.session, tracks } } : x)) };
}

/* ---------- Single-object export ---------- */

/** A project holding only the chosen clips (or whole tracks), for importing into another project. */
export function extractObjects(s: Session, opts: { clips?: string[]; tracks?: string[] }): Session {
  const tracks = s.tracks
    .map((t) => (opts.tracks?.includes(t.id) ? t : { ...t, clips: t.clips.filter((c) => opts.clips?.includes(c.id)), takes: undefined }))
    .filter((t) => opts.tracks?.includes(t.id) || t.clips.length);
  const first = Math.min(...tracks.flatMap((t) => t.clips.map((c) => c.start)), Infinity);
  const shift = opts.tracks?.length || !Number.isFinite(first) ? 0 : first;
  const kept: Session = {
    ...s,
    tracks: tracks.map((t) => ({ ...t, sends: t.sends.filter((x) => tracks.some((y) => y.id === x.target)), clips: t.clips.map((c) => ({ ...c, start: c.start - shift })) })),
    markers: [],
    loop: { ...s.loop, enabled: false },
  };
  delete kept.versions;
  delete kept.scenes;
  delete kept.scene;
  delete kept.comments;
  delete kept.adr;
  delete kept.regions;
  delete kept.video;
  delete kept.mixerLayout;
  return kept;
}
