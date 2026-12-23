/** Reading and setting mixer controls and automation lanes on a session. */
import { paramInfo, setPoints } from "./automation";
import { MASTER, clamp, editTrack, isGroupStrip, mapStripAutomation, mapTrack, setGroupControl, stripOf } from "./model";
import type { AutomationPoint, Session, Track } from "./model";
import { randomId } from "../utils/randomId";

/** Reads a control's current value from the session. */
export function controlValue(s: Session, stripId: string, param: string): number {
  if (isGroupStrip(stripId)) {
    const group = stripOf(s, stripId);
    return !group ? 0 : param === "volume" ? group.volume : param === "mute" ? (group.mute ? 1 : 0) : 0;
  }
  const strip = stripId === MASTER ? { ...s.master, sends: [] as Track["sends"], pan: 0, mute: false } : s.tracks.find((t) => t.id === stripId);
  if (!strip) return 0;
  if (param === "volume") return strip.volume;
  if (param === "pan") return strip.pan;
  if (param === "mute") return strip.mute ? 1 : 0;
  if (param.startsWith("send:")) return strip.sends.find((x) => x.id === param.slice(5))?.level ?? 0;
  const [, fxId, key] = param.split(":");
  return strip.inserts.find((f) => f.id === fxId)?.params[key] ?? 0;
}

/** Sets a control's static value. */
export function setControl(s: Session, stripId: string, param: string, value: number): Session {
  if (isGroupStrip(stripId)) return setGroupControl(s, stripId, param, value);
  if (param.startsWith("fx:")) {
    const [, fxId, key] = param.split(":");
    const patch = (inserts: Track["inserts"]) => inserts.map((f) => (f.id === fxId ? { ...f, params: { ...f.params, [key]: value } } : f));
    if (stripId === MASTER) return { ...s, master: { ...s.master, inserts: patch(s.master.inserts) } };
    return mapTrack(s, stripId, (t) => ({ ...t, inserts: patch(t.inserts) }));
  }
  if (stripId === MASTER) return param === "volume" ? { ...s, master: { ...s.master, volume: clamp(value, 0, 2) } } : s;
  if (param === "volume") return editTrack(s, stripId, { volume: value });
  if (param === "pan") return editTrack(s, stripId, { pan: value });
  if (param === "mute") return editTrack(s, stripId, { mute: value >= 0.5 });
  if (param.startsWith("send:"))
    return mapTrack(s, stripId, (t) => ({ ...t, sends: t.sends.map((x) => (x.id === param.slice(5) ? { ...x, level: clamp(value, 0, 2) } : x)) }));
  return s;
}

export function withLane(s: Session, stripId: string, param: string, points: AutomationPoint[]): Session {
  const strip = stripOf(s, stripId);
  const info = strip && paramInfo(strip, param, s, stripId === MASTER);
  if (!info) return s;
  return mapStripAutomation(s, stripId, (t) => ({ ...t, automation: setPoints(t.automation, param, points, randomId(), info.min, info.max) }));
}
