/** Breakpoint automation: lane values, parameter ranges and live write passes (pure). */
import { EFFECTS, paramSpec } from "./effects";
import type { AutomationLane, AutomationPoint, Session, Track } from "./model";
import { MAX_VOLUME, clamp, formatDb } from "./model";

export type ParamInfo = {
  param: string;
  label: string;
  min: number;
  max: number;
  /** Mute is a switch, so its lane steps instead of ramping. */
  step?: boolean;
  format: (v: number) => string;
};

const pct = (v: number) => Math.round(v * 100) + "%";
const panText = (v: number) =>
  Math.abs(v) < 0.005 ? "C" : (v < 0 ? "L" : "R") + Math.round(Math.abs(v) * 100);

/** Every parameter of a strip that can carry an automation lane. */
export function automatableParams(
  strip: Pick<Track, "sends" | "inserts"> & { name?: string },
  session?: Session,
  master = false,
): ParamInfo[] {
  const list: ParamInfo[] = [
    { param: "volume", label: "Volume", min: 0, max: MAX_VOLUME, format: formatDb },
  ];
  // A group fader has a level and a mute only.
  if ((strip as { group?: boolean }).group) {
    list.push({ param: "mute", label: "Mute", min: 0, max: 1, step: true, format: (v) => (v >= 0.5 ? "Muted" : "On") });
    return list;
  }
  const midi = (strip as { kind?: string }).kind === "midi";
  const st = (v: number) => (v > 0 ? "+" : "") + v.toFixed(2) + " st";
  const tone = (v: number) => (Math.abs(v) < 0.005 ? "Neutral" : v < 0 ? "Darker " + pct(-v) : "Brighter " + pct(v));
  if (midi) {
    list.push({ param: "inst:pitch", label: "Instrument pitch", min: -24, max: 24, format: st });
    list.push({ param: "inst:tone", label: "Instrument tone", min: -1, max: 1, format: tone });
  }
  if (master) {
    list.push({ param: "shared:pitch", label: "Shared pitch (every MIDI track)", min: -24, max: 24, format: st });
    list.push({ param: "shared:tone", label: "Shared tone (every MIDI track)", min: -1, max: 1, format: tone });
  }
  if (!master) {
    list.push({ param: "pan", label: "Pan", min: -1, max: 1, format: panText });
    list.push({ param: "mute", label: "Mute", min: 0, max: 1, step: true, format: (v) => (v >= 0.5 ? "Muted" : "On") });
    for (const send of strip.sends) {
      const target = session?.tracks.find((t) => t.id === send.target)?.name ?? "bus";
      list.push({ param: "send:" + send.id, label: "Send to " + target, min: 0, max: MAX_VOLUME, format: formatDb });
    }
  }
  strip.inserts.forEach((fx, slot) => {
    for (const spec of EFFECTS[fx.type].params) {
      if (spec.automatable === false) continue;
      list.push({
        param: `fx:${fx.id}:${spec.key}`,
        label: `${slot + 1} ${EFFECTS[fx.type].label} · ${(fx.type === "graph" && /^m\d$/.test(spec.key) && fx.graph?.macros[Number(spec.key[1]) - 1]?.name) || spec.label}`,
        min: spec.min,
        max: spec.max,
        format: (v) => (spec.unit === "%" ? pct(v) : v.toFixed(spec.step < 0.01 ? 3 : spec.step < 1 ? 1 : 0) + " " + spec.unit),
      });
    }
  });
  return list;
}

export function paramInfo(
  strip: Pick<Track, "sends" | "inserts">,
  param: string,
  session?: Session,
  master = false,
) {
  return automatableParams(strip, session, master).find((x) => x.param === param);
}

/** The value a strip parameter holds when no automation plays. */
export function staticValue(strip: Pick<Track, "sends" | "inserts"> & Partial<Pick<Track, "pan" | "mute">> & { volume: number }, param: string): number {
  if (param === "volume") return strip.volume;
  if (param === "inst:pitch" || param === "inst:tone") return (strip as { instrument?: { params: Record<string, number> } }).instrument?.params[param.slice(5)] ?? 0;
  if (param.startsWith("shared:")) return 0;
  if (param === "pan") return strip.pan ?? 0;
  if (param === "mute") return strip.mute ? 1 : 0;
  if (param.startsWith("send:")) return strip.sends.find((s) => "send:" + s.id === param)?.level ?? 0;
  if (param.startsWith("fx:")) {
    const [, id, key] = param.split(":");
    const fx = strip.inserts.find((f) => f.id === id);
    return fx ? (fx.params[key] ?? paramSpec(fx.type, key)?.value ?? 0) : 0;
  }
  return 0;
}

/** Value of a lane at a time: linear between points, held before the first and after the last. */
export function valueAt(points: AutomationPoint[], time: number, step = false): number {
  if (!points.length) return NaN;
  if (time <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (time >= last.time) return last.value;
  let lo = 0,
    hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time <= time) lo = mid;
    else hi = mid;
  }
  const a = points[lo],
    b = points[hi];
  if (step || b.time === a.time) return a.value;
  return a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time);
}

export const sortPoints = (points: AutomationPoint[]) =>
  [...points].sort((a, b) => a.time - b.time);

/** Whether the engine follows this lane instead of the static control. */
export function laneActive(mode: Track["automationMode"], lane?: AutomationLane) {
  return !!lane && lane.points.length > 0 && mode !== "off";
}

export function lane(strip: { automation: AutomationLane[] }, param: string) {
  return strip.automation.find((l) => l.param === param);
}

/**
 * Whether a mute button shows as on: the mute lane at the playhead when the
 * lane plays, or the button's own state (also while a live pass writes it).
 */
export function muteShown(
  strip: { automation: AutomationLane[]; automationMode: Track["automationMode"]; mute?: boolean },
  cursor: number,
  writing = false,
): boolean {
  const l = lane(strip, "mute");
  return !writing && l && laneActive(strip.automationMode, l) ? valueAt(l.points, cursor, true) >= 0.5 : !!strip.mute;
}

/** The span a lane is drawn across and plays inside: its own range when set (kept inside the parameter's), else the parameter's. */
export function laneRange(info: Pick<ParamInfo, "min" | "max">, l?: Pick<AutomationLane, "range">): { min: number; max: number } {
  if (!l?.range) return { min: info.min, max: info.max };
  const min = clamp(l.range.min, info.min, info.max);
  const max = clamp(l.range.max, info.min, info.max);
  return max > min ? { min, max } : { min: info.min, max: info.max };
}

/** Sets or clears a lane's range. With `rescale`, the points keep their shape, moved from the old span into the new one. */
export function setLaneRange(
  automation: AutomationLane[],
  param: string,
  info: Pick<ParamInfo, "min" | "max">,
  range: { min: number; max: number } | undefined,
  rescale = false,
): AutomationLane[] {
  return automation.map((l) => {
    if (l.param !== param) return l;
    const before = laneRange(info, l);
    const full = !range || (range.min <= info.min && range.max >= info.max);
    const next = { ...l };
    if (full) delete next.range;
    else next.range = { min: range!.min, max: range!.max };
    const after = laneRange(info, next);
    next.points = l.points.map((p) => ({
      time: p.time,
      value: rescale
        ? after.min + ((p.value - before.min) / (before.max - before.min)) * (after.max - after.min)
        : clamp(p.value, after.min, after.max),
    }));
    return next;
  });
}

export function setPoints(
  automation: AutomationLane[],
  param: string,
  points: AutomationPoint[],
  id: string,
  min: number,
  max: number,
): AutomationLane[] {
  const clean = sortPoints(
    points
      .filter((x) => Number.isFinite(x.time) && Number.isFinite(x.value))
      .map((x) => ({ time: Math.max(0, x.time), value: clamp(x.value, min, max) })),
  );
  const existing = automation.find((l) => l.param === param);
  if (existing) return automation.map((l) => (l === existing ? { ...l, points: clean } : l));
  return [...automation, { id, param, points: clean, show: true }];
}

/**
 * Overwrites a lane between `from` and `to` with recorded points, keeping the
 * old shape on either side. Used by Write, Touch and Latch passes.
 */
export function writePass(
  points: AutomationPoint[],
  from: number,
  to: number,
  recorded: AutomationPoint[],
  step = false,
  /** Go back to the old level after the pass even past the lane's last point (a Touch release). */
  restore = false,
): AutomationPoint[] {
  if (to <= from) return points;
  const before = points.filter((x) => x.time < from);
  const after = points.filter((x) => x.time > to);
  const edgeIn = points.length ? valueAt(points, from, step) : undefined;
  const edgeOut = points.length ? valueAt(points, to, step) : undefined;
  const middle = thin(recorded.filter((x) => x.time >= from && x.time <= to), step ? 0 : 0.002);
  const out = [...before];
  if (edgeIn !== undefined && before.length) out.push({ time: Math.max(0, from - 0.001), value: edgeIn });
  out.push(...middle);
  if (edgeOut !== undefined && (after.length || restore)) out.push({ time: to + 0.001, value: edgeOut });
  out.push(...after);
  // An edge point that lands on a point already there says nothing new; repeated passes would pile them up.
  return sortPoints(out).filter((x, i, all) => i === 0 || x.time - all[i - 1].time > 0.0015 || x.value !== all[i - 1].value);
}

/** Drops points that a straight line through their neighbours already describes. */
export function thin(points: AutomationPoint[], tolerance = 0.002): AutomationPoint[] {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1],
      b = points[i],
      c = points[i + 1];
    const predicted =
      c.time === a.time ? a.value : a.value + ((c.value - a.value) * (b.time - a.time)) / (c.time - a.time);
    if (Math.abs(predicted - b.value) > tolerance || (tolerance === 0 && b.value !== a.value)) out.push(b);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** Shifts lanes for edits that move time, such as shuffle delete. */
export function shiftAutomation(lanes: AutomationLane[], from: number, delta: number): AutomationLane[] {
  if (!delta) return lanes;
  return lanes.map((l) => ({
    ...l,
    points: l.points
      .filter((x) => delta >= 0 || x.time < from + delta || x.time >= from)
      .map((x) => (x.time >= from ? { ...x, time: Math.max(0, x.time + delta) } : x)),
  }));
}
