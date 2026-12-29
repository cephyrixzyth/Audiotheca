/**
 * Clip launcher: a grid of clips per track (columns) and scene (rows) for
 * playing live. Slots loop until stopped, start on the next quantize step,
 * and can hand over to another slot in the same track after some bars
 * (follow actions). The launcher plays on top of the arrangement.
 */
import type { Clip, Session } from "./model";
import { clamp, isMidi } from "./model";

export const FOLLOW_ACTIONS = [
  { id: "none", label: "Keep looping" },
  { id: "stop", label: "Stop" },
  { id: "again", label: "Play again from the start" },
  { id: "next", label: "Next slot down" },
  { id: "previous", label: "Previous slot up" },
  { id: "first", label: "First slot" },
  { id: "last", label: "Last slot" },
  { id: "random", label: "Any slot" },
  { id: "other", label: "Any other slot" },
] as const;
export type FollowAction = (typeof FOLLOW_ACTIONS)[number]["id"];

export type LaunchMode = "trigger" | "gate" | "toggle";
export const LAUNCH_MODES: { id: LaunchMode; label: string }[] = [
  { id: "trigger", label: "Trigger (click starts it again)" },
  { id: "toggle", label: "Toggle (click stops it)" },
  { id: "gate", label: "Gate (plays while held)" },
];

export type Follow = { a: FollowAction; b: FollowAction; /** Chance of action A, 0..1. */ chance: number; /** Bars before the action. */ bars: number };

export type LaunchSlot = {
  id: string;
  track: string;
  scene: number;
  name: string;
  /** The slot's own clip: its content window loops from offset for length seconds. Start is ignored. */
  clip: Clip;
  mode?: LaunchMode;
  follow?: Follow;
};

export type Scene = { id: string; name: string };
export type Launcher = { scenes: Scene[]; slots: LaunchSlot[]; /** Launch quantize in bars; 0 starts at once. */ quantize: number };

export const QUANTIZE_STEPS = [
  { bars: 0, label: "None" },
  { bars: 0.25, label: "1 beat" },
  { bars: 0.5, label: "1/2 bar" },
  { bars: 1, label: "1 bar" },
  { bars: 2, label: "2 bars" },
  { bars: 4, label: "4 bars" },
];

export const emptyLauncher = (): Launcher => ({ scenes: [1, 2, 3, 4].map((n) => ({ id: "scene" + n, name: "Scene " + n })), slots: [], quantize: 1 });

export const slotAt = (l: Launcher, track: string, scene: number) => l.slots.find((s) => s.track === track && s.scene === scene);

/** The slots of one track, by scene. */
export const column = (l: Launcher, track: string) => l.slots.filter((s) => s.track === track).sort((a, b) => a.scene - b.scene);

/**
 * Where a follow action goes from `slot`: another slot in the track, the same
 * slot again, or null to stop. `roll` (0..1) picks A or B and, for the random
 * actions, which slot.
 */
export function followTarget(l: Launcher, slot: LaunchSlot, roll: number, pick = Math.random()): LaunchSlot | null | "keep" {
  const f = slot.follow;
  if (!f) return "keep";
  const action = roll < f.chance ? f.a : f.b;
  const list = column(l, slot.track);
  const i = list.findIndex((s) => s.id === slot.id);
  switch (action) {
    case "none":
      return "keep";
    case "stop":
      return null;
    case "again":
      return slot;
    case "next":
      return list[(i + 1) % list.length];
    case "previous":
      return list[(i - 1 + list.length) % list.length];
    case "first":
      return list[0];
    case "last":
      return list[list.length - 1];
    case "random":
      return list[Math.floor(pick * list.length) % list.length];
    case "other": {
      const others = list.filter((s) => s.id !== slot.id);
      return others.length ? others[Math.floor(pick * others.length) % others.length] : slot;
    }
  }
}

/** The next quantize boundary at or after `now`, counted from the launcher clock's `origin`. */
export function nextBoundary(now: number, origin: number, barSeconds: number, quantizeBars: number): number {
  if (quantizeBars <= 0) return now;
  const step = barSeconds * quantizeBars;
  return origin + Math.ceil((now - origin - 1e-6) / step) * step;
}

/** Puts a copy of an arrangement clip in a slot (its start is dropped; it loops over its own length). */
export function slotFromClip(id: string, track: string, scene: number, clip: Clip): LaunchSlot {
  return { id, track, scene, name: clip.name, clip: { ...clip, id: id + "-clip", start: 0, link: undefined, fadeIn: Math.min(clip.fadeIn, 0.01), fadeOut: Math.min(clip.fadeOut, 0.01) }, mode: "trigger" };
}

export function setSlot(l: Launcher, slot: LaunchSlot): Launcher {
  const others = l.slots.filter((s) => s.id !== slot.id && !(s.track === slot.track && s.scene === slot.scene));
  return { ...l, slots: [...others, slot] };
}

export function removeSlot(l: Launcher, id: string): Launcher {
  return { ...l, slots: l.slots.filter((s) => s.id !== id) };
}

/** Adds a scene row at the end. */
export function addScene(l: Launcher, id: string): Launcher {
  return { ...l, scenes: [...l.scenes, { id, name: "Scene " + (l.scenes.length + 1) }] };
}

/** Removes a scene row and its slots; later rows move up. */
export function removeScene(l: Launcher, index: number): Launcher {
  return {
    ...l,
    scenes: l.scenes.filter((_, i) => i !== index),
    slots: l.slots.filter((s) => s.scene !== index).map((s) => (s.scene > index ? { ...s, scene: s.scene - 1 } : s)),
  };
}

/** Audio sources the launcher's slots play (so saving a project keeps them). */
export function launcherSources(s: Pick<Session, "launcher">): string[] {
  return (s.launcher?.slots ?? []).filter((x) => !isMidi(x.clip)).map((x) => x.clip.sourceId);
}

const isAction = (v: unknown): v is FollowAction => FOLLOW_ACTIONS.some((a) => a.id === v);

/** Checks a launcher read from a file; slots must name existing tracks and keep a sane clip. */
export function cleanLauncher(raw: unknown, trackIds: Set<string>, cleanClip: (c: unknown) => Clip | null): Launcher | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const scenes = (Array.isArray(r.scenes) ? r.scenes : []).slice(0, 256).map((x, i) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return { id: typeof o.id === "string" ? o.id.slice(0, 80) : "scene" + i, name: typeof o.name === "string" ? o.name.slice(0, 100) : "Scene " + (i + 1) };
  });
  const slots: LaunchSlot[] = [];
  const taken = new Set<string>();
  for (const x of (Array.isArray(r.slots) ? r.slots : []).slice(0, 4096)) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const scene = typeof o.scene === "number" ? Math.round(o.scene) : -1;
    if (typeof o.track !== "string" || !trackIds.has(o.track) || scene < 0 || scene >= scenes.length || taken.has(o.track + "/" + scene)) continue;
    const clip = cleanClip(o.clip);
    if (!clip) continue;
    taken.add(o.track + "/" + scene);
    const f = o.follow && typeof o.follow === "object" ? (o.follow as Record<string, unknown>) : null;
    slots.push({
      id: typeof o.id === "string" ? o.id.slice(0, 80) : "slot" + slots.length,
      track: o.track,
      scene,
      name: typeof o.name === "string" ? o.name.slice(0, 200) : clip.name,
      clip: { ...clip, start: 0 },
      ...(o.mode === "gate" || o.mode === "toggle" || o.mode === "trigger" ? { mode: o.mode } : {}),
      ...(f && isAction(f.a) && isAction(f.b)
        ? { follow: { a: f.a, b: f.b, chance: clamp(typeof f.chance === "number" ? f.chance : 1, 0, 1), bars: clamp(typeof f.bars === "number" ? f.bars : 4, 0.25, 256) } }
        : {}),
    });
  }
  const quantize = typeof r.quantize === "number" && QUANTIZE_STEPS.some((q) => q.bars === r.quantize) ? r.quantize : 1;
  return { scenes: scenes.length ? scenes : emptyLauncher().scenes, slots, quantize };
}

/** A stretch of a launcher clip that played while the launcher was recording; `at` is where it starts on the timeline. */
export type LaunchTake = { track: string; clip: Clip; from: number; to: number; at: number };

const MIN_TAKE = 0.005;

/**
 * Writes recorded launcher takes into the arrangement: each becomes a clip on
 * its track at the time it played, replacing whatever the track had under it
 * (the launcher muted those clips while it played).
 */
export function recordTakes(s: Session, takes: LaunchTake[], newId: () => string): Session {
  const kinds = new Map(s.tracks.map((t) => [t.id, t.kind]));
  const usable = takes.filter((t) => t.to - t.from >= MIN_TAKE && kinds.get(t.track) === (isMidi(t.clip) ? "midi" : "audio"));
  if (!usable.length) return s;
  return {
    ...s,
    tracks: s.tracks.map((track) => {
      const mine = usable.filter((t) => t.track === track.id).sort((a, b) => a.at - b.at);
      if (!mine.length) return track;
      let clips = track.clips;
      for (const take of mine) clips = clearRange(clips, take.at, take.at + (take.to - take.from), newId);
      const added: Clip[] = mine.map((take) => {
        const c: Clip = { ...take.clip, id: newId(), start: take.at, offset: take.clip.offset + (take.clip.reverse ? take.clip.length - take.to : take.from), length: take.to - take.from };
        delete c.link;
        if (take.from > 0) c.fadeIn = Math.min(c.fadeIn, 0.005);
        if (take.to < take.clip.length) c.fadeOut = Math.min(c.fadeOut, 0.005);
        return c;
      });
      return { ...track, clips: [...clips, ...added].sort((a, b) => a.start - b.start) };
    }),
  };
}

/** Removes the part of each clip between `from` and `to`, splitting clips that span it. */
function clearRange(clips: Clip[], from: number, to: number, newId: () => string): Clip[] {
  return clips.flatMap((c) => {
    const end = c.start + c.length;
    if (end <= from + MIN_TAKE || c.start >= to - MIN_TAKE) return [c];
    const out: Clip[] = [];
    if (c.start < from - MIN_TAKE) out.push({ ...c, length: from - c.start, fadeOut: Math.min(c.fadeOut, from - c.start) });
    if (end > to + MIN_TAKE) {
      const cut = to - c.start;
      const right: Clip = { ...c, id: out.length ? newId() : c.id, start: to, offset: c.offset + cut, length: end - to, fadeIn: 0, fadeOut: Math.min(c.fadeOut, end - to) };
      if (out.length) delete right.link;
      out.push(right);
    }
    if (out.length === 2) delete out[0].link;
    return out;
  });
}
