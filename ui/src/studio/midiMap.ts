/** MIDI learn: controller knobs and faders bound to mixer and effect controls. */
import { automatableParams } from "./automation";
import type { ParamInfo } from "./automation";
import { EFFECTS } from "./effects";
import { MASTER, faderGroups, groupStripId, stripOf } from "./model";
import type { MidiMapping, Session } from "./model";

export type ControlTarget = { strip: string; name: string; params: ParamInfo[] };

/** Every strip and the controls a knob can be bound to. */
export function controlTargets(s: Session): ControlTarget[] {
  const list: ControlTarget[] = s.tracks.map((t) => ({ strip: t.id, name: t.name, params: automatableParams(t, s) }));
  list.push({ strip: MASTER, name: "Master", params: automatableParams({ ...s.master, sends: [] }, s, true) });
  for (const group of faderGroups(s)) {
    const strip = stripOf(s, groupStripId(group.id));
    if (strip) list.push({ strip: strip.id, name: "Group " + strip.name, params: automatableParams(strip, s) });
  }
  return list;
}

export function mappingLabel(s: Session, m: MidiMapping) {
  const target = controlTargets(s).find((t) => t.strip === m.strip);
  const info = target?.params.find((p) => p.param === m.param);
  return target && info ? `${target.name} · ${info.label}` : "Missing control";
}

/** The control value a 0-127 controller position stands for. Log-scaled effect controls stay log-scaled. */
export function ccToValue(s: Session, m: MidiMapping, cc: number): number | null {
  const target = controlTargets(s).find((t) => t.strip === m.strip);
  const info = target?.params.find((p) => p.param === m.param);
  if (!info) return null;
  const x = Math.min(1, Math.max(0, cc / 127));
  if (info.step) return x >= 0.5 ? info.max : info.min;
  // Faders and send levels follow a decibel taper like the on-screen faders: -60 dB to the top of the range.
  if (m.param === "volume" || m.param.startsWith("send:")) {
    const top = 20 * Math.log10(info.max);
    return x <= 0 ? 0 : 10 ** ((-60 + x * (top + 60)) / 20);
  }
  if (m.param.startsWith("fx:")) {
    const [, fxId, key] = m.param.split(":");
    const strip = m.strip === MASTER ? s.master : s.tracks.find((t) => t.id === m.strip);
    const fx = strip?.inserts.find((f) => f.id === fxId);
    const spec = fx && EFFECTS[fx.type].params.find((p) => p.key === key);
    if (spec?.log && spec.min > 0) return spec.min * (spec.max / spec.min) ** x;
    if (spec && spec.step >= 1) return Math.round(spec.min + x * (spec.max - spec.min));
  }
  return info.min + x * (info.max - info.min);
}

/** Adds or replaces the binding for a controller (one control per knob). */
export function learnMapping(s: Session, m: MidiMapping): Session {
  const rest = (s.midiMap ?? []).filter((x) => !(x.cc === m.cc && (x.channel === m.channel || x.channel < 0 || m.channel < 0)) && !(x.strip === m.strip && x.param === m.param));
  return { ...s, midiMap: [...rest, m] };
}

export function forgetMapping(s: Session, id: string): Session {
  const rest = (s.midiMap ?? []).filter((x) => x.id !== id);
  const next: Session = { ...s, midiMap: rest };
  if (!rest.length) delete next.midiMap;
  return next;
}

/** Mappings a controller message drives. */
export function mappingsFor(s: Session, channel: number, cc: number) {
  return (s.midiMap ?? []).filter((m) => m.cc === cc && (m.channel < 0 || m.channel === channel));
}
