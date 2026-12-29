/**
 * Track templates and channel strip presets, kept in the browser like effect
 * racks. A channel strip preset is one strip's fader, pan, phase and inserts;
 * a track template is one or more tracks (with the busses they feed) without
 * their clips, ready to drop into any project.
 */
import { defaultEffect } from "./effects";
import type { Effect, EffectType } from "./effects";
import { MASTER, emptySession, newTrack } from "./model";
import type { Session, Track } from "./model";
import { parseSession } from "./validate";

export type StripPreset = { name: string; volume: number; pan: number; phase: boolean; inserts: Effect[] };
export type TrackTemplate = { name: string; tracks: Track[] };

const STRIP_KEY = "audiotheca.studio.strips";
const TEMPLATE_KEY = "audiotheca.studio.templates";
export const MAX_TEMPLATE_TRACKS = 32;

function read<T>(key: string, clean: (raw: unknown) => T | null): T[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(raw) ? raw.map(clean).filter((x): x is T => !!x) : [];
  } catch {
    return [];
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked */
  }
}

/** Runs saved tracks through the project validator, so a template can never hold anything a project could not. */
function cleanTracks(raw: unknown): Track[] {
  if (!Array.isArray(raw)) return [];
  try {
    return parseSession({ ...emptySession(), tracks: raw.slice(0, MAX_TEMPLATE_TRACKS).map((t) => ({ ...t, clips: [], takes: [] })) }).tracks;
  } catch {
    return [];
  }
}

export function cleanTemplate(raw: unknown): TrackTemplate | null {
  const r = raw as { name?: unknown; tracks?: unknown } | null;
  if (!r || typeof r.name !== "string" || !r.name.trim()) return null;
  const tracks = cleanTracks(r.tracks);
  return tracks.length ? { name: r.name.trim().slice(0, 60), tracks } : null;
}

export function cleanStripPreset(raw: unknown): StripPreset | null {
  const r = raw as { name?: unknown } | null;
  if (!r || typeof r.name !== "string" || !r.name.trim()) return null;
  const [t] = cleanTracks([{ ...(raw as object), id: "x", kind: "audio", name: "x", sends: [], automation: [] }]);
  return t ? { name: r.name.trim().slice(0, 60), volume: t.volume, pan: t.pan, phase: t.phase, inserts: t.inserts } : null;
}

export const readStripPresets = () => read(STRIP_KEY, cleanStripPreset);
export const writeStripPresets = (list: StripPreset[]) => write(STRIP_KEY, list);
export const readTemplates = () => read(TEMPLATE_KEY, cleanTemplate);
export const writeTemplates = (list: TrackTemplate[]) => write(TEMPLATE_KEY, list);

export function stripPresetOf(t: Track, name: string): StripPreset {
  return { name, volume: t.volume, pan: t.pan, phase: t.phase, inserts: t.inserts.map((e) => ({ ...e, params: { ...e.params } })) };
}

/** Puts a strip preset on a track: its inserts replace the track's (with fresh ids), and the fader, pan and phase follow. */
export function applyStripPreset(t: Track, p: StripPreset, newId: () => string): Track {
  return { ...t, volume: p.volume, pan: p.pan, phase: p.phase, inserts: p.inserts.map((e) => ({ ...e, id: newId(), params: { ...e.params } })), automation: t.automation.filter((l) => !l.param.startsWith("fx:")) };
}

/** A template from tracks: each with the busses it feeds (outputs and sends), clips and automation left out. */
export function templateOf(s: Session, ids: string[], name: string): TrackTemplate {
  const keep = new Set<string>();
  const visit = (id: string) => {
    if (keep.has(id)) return;
    const t = s.tracks.find((x) => x.id === id);
    if (!t) return;
    keep.add(id);
    if (t.output !== MASTER) visit(t.output);
    t.sends.forEach((x) => visit(x.target));
  };
  ids.forEach(visit);
  const tracks = s.tracks.filter((t) => keep.has(t.id)).map((t) => ({ ...t, clips: [], takes: undefined, automation: [], solo: false, armed: false, mute: false }));
  return { name, tracks };
}

/** Adds a template's tracks to a session with fresh ids, keeping the routing between them. */
export function insertTemplate(s: Session, tpl: TrackTemplate, newId: () => string): { session: Session; added: string[] } {
  const ids = new Map(tpl.tracks.map((t) => [t.id, newId()]));
  const tracks = tpl.tracks.map((t, i) => ({
    ...t,
    id: ids.get(t.id)!,
    color: newTrack("x", "x", s.tracks.length + i).color,
    clips: [],
    output: ids.get(t.output) ?? MASTER,
    inserts: t.inserts.map((e) => ({ ...e, id: newId(), sidechain: e.sidechain && ids.get(e.sidechain), ir: undefined })),
    sends: t.sends.filter((x) => ids.has(x.target)).map((x) => ({ ...x, id: newId(), target: ids.get(x.target)! })),
    automation: [],
  }));
  return { session: { ...s, tracks: [...s.tracks, ...tracks] }, added: tracks.map((t) => t.id) };
}

const fx = (type: EffectType, params: Record<string, number> = {}): Effect => {
  const e = defaultEffect(type, type);
  return { ...e, params: { ...e.params, ...params } };
};
const track = (id: string, name: string, kind: Track["kind"], extra: Partial<Track> = {}): Track => ({ ...newTrack(id, name, 0, kind), ...extra });

/** Starting points that show a full channel or a small routing setup. */
export const BUILTIN_TEMPLATES: TrackTemplate[] = [
  { name: "Lead vocal with reverb and delay returns", tracks: [
    track("v", "Lead vocal", "audio", { inserts: [fx("eq", { hpf: 90, midFreq: 3000, midGain: 2 }), fx("deesser"), fx("compressor", { threshold: -20, ratio: 4 })], sends: [{ id: "s1", target: "r", level: 0.35, pre: false }, { id: "s2", target: "d", level: 0.25, pre: false }] }),
    track("r", "Vocal reverb", "bus", { inserts: [fx("reverb", { mix: 1 })] }),
    track("d", "Vocal delay", "bus", { inserts: [fx("delay", { mix: 1 })] }),
  ] },
  { name: "Drum bus with parallel crush", tracks: [
    track("k", "Kick", "audio", { output: "b" }),
    track("s", "Snare", "audio", { output: "b" }),
    track("h", "Hats", "audio", { output: "b" }),
    track("b", "Drum bus", "bus", { inserts: [fx("compressor", { threshold: -18, ratio: 3, attack: 0.03 }), fx("saturation")] }),
  ] },
  { name: "Podcast: host, guest and music bed ducked under voices", tracks: [
    track("h", "Host", "audio", { inserts: [fx("eq", { hpf: 80 }), fx("compressor", { threshold: -22, ratio: 3 })], output: "vb" }),
    track("g", "Guest", "audio", { inserts: [fx("eq", { hpf: 80 }), fx("compressor", { threshold: -22, ratio: 3 })], output: "vb" }),
    track("vb", "Voices", "bus", {}),
    track("m", "Music bed", "audio", { volume: 0.4, inserts: [{ ...fx("compressor", { threshold: -36, ratio: 6, release: 0.35 }), sidechain: "vb" }] }),
  ] },
  { name: "Guitar amp and cabinet", tracks: [track("g", "Guitar", "audio", { inserts: [fx("pedal"), fx("amp"), fx("cabinet"), fx("spring", { mix: 0.2 })] })] },
  { name: "Synth with sidechain pump", tracks: [
    track("k", "Kick", "audio", {}),
    track("p", "Synth", "midi", { inserts: [{ ...fx("compressor", { threshold: -40, ratio: 10, attack: 0.002, release: 0.18 }), sidechain: "k" }, fx("chorus")] }),
  ] },
];

/** Built-in channel strips. */
export const BUILTIN_STRIPS: StripPreset[] = [
  { name: "Clean vocal", volume: 0.8, pan: 0, phase: false, inserts: [fx("eq", { hpf: 90 }), fx("deesser"), fx("compressor", { threshold: -20, ratio: 3 })] },
  { name: "Punchy bass", volume: 0.8, pan: 0, phase: false, inserts: [fx("eq", { hpf: 30, lowGain: 2 }), fx("compressor", { threshold: -18, ratio: 4, attack: 0.02 }), fx("saturation")] },
  { name: "Wide pad", volume: 0.6, pan: 0, phase: false, inserts: [fx("eq", { hpf: 150 }), fx("chorus"), fx("widener")] },
  { name: "Radio voice", volume: 0.8, pan: 0, phase: false, inserts: [fx("filter", { mode: 2, cutoff: 1800, resonance: 1.5 }), fx("saturation"), fx("compressor", { threshold: -24, ratio: 6 })] },
];
