/**
 * Timeline blocks: effects, automation and sends placed on the timeline for a
 * stretch of time, acting on every track above the block (or on chosen
 * tracks). Before the mix graph is built the blocks are expanded into
 * ordinary per-track inserts (with regions), automation lanes and sends, so
 * playback, bounces and stems all treat them the same way.
 */
import { valueAt } from "./automation";
import { EFFECTS, clampParam } from "./effects";
import type { Effect } from "./effects";
import { bakeState } from "./bake";
import type { BlockBake } from "./bake";
import type { AutomationLane, AutomationPoint, Send, Session, Track } from "./model";

export type BlockScope = {
  /** "above": the track the block sits under and every track above it. "tracks": the listed tracks. */
  scope: "above" | "tracks";
  /** For "above": the lowest track the block reaches. */
  under?: string;
  tracks?: string[];
};

export type FxBlock = BlockScope & {
  id: string;
  name?: string;
  start: number;
  end: number;
  effect: Effect;
  /** Wet/dry amount over the block (session times, 0 to 1), for effects with a Mix control. */
  mix?: AutomationPoint[];
  /** The block rendered to audio per track (see bake.ts). */
  bake?: BlockBake;
};

/** An automation block that moves one parameter on every track it covers. */
export type AutomationBlock = BlockScope & {
  id: string;
  name?: string;
  start: number;
  end: number;
  /** "volume", "pan", "mute" or "fx:<effect type>:<parameter>" (every insert of that type). */
  param: string;
  /** Times are on the session timeline, inside [start, end]. */
  points: AutomationPoint[];
  /** Plays the points backwards across the block. */
  reverse?: boolean;
};

/** A send placed in time: the receive sounds `offset` seconds later (earlier, reversed, when negative). */
export type SendBlock = BlockScope & {
  id: string;
  name?: string;
  start: number;
  end: number;
  target: string;
  level: number;
  pre: boolean;
  offset: number;
};

export type TimelineBlocks = { fx: FxBlock[]; automation: AutomationBlock[]; sends: SendBlock[] };

export const MAX_BLOCKS = 256;

/** Tracks a block acts on, in track order. */
export function blockTracks(s: Pick<Session, "tracks">, b: BlockScope): Track[] {
  if (b.scope === "tracks") {
    const set = new Set(b.tracks ?? []);
    return s.tracks.filter((t) => set.has(t.id));
  }
  const i = s.tracks.findIndex((t) => t.id === b.under);
  return i < 0 ? [] : s.tracks.slice(0, i + 1);
}

/** Automatable values a block can move, with the range its points use. */
export function blockParamRange(param: string): { min: number; max: number; step: boolean } {
  if (param === "volume") return { min: 0, max: 2, step: false };
  if (param === "pan") return { min: -1, max: 1, step: false };
  if (param === "mute") return { min: 0, max: 1, step: true };
  const [, type, key] = param.split(":");
  const spec = EFFECTS[type as keyof typeof EFFECTS]?.params.find((p) => p.key === key);
  return spec ? { min: spec.min, max: spec.max, step: false } : { min: 0, max: 1, step: false };
}

const EPS = 0.0005;

/** Replaces a lane's points inside [start, end] with the block's, holding the old value at both edges. */
export function mergeLane(own: AutomationPoint[], fallback: number, block: AutomationPoint[], start: number, end: number, step: boolean): AutomationPoint[] {
  const inside = block.filter((p) => p.time >= start && p.time <= end).sort((a, b) => a.time - b.time);
  if (!inside.length) return own;
  const at = (t: number) => (own.length ? valueAt(own, t, step) : fallback);
  const before = own.filter((p) => p.time < start - EPS);
  const after = own.filter((p) => p.time > end + EPS);
  return [
    ...before,
    ...(start > EPS ? [{ time: start - EPS, value: at(start) }] : []),
    ...(inside[0].time > start ? [{ time: start, value: inside[0].value }] : []),
    ...inside,
    ...(inside[inside.length - 1].time < end ? [{ time: end, value: inside[inside.length - 1].value }] : []),
    { time: end + EPS, value: at(end) },
    ...after,
  ];
}

const cache = new WeakMap<Session, Session>();

/** The session with its timeline blocks turned into inserts, lanes and sends. Unchanged when it has none. */
export function expandBlocks(s: Session): Session {
  const b = s.blocks;
  if (!b || (!b.fx.length && !b.automation.length && !b.sends.length)) return s;
  const hit = cache.get(s);
  if (hit) return hit;
  const tracks = s.tracks.map((t) => ({ ...t, inserts: [...t.inserts], automation: [...t.automation], sends: [...t.sends] }));
  const byId = new Map(tracks.map((t) => [t.id, t]));
  for (const fx of b.fx) {
    if (fx.end <= fx.start) continue;
    // A current bake plays in place of the block, so its effect isn't built.
    if (fx.bake && bakeState(s, fx) === "baked") continue;
    const hasMix = EFFECTS[fx.effect.type].params.some((p) => p.key === "mix");
    for (const t0 of blockTracks(s, fx)) {
      const t = byId.get(t0.id)!;
      const id = fx.id + "@" + t.id;
      t.inserts.push({ ...fx.effect, id, regions: [{ start: fx.start, end: fx.end }] });
      if (hasMix && fx.mix?.length) {
        const points = fx.mix.filter((p) => p.time >= fx.start && p.time <= fx.end).map((p) => ({ time: p.time, value: Math.max(0, Math.min(1, p.value)) }));
        if (points.length) {
          t.automation.push({ id: id + ":mix", param: `fx:${id}:mix`, show: false, points: mergeLane([], fx.effect.params.mix ?? 1, points, fx.start, fx.end, false) });
          if (t.automationMode === "off") t.automationMode = "read";
        }
      }
    }
  }
  for (const a of b.automation) {
    if (a.end <= a.start || !a.points.length) continue;
    const range = blockParamRange(a.param);
    for (const t0 of blockTracks(s, a)) {
      const t = byId.get(t0.id)!;
      let lanes: { param: string; fallback: number }[] = [];
      if (a.param === "volume") lanes = [{ param: "volume", fallback: t.volume }];
      else if (a.param === "pan") lanes = [{ param: "pan", fallback: t.pan }];
      else if (a.param === "mute") lanes = [{ param: "mute", fallback: t.mute ? 1 : 0 }];
      else if (a.param.startsWith("fx:")) {
        const [, type, key] = a.param.split(":");
        lanes = t.inserts.filter((e) => e.type === type && !e.id.includes("@")).map((e) => ({ param: `fx:${e.id}:${key}`, fallback: e.params[key] ?? 0 }));
      }
      const points = a.points
        .map((p) => ({ time: a.reverse ? a.start + a.end - p.time : p.time, value: Math.max(range.min, Math.min(range.max, p.value)) }))
        .sort((x, y) => x.time - y.time);
      for (const l of lanes) {
        const i = t.automation.findIndex((x) => x.param === l.param);
        const own = i >= 0 ? t.automation[i].points : [];
        const lane: AutomationLane = { id: i >= 0 ? t.automation[i].id : a.id + "@" + t.id + ":" + l.param, param: l.param, show: false, points: mergeLane(own, l.fallback, points, a.start, a.end, range.step) };
        if (i >= 0) t.automation[i] = lane;
        else t.automation.push(lane);
      }
      if (lanes.length && t.automationMode === "off") t.automationMode = "read";
    }
  }
  for (const x of b.sends) {
    if (x.end <= x.start || !byId.has(x.target)) continue;
    for (const t0 of blockTracks(s, x)) {
      // A send into its own bus only makes sense as a delayed feedback loop.
      if (t0.id === x.target && x.offset <= 0) continue;
      const send: Send = { id: x.id + "@" + t0.id, target: x.target, level: x.level, pre: x.pre, regions: [{ start: x.start, end: x.end }], ...(x.offset > 0 ? { delay: x.offset } : {}), ...(x.offset < 0 ? { reverse: -x.offset } : {}) };
      byId.get(t0.id)!.sends.push(send);
    }
  }
  const out = { ...s, tracks };
  cache.set(s, out);
  return out;
}

export function emptyBlocks(): TimelineBlocks {
  return { fx: [], automation: [], sends: [] };
}

/** A fresh effect for a block, so presets can be applied like on any insert. */
export function blockEffect(type: keyof typeof EFFECTS, id: string): Effect {
  const params: Record<string, number> = {};
  for (const spec of EFFECTS[type].params) params[spec.key] = clampParam(type, spec.key, spec.value);
  return { id, type, bypass: false, params };
}
