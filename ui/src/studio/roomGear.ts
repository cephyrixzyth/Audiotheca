import { clampParam, defaultEffect, EFFECTS, type Effect, type EffectType } from "./effects";
import { INSTRUMENT_PROFILES } from "./instrumentCatalog";
import { clamp, editTrack, fromDb, MASTER, mapTrack, toDb, type Session } from "./model";

export const ROOM_CONSOLES = {
  "classic": { name: "Classic tracking desk", strips: 4, surface: "#453b35", edge: "#654732", fader: "#d6b57c" },
  "inline": { name: "In-line studio console", strips: 6, surface: "#343a41", edge: "#2b2e35", fader: "#e1e3de" },
  "live": { name: "Live digital console", strips: 8, surface: "#141d25", edge: "#20303b", fader: "#a3e3d6" },
};
export type RoomConsoleId = keyof typeof ROOM_CONSOLES;
export const ROOM_CONSOLE_IDS = Object.keys(ROOM_CONSOLES) as RoomConsoleId[];

export type RoomGearEdit =
  | { kind: "gain"; delta: number }
  | { kind: "mute" }
  | { kind: "solo" }
  | { kind: "insert"; type: EffectType }
  | { kind: "bypass"; id: string }
  | { kind: "parameter"; id: string; key: string; value: number };

export type RoomMixStrip = {
  id: string;
  name: string;
  volume: number;
  mute: boolean;
  solo: boolean;
  inserts: readonly Effect[];
};

export function roomMixStrips(session: Session): RoomMixStrip[] {
  return [
    { ...session.master, id: MASTER, name: "Master", mute: false, solo: false },
    ...session.tracks.map(({ id, name, volume, mute, solo, inserts }) => ({ id, name, volume, mute, solo, inserts })),
  ];
}

export function applyRoomGearEdit(session: Session, id: string, edit: RoomGearEdit, newId: () => string): Session {
  const mixer = id === MASTER ? session.master : session.tracks.find((track) => track.id === id);
  if (!mixer) return session;
  switch (edit.kind) {
    case "gain": {
      const next = fromDb(clamp(Math.max(-60, toDb(mixer.volume)) + edit.delta, -60, 6));
      return id === MASTER ? { ...session, master: { ...session.master, volume: next } } : editTrack(session, id, { volume: next });
    }
    case "mute":
    case "solo": {
      const track = session.tracks.find((item) => item.id === id);
      return track ? editTrack(session, id, { [edit.kind]: !track[edit.kind] }) : session;
    }
    case "insert": {
      if (mixer.inserts.some((effect) => effect.type === edit.type)) return session;
      return setInserts(session, id, [...mixer.inserts, defaultEffect(edit.type, newId())]);
    }
    case "bypass":
    case "parameter": {
      const effect = mixer.inserts.find((item) => item.id === edit.id);
      if (!effect) return session;
      let updated: Effect;
      if (edit.kind === "bypass") {
        updated = { ...effect, bypass: !effect.bypass };
      } else {
        if (!Number.isFinite(edit.value) || !EFFECTS[effect.type].params.some((param) => param.key === edit.key)) return session;
        updated = {
          ...effect,
          params: { ...effect.params, [edit.key]: clampParam(effect.type, edit.key, edit.value) },
        };
      }
      return setInserts(session, id, mixer.inserts.map((item) => item.id === effect.id ? updated : item));
    }
  }
}

function setInserts(session: Session, id: string, inserts: Effect[]) {
  return id === MASTER ? { ...session, master: { ...session.master, inserts } }
    : mapTrack(session, id, (track) => ({ ...track, inserts }));
}

export const ROOM_RACK = [
  { type: "eq", parameter: "midGain" },
  { type: "compressor", parameter: "threshold" },
  { type: "reverb", parameter: "mix" },
] as const;

export function roomRackSetting(strip: RoomMixStrip, item: typeof ROOM_RACK[number]) {
  const spec = EFFECTS[item.type].params.find((parameter) => parameter.key === item.parameter)!;
  const effect = strip.inserts.find((candidate) => candidate.type === item.type);
  return { effect, key: spec.key, name: spec.label, unit: spec.unit, value: effect?.params[spec.key] ?? spec.value,
    min: spec.min, max: spec.max, step: spec.unit === "dB" ? 1 : 0.05 };
}

export function roomInstrumentSurface(preset: string): { kind: "keys" | "strings" | "pads" | "fingers"; pitches: number[] } {
  const name = preset.replace(/ · Live$/, "");
  const family = INSTRUMENT_PROFILES.find((profile) => profile.name === name)?.family;
  if (family === "Strings") return { kind: "strings", pitches: [40, 45, 50, 55, 59, 64, 67, 72] };
  if (family === "Percussion" || /kit/i.test(preset)) return { kind: "pads", pitches: [36, 38, 42, 46, 48, 50, 51, 56] };
  if (family === "Winds" || family === "Brass") return { kind: "fingers", pitches: [60, 62, 64, 65, 67, 69, 71, 72] };
  return { kind: "keys", pitches: Array.from({ length: 12 }, (_, pitch) => 60 + pitch) };
}
