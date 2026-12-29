import { normalizeLayout } from "./surfaceLayout";
/** Checks a session read from a file or browser storage before the studio trusts it. */
import { cleanLauncher } from "./launcher";
import { cleanExpression } from "./expression";
import { EFFECTS, IR_TYPES, SIDECHAIN_TYPES, clampParam, graphEffectId } from "./effects";
import { cleanGraph } from "./effectGraph";
import { MAX_BLOCKS, blockParamRange, emptyBlocks } from "./blocks";
import { MAX_SNAPSHOTS } from "./mixSnapshots";
import { MAX_AMP_MODELS, MAX_AMP_MODEL_WEIGHTS, createNamRunner, decodeWeights } from "./nam";
import type { AmpModel } from "./nam";
import type { MixSnapshot } from "./mixSnapshots";
import { LFO_SHAPES, MAX_MODULATORS, MAX_MOD_TARGETS, MOD_KINDS, MOD_SYNCS } from "./modulators";
import type { LfoShape, Modulator, ModulatorKind } from "./modulators";
import type { BlockScope, TimelineBlocks } from "./blocks";
import { bakeKey, bakeState } from "./bake";
import type { BlockBake } from "./bake";
import type { Effect, EffectType } from "./effects";
import type {
  AutomationLane,
  AutomationMode,
  Clip,
  FadeShape,
  Marker,
  Send,
  Session,
  Source,
  Track,
} from "./model";
import { AUTOMATION_MODES, FADE_SHAPES, MASTER, MAX_TIME, MAX_VOLUME, TRACK_ROW_MAX, TRACK_ROW_MIN, clamp, emptySession, normalizeClip } from "./model";
import type { Note, Take, VideoTrack } from "./model";
import { DEMO_DURATION } from "./session";
import { clampInstrument } from "./instrument";
import { cleanPattern } from "./sequencer";
import { cleanChord, cleanGroove, cleanMidiFx, sortChords } from "./midiFx";
import type { ChordEvent, Groove, MidiFx } from "./midiFx";
import { MAX_SCRIPT } from "./clipScript";
import { MAX_RENDER_NOTES, cleanChain } from "./plugins";
import type { PluginRender } from "./plugins";
import type { Instrument } from "./instrument";
import { MIN_SPEED, MAX_SPEED } from "./stretch";
import { MATCH_BANDS, MAX_REDRAW_POINTS, MAX_REPAIR_STEPS, REPAIRS, clampRepairParam } from "./restore";
import type { RepairChain, RepairKind, RepairStep } from "./restore";
import { MAX_SFX_SECONDS, SFX_RECIPES, clampSfx } from "./sfx";
import type { SfxRecipe, SfxSpec } from "./sfx";
import { CURVE_SHAPES, MAX_ENV } from "./shape";
import type { EnvPoint, Warp } from "./shape";
import type { AdrCue, ClipGroup, ClickSettings, Comment, FieldInfo, MidiMapping, PunchRange, Region, Scene, Timecode, Transcript, Version } from "./model";
import { CLICK_SOUNDS } from "./model";
import { TIMECODE_RATES } from "./timecode";
import { freezeKey } from "./freeze";

const fail = (why: string): never => {
  throw new Error("Cannot open this project. " + why);
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail("Malformed data.");
const str = (v: unknown, max = 200) =>
  typeof v === "string" && v.length > 0 && v.length <= max ? v : fail("Malformed text field.");
const num = (v: unknown, lo: number, hi: number) =>
  typeof v === "number" && Number.isFinite(v) ? clamp(v, lo, hi) : fail("Malformed number.");
const bool = (v: unknown) => v === true;
const list = (v: unknown, max = 10000, label = "items") =>
  !Array.isArray(v) ? fail("Malformed list.") : v.length <= max ? v : fail(`The limit is ${max} ${label}. Found ${v.length}.`);
const color = (v: unknown) => (typeof v === "string" && /^#[\da-f]{6}$/i.test(v) ? v : "#a8b6ff");

function effect(v: unknown): Effect {
  const e = obj(v);
  const type = e.type as EffectType;
  if (!(type in EFFECTS)) fail("Unknown effect.");
  const raw = e.params && typeof e.params === "object" ? (e.params as Record<string, unknown>) : {};
  const params: Record<string, number> = {};
  for (const spec of EFFECTS[type].params)
    params[spec.key] = typeof raw[spec.key] === "number" ? clampParam(type, spec.key, raw[spec.key] as number) : spec.value;
  const regs = spans(e.regions);
  return {
    id: str(e.id, 80),
    type,
    bypass: bool(e.bypass),
    params,
    ...(typeof e.sidechain === "string" && SIDECHAIN_TYPES.has(type) ? { sidechain: str(e.sidechain, 80) } : {}),
    ...(typeof e.ir === "string" && IR_TYPES.has(type) ? { ir: str(e.ir, 80) } : {}),
    ...(regs.length ? { regions: regs } : {}),
    ...(type === "graph" ? { graph: cleanGraph(e.graph, graphEffectId) } : {}),
    ...(typeof e.model === "string" && type === "ampmodel" ? { model: str(e.model, 80) } : {}),
  };
}

/** Timeline spans, sorted, dropping empty or malformed ones. */
function spans(v: unknown): { start: number; end: number }[] {
  if (!Array.isArray(v)) return [];
  return list(v, 256, "regions")
    .map((x) => obj(x))
    .map((r) => ({ start: num(r.start, 0, MAX_TIME), end: num(r.end, 0, MAX_TIME) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
}

function scope(r: Record<string, unknown>, ids: Set<string>): BlockScope | null {
  if (r.scope === "tracks") {
    const tracks = (Array.isArray(r.tracks) ? r.tracks : []).filter((x): x is string => typeof x === "string" && ids.has(x));
    return tracks.length ? { scope: "tracks", tracks } : null;
  }
  return typeof r.under === "string" && ids.has(r.under) ? { scope: "above", under: r.under } : null;
}

function modulators(v: unknown, tracks: Track[]): { modulators?: Modulator[] } {
  if (!Array.isArray(v)) return {};
  const strips = new Set([MASTER, ...tracks.map((t) => t.id)]);
  const out = list(v, MAX_MODULATORS, "modulators").map((x): Modulator => {
    const m = obj(x);
    const kind = (Object.keys(MOD_KINDS) as ModulatorKind[]).includes(m.kind as ModulatorKind) ? (m.kind as ModulatorKind) : "lfo";
    const shape = (Object.keys(LFO_SHAPES) as LfoShape[]).includes(m.shape as LfoShape) ? (m.shape as LfoShape) : "sine";
    const targets = list(m.targets ?? [], MAX_MOD_TARGETS, "modulator targets").map((y) => {
      const t = obj(y);
      return { strip: str(t.strip, 80), param: str(t.param, 200), depth: num(t.depth ?? 0.5, -1, 1) };
    }).filter((t) => strips.has(t.strip) && /^(volume|pan|send:.+|fx:[^:]+:[^:]+)$/.test(t.param));
    return {
      id: str(m.id, 80),
      name: typeof m.name === "string" ? m.name.slice(0, 100) : MOD_KINDS[kind],
      kind,
      rate: num(m.rate ?? 1, 0.01, 40),
      sync: (MOD_SYNCS as readonly number[]).includes(m.sync as number) ? (m.sync as number) : 0,
      shape,
      smooth: num(m.smooth ?? 0, 0, 1),
      ...(typeof m.source === "string" && tracks.some((t) => t.id === m.source) ? { source: m.source } : {}),
      attack: num(m.attack ?? 0.01, 0.001, 2),
      release: num(m.release ?? 0.2, 0.005, 5),
      value: num(m.value ?? 0, 0, 1),
      bypass: bool(m.bypass),
      targets,
    };
  });
  return out.length ? { modulators: out } : {};
}

/** Neural amp models kept in the project. One that can't be played is dropped. */
function ampModels(v: unknown): { ampModels?: AmpModel[] } {
  if (!Array.isArray(v)) return {};
  const out: AmpModel[] = [];
  for (const x of list(v, MAX_AMP_MODELS, "amp models")) {
    const m = obj(x);
    if ((m.architecture !== "WaveNet" && m.architecture !== "LSTM") || typeof m.weights !== "string" || m.weights.length > (MAX_AMP_MODEL_WEIGHTS * 16) / 3 + 4) continue;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(m.weights)) continue;
    let config: unknown;
    try {
      const text = JSON.stringify(m.config ?? null);
      if (text.length > 200_000) continue;
      config = JSON.parse(text);
      createNamRunner(m.architecture, config, decodeWeights(m.weights));
    } catch {
      continue;
    }
    out.push({
      id: str(m.id, 80),
      name: typeof m.name === "string" && m.name.trim() ? m.name.slice(0, 120) : "Amp model",
      architecture: m.architecture,
      config,
      weights: m.weights,
      sampleRate: num(m.sampleRate ?? 48000, 8000, 384000),
      ...(typeof m.loudness === "number" && Number.isFinite(m.loudness) ? { loudness: num(m.loudness, -120, 20) } : {}),
      ...(typeof m.gear === "string" ? { gear: m.gear.slice(0, 40) } : {}),
    });
  }
  return out.length ? { ampModels: out } : {};
}

function snapshots(v: unknown): { snapshots?: MixSnapshot[] } {
  if (!Array.isArray(v)) return {};
  const out = list(v, MAX_SNAPSHOTS, "snapshots").map((x): MixSnapshot => {
    const m = obj(x);
    const raw = m.strips && typeof m.strips === "object" ? (m.strips as Record<string, unknown>) : {};
    const strips: MixSnapshot["strips"] = {};
    for (const [id, value] of Object.entries(raw).slice(0, 1000)) {
      const st = obj(value);
      strips[id.slice(0, 80)] = {
        volume: num(st.volume ?? 1, 0, MAX_VOLUME),
        ...(typeof st.pan === "number" ? { pan: num(st.pan, -1, 1) } : {}),
        ...(typeof st.mute === "boolean" ? { mute: st.mute } : {}),
        inserts: list(st.inserts ?? [], 16).map(effect).map(({ id: eid, type, bypass, params }) => ({ id: eid, type, bypass, params })),
        sends: list(st.sends ?? [], 32).map((y) => {
          const k = obj(y);
          return { id: str(k.id, 80), level: num(k.level, 0, MAX_VOLUME), ...(k.mute === true ? { mute: true } : {}) };
        }),
      };
    }
    return { id: str(m.id, 80), name: typeof m.name === "string" ? m.name.slice(0, 100) : "Snapshot", strips };
  });
  return out.length ? { snapshots: out } : {};
}

/** A baked block's audio per track. Whether it is still current is checked when it plays. */
function blockBake(v: unknown, ids: Set<string>): { bake?: BlockBake } {
  if (!v || typeof v !== "object") return {};
  const b = obj(v);
  const raw = b.tracks && typeof b.tracks === "object" ? (b.tracks as Record<string, unknown>) : {};
  const tracks: BlockBake["tracks"] = {};
  for (const [id, x] of Object.entries(raw).slice(0, 1000)) {
    if (!ids.has(id)) continue;
    const k = obj(x);
    if (typeof k.sourceId !== "string") continue;
    tracks[id] = { sourceId: str(k.sourceId, 80), start: num(k.start, 0, MAX_TIME) };
  }
  return typeof b.key === "string" && Object.keys(tracks).length ? { bake: { key: str(b.key, 80), tracks } } : {};
}

function timelineBlocks(v: unknown, tracks: Track[]): { blocks?: TimelineBlocks } {
  if (!v || typeof v !== "object") return {};
  const b = obj(v);
  const ids = new Set(tracks.map((t) => t.id));
  const busses = new Set(tracks.filter((t) => t.kind === "bus").map((t) => t.id));
  const out = emptyBlocks();
  const head = (r: Record<string, unknown>) => {
    const start = num(r.start, 0, MAX_TIME);
    return { id: str(r.id, 80), ...(typeof r.name === "string" ? { name: r.name.slice(0, 100) } : {}), start, end: Math.max(start + 0.01, num(r.end, 0, MAX_TIME)) };
  };
  for (const x of list(b.fx ?? [], MAX_BLOCKS, "effect blocks")) {
    const r = obj(x);
    const sc = scope(r, ids);
    if (!sc) continue;
    const fx = effect(r.effect);
    delete fx.regions;
    const mixPoints = Array.isArray(r.mix) ? list(r.mix, 10000, "points").map((p) => {
      const k = obj(p);
      return { time: num(k.time, 0, MAX_TIME), value: num(k.value, 0, 1) };
    }).sort((a, c) => a.time - c.time) : [];
    out.fx.push({ ...head(r), ...sc, effect: fx, ...(mixPoints.length ? { mix: mixPoints } : {}), ...blockBake(r.bake, ids) });
  }
  for (const x of list(b.automation ?? [], MAX_BLOCKS, "automation blocks")) {
    const r = obj(x);
    const sc = scope(r, ids);
    const param = typeof r.param === "string" ? r.param : "";
    const ok = ["volume", "pan", "mute"].includes(param) || /^fx:[a-z]+:[a-zA-Z0-9]+$/.test(param) && (param.split(":")[1] in EFFECTS);
    if (!sc || !ok) continue;
    const range = blockParamRange(param);
    const points = list(r.points ?? [], 10000, "points").map((p) => {
      const k = obj(p);
      return { time: num(k.time, 0, MAX_TIME), value: num(k.value, range.min, range.max) };
    }).sort((a, c) => a.time - c.time);
    out.automation.push({ ...head(r), ...sc, param, points, ...(r.reverse === true ? { reverse: true } : {}) });
  }
  for (const x of list(b.sends ?? [], MAX_BLOCKS, "send blocks")) {
    const r = obj(x);
    const sc = scope(r, ids);
    if (!sc || typeof r.target !== "string" || !busses.has(r.target)) continue;
    out.sends.push({ ...head(r), ...sc, target: r.target, level: num(r.level ?? 1, 0, MAX_VOLUME), pre: bool(r.pre), offset: num(r.offset ?? 0, -2, 4) });
  }
  return out.fx.length || out.automation.length || out.sends.length ? { blocks: out } : {};
}

const META_KEYS = ["title", "artist", "album", "albumArtist", "year", "genre", "track", "composer", "comment", "copyright", "isrc"] as const;
function meta(v: unknown): { meta?: Session["meta"] } {
  if (!v || typeof v !== "object") return {};
  const out: NonNullable<Session["meta"]> = {};
  for (const k of META_KEYS) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === "string" && x.trim()) out[k] = x.slice(0, 500);
  }
  return Object.keys(out).length ? { meta: out } : {};
}

function spatial(v: unknown): { spatial?: Track["spatial"] } {
  if (!v || typeof v !== "object") return {};
  const r = v as { role?: unknown; bed?: unknown };
  if (r.role === "object") return { spatial: { role: "object" } };
  if (r.role === "bed" && ["front", "center", "rear", "wide", "lfe"].includes(r.bed as string)) return { spatial: { role: "bed", bed: r.bed as "front" } };
  return {};
}

function lanes(v: unknown): AutomationLane[] {
  return list(v ?? [], 500).map((x) => {
    const l = obj(x);
    return {
      id: str(l.id, 80),
      param: str(l.param, 200),
      show: bool(l.show),
      points: list(l.points, 200000)
        .map((p) => {
          const q = obj(p);
          return { time: num(q.time, 0, MAX_TIME), value: num(q.value, -1e6, 1e6) };
        })
        .sort((a, b) => a.time - b.time),
      ...(() => {
        const r = l.range && typeof l.range === "object" ? obj(l.range) : null;
        if (!r || typeof r.min !== "number" || typeof r.max !== "number" || !(r.max > r.min)) return {};
        return { range: { min: num(r.min, -1e6, 1e6), max: num(r.max, -1e6, 1e6) } };
      })(),
    };
  });
}

/** A clip envelope: points in time order with known curves. */
function envelope(v: unknown): { envelope?: EnvPoint[] } {
  if (v === undefined) return {};
  const points = list(v, 2000).map((x) => {
    const p = obj(x);
    const curve = CURVE_SHAPES.some((c) => c.id === p.curve) ? (p.curve as EnvPoint["curve"]) : undefined;
    return { time: num(p.time, 0, MAX_TIME), value: num(p.value, 0, MAX_ENV), ...(curve && curve !== "linear" ? { curve } : {}) };
  });
  points.sort((a, b) => a.time - b.time);
  return points.length ? { envelope: points } : {};
}

function warp(v: unknown): Warp | undefined {
  if (!v) return undefined;
  const w = obj(v);
  const start = num(w.start, 0, MAX_TIME);
  const end = num(w.end, start + 0.001, MAX_TIME);
  const markers = list(w.markers ?? [], 2000).map((x) => {
    const m = obj(x);
    return { src: num(m.src, start, end), at: num(m.at, 0, MAX_TIME) };
  });
  markers.sort((a, b) => a.src - b.src);
  return { start, end, markers };
}

const mode = (v: unknown): AutomationMode =>
  AUTOMATION_MODES.includes(v as AutomationMode) ? (v as AutomationMode) : "read";
const fade = (v: unknown): FadeShape =>
  FADE_SHAPES.some((f) => f.id === v) ? (v as FadeShape) : "equalPower";

/** A source's plugin render, or null when it is unusable. */
function pluginRender(raw: unknown): PluginRender | null {
  const p = obj(raw);
  const chain = cleanChain(p.chain);
  if (!chain) return null;
  const out: PluginRender = { chain };
  if (typeof p.from === "string") out.from = str(p.from, 80);
  if (p.midi) {
    const m = obj(p.midi);
    const notes = list(m.notes, MAX_RENDER_NOTES)
      .map((x) => {
        const n = obj(x);
        return { pitch: Math.round(num(n.pitch, 0, 127)), velocity: num(n.velocity, 0, 1), time: num(n.time, 0, MAX_TIME), length: num(n.length, 0, MAX_TIME) };
      });
    out.midi = { notes, length: num(m.length, 0.01, 3600), bpm: num(m.bpm, 20, 999) };
  }
  if (out.from === undefined && !out.midi) return null;
  return out;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const MAX_TRANSCRIPT_WORDS = 200000;
function transcript(v: unknown): Transcript | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (!Array.isArray(t.words)) return null;
  const words = t.words.slice(0, MAX_TRANSCRIPT_WORDS).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const w = x as Record<string, unknown>;
    if (!finite(w.start) || !finite(w.end) || typeof w.text !== "string") return [];
    const start = clamp(w.start, 0, MAX_TIME);
    return [{ start, end: clamp(w.end, start, MAX_TIME), text: w.text.slice(0, 200), ...(typeof w.speaker === "string" && w.speaker ? { speaker: w.speaker.slice(0, 60) } : {}) }];
  });
  words.sort((a, b) => a.start - b.start);
  return {
    words,
    ...(typeof t.language === "string" && t.language ? { language: t.language.slice(0, 20) } : {}),
    ...(typeof t.engine === "string" && t.engine ? { engine: t.engine.slice(0, 80) } : {}),
    ...(finite(t.at) ? { at: t.at } : {}),
  };
}

function fieldInfo(v: unknown): FieldInfo | null {
  if (!v || typeof v !== "object") return null;
  const f = v as Record<string, unknown>;
  const out: FieldInfo = {};
  if (finite(f.timecode)) out.timecode = clamp(f.timecode, 0, 7 * 86400);
  if (finite(f.fps)) out.fps = clamp(f.fps, 1, 120);
  for (const key of ["scene", "take", "tape", "note", "channel"] as const) if (typeof f[key] === "string" && f[key]) out[key] = (f[key] as string).slice(0, 200);
  return Object.keys(out).length ? out : null;
}

function punchRange(v: unknown): PunchRange | undefined {
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  if (!finite(p.start) || !finite(p.end)) return undefined;
  const start = clamp(p.start, 0, MAX_TIME);
  return {
    start,
    end: clamp(Math.max(p.end, start + 0.05), 0, MAX_TIME),
    enabled: p.enabled === true,
    preRoll: finite(p.preRoll) ? clamp(p.preRoll, 0, 30) : 2,
    postRoll: finite(p.postRoll) ? clamp(p.postRoll, 0, 30) : 0,
  };
}

function clickSettings(v: unknown): ClickSettings | undefined {
  if (!v || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  return {
    sound: CLICK_SOUNDS.some((x) => x.id === c.sound) ? (c.sound as ClickSettings["sound"]) : "beep",
    level: finite(c.level) ? clamp(c.level, 0, 1) : 0.7,
    pattern: Array.isArray(c.pattern) ? c.pattern.slice(0, 32).map((x) => (finite(x) ? Math.round(clamp(x, 0, 2)) : 1)) : [],
    subdivision: finite(c.subdivision) ? Math.round(clamp(c.subdivision, 1, 4)) : 1,
    countIn: finite(c.countIn) ? Math.round(clamp(c.countIn, 0, 4)) : 1,
    ...(c.recordOnly === true ? { recordOnly: true } : {}),
  };
}

function comments(v: unknown): Comment[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 2000).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const c = x as Record<string, unknown>;
    if (typeof c.id !== "string" || !c.id || c.id.length > 80 || !finite(c.time) || typeof c.text !== "string") return [];
    const time = clamp(c.time, 0, MAX_TIME);
    const replies = Array.isArray(c.replies)
      ? c.replies.slice(0, 200).flatMap((y) => {
          if (!y || typeof y !== "object") return [];
          const r = y as Record<string, unknown>;
          return typeof r.id === "string" && r.id && typeof r.text === "string"
            ? [{ id: r.id.slice(0, 80), author: text(r.author, 100), text: r.text.slice(0, 4000), at: finite(r.at) ? r.at : 0 }]
            : [];
        })
      : [];
    return [{
      id: c.id,
      time,
      ...(finite(c.end) && c.end > time ? { end: clamp(c.end, time, MAX_TIME) } : {}),
      ...(typeof c.track === "string" && c.track ? { track: c.track.slice(0, 80) } : {}),
      author: text(c.author, 100),
      text: c.text.slice(0, 4000),
      at: finite(c.at) ? c.at : 0,
      ...(c.resolved === true ? { resolved: true } : {}),
      ...(replies.length ? { replies } : {}),
    }];
  });
}

function timecode(v: unknown): Timecode | undefined {
  if (!v || typeof v !== "object") return undefined;
  const t = v as Record<string, unknown>;
  const fps = TIMECODE_RATES.find((r) => finite(t.fps) && Math.abs(r - t.fps) < 0.001) ?? 25;
  return { fps, drop: t.drop === true && (fps === 29.97 || fps === 59.94), start: finite(t.start) ? clamp(t.start, 0, 86400) : 0 };
}

function adrCues(v: unknown): AdrCue[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 5000).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const c = x as Record<string, unknown>;
    if (typeof c.id !== "string" || !c.id || c.id.length > 80 || !finite(c.start) || !finite(c.end)) return [];
    const start = clamp(c.start, 0, MAX_TIME);
    return [{
      id: c.id,
      start,
      end: clamp(Math.max(c.end, start + 0.01), 0, MAX_TIME),
      character: text(c.character, 100),
      line: text(c.line, 2000),
      ...(typeof c.note === "string" && c.note ? { note: c.note.slice(0, 1000) } : {}),
      status: c.status === "recorded" || c.status === "approved" ? c.status : "todo",
    }];
  });
}

export const MAX_SCENES = 32;
export const MAX_VERSIONS = 12;

const MAX_LIBRARY_PATH = 4096;
export const MAX_TRACKS = 256;
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

/** The reader's limits apply before a merge, file write or device autosave. */
export function encodeManifest(session: Session, sizes: number[]) {
  if (session.tracks.length > MAX_TRACKS) throw new Error(`Studio supports up to ${MAX_TRACKS} tracks per project. This project would have ${session.tracks.length}.`);
  const manifest = new TextEncoder().encode(JSON.stringify({ ...session, sizes }));
  if (manifest.byteLength > MAX_MANIFEST_BYTES) throw new Error("The project manifest exceeds the 16 MiB limit. Reduce project data before saving.");
  parseSession(session);
  return manifest;
}

/** A repair chain from a file: unknown modules and bad values are dropped or clamped. */
function repairChain(v: unknown): RepairChain | null {
  const c = obj(v);
  if (typeof c.from !== "string" || !c.from || c.from.length > 80 || !Array.isArray(c.steps)) return null;
  const steps: RepairStep[] = [];
  for (const raw of c.steps.slice(0, MAX_REPAIR_STEPS)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const kind = r.kind as RepairKind;
    if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(REPAIRS, kind)) continue;
    const given = r.params && typeof r.params === "object" ? (r.params as Record<string, unknown>) : {};
    const params: Record<string, number> = {};
    for (const spec of REPAIRS[kind].params) params[spec.key] = clampRepairParam(kind, spec.key, typeof given[spec.key] === "number" ? (given[spec.key] as number) : NaN);
    const step: RepairStep = { id: typeof r.id === "string" && r.id.length <= 80 ? r.id : "r" + steps.length, kind, on: r.on !== false, params };
    const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
    if (r.region && typeof r.region === "object") {
      const g = r.region as Record<string, unknown>;
      if ([g.start, g.end, g.low, g.high].every(finite))
        step.region = { start: clamp(g.start as number, 0, MAX_TIME), end: clamp(g.end as number, 0, MAX_TIME), low: clamp(g.low as number, 0, 96000), high: clamp(g.high as number, 0, 96000) };
    }
    if (Array.isArray(r.learn) && r.learn.length === 2 && r.learn.every(finite)) step.learn = [clamp(r.learn[0], 0, MAX_TIME), clamp(r.learn[1], 0, MAX_TIME)];
    if (Array.isArray(r.curve) && r.curve.length === MATCH_BANDS && r.curve.every(finite)) step.curve = r.curve.map((x: number) => clamp(x, -120, 120));
    if (typeof r.reference === "string") step.reference = r.reference.slice(0, 200);
    if (kind === "pitch" && Array.isArray(r.shifts))
      step.shifts = r.shifts.slice(0, 20000).flatMap((x) => {
        const q = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
        if (![q.start, q.end, q.shift].every(finite)) return [];
        const start = clamp(q.start as number, 0, MAX_TIME);
        return [{ start, end: clamp(q.end as number, start, MAX_TIME), shift: clamp(q.shift as number, -24, 24), ...(finite(q.flatten) && q.flatten > 0 ? { flatten: clamp(q.flatten, 0, 1) } : {}) }];
      });
    if (finite(r.t60)) step.t60 = clamp(r.t60 as number, 0, 20);
    if (Array.isArray(r.noise) && r.noise.length === MATCH_BANDS && r.noise.every(finite)) step.noise = r.noise.map((x: number) => clamp(x, -300, 60));
    if (Array.isArray(r.points) && r.points.length <= MAX_REDRAW_POINTS && r.points.every(finite)) step.points = r.points.map((x: number) => clamp(x, -1, 1));
    steps.push(step);
  }
  return { from: c.from, steps };
}

function sfxSpec(v: unknown): SfxSpec | null {
  const c = obj(v);
  if (typeof c.recipe !== "string" || !Object.prototype.hasOwnProperty.call(SFX_RECIPES, c.recipe)) return null;
  const params = c.params && typeof c.params === "object" ? (c.params as Record<string, number>) : {};
  const spec = clampSfx({ recipe: c.recipe as SfxRecipe, params, seed: typeof c.seed === "number" && Number.isFinite(c.seed) ? c.seed : 1 });
  spec.params.length = Math.min(spec.params.length, MAX_SFX_SECONDS);
  return spec;
}

export function parseSession(raw: unknown, nested = false): Session {
  const d = obj(raw);
  if (d.version !== 2) fail("Unsupported session version.");
  const base = emptySession();
  const sources: Source[] = list(d.sources).map((x) => {
    const s = obj(x);
    const voice = s.voice;
    if (voice !== undefined && !["bass", "keys", "percussion"].includes(voice as string)) fail("Unknown demo voice.");
    const origin = s.origin ? obj(s.origin) : null;
    const script = s.script ? obj(s.script) : null;
    const plugins = s.plugins ? pluginRender(s.plugins) : null;
    const repair = s.repair ? repairChain(s.repair) : null;
    const sfx = s.sfx ? sfxSpec(s.sfx) : null;
    const words = s.transcript ? transcript(s.transcript) : null;
    const field = s.field ? fieldInfo(s.field) : null;
    return {
      id: str(s.id, 80),
      name: str(s.name, 300),
      duration: voice ? DEMO_DURATION : num(s.duration, 0.0001, MAX_TIME),
      ...(voice ? { voice: voice as Source["voice"] } : {}),
      ...(s.kind === "video" && !voice ? { kind: "video" as const } : {}),
      ...(typeof s.library === "string" && s.library && s.library.length <= MAX_LIBRARY_PATH && !voice ? { library: s.library } : {}),
      ...(origin
        ? {
            origin: {
              from: str(origin.from, 80),
              speed: num(origin.speed, MIN_SPEED, MAX_SPEED),
              semitones: num(origin.semitones, -24, 24),
              ...(origin.warp ? { warp: warp(origin.warp) } : {}),
            },
          }
        : {}),
      ...(script && typeof script.code === "string" && script.code.length <= MAX_SCRIPT
        ? { script: { from: str(script.from, 80), name: typeof script.name === "string" ? script.name.slice(0, 100) : "Script", code: script.code } }
        : {}),
      ...(plugins ? { plugins } : {}),
      ...(repair ? { repair } : {}),
      ...(sfx ? { sfx } : {}),
      ...(words ? { transcript: words } : {}),
      ...(field ? { field } : {}),
    };
  });
  const sourceIds = new Set(sources.map((s) => s.id));
  if (sourceIds.size !== sources.length) fail("Duplicate source.");
  for (const x of sources) if (x.origin && (!sourceIds.has(x.origin.from) || x.origin.from === x.id)) delete x.origin;
  for (const x of sources) if (x.script && (!sourceIds.has(x.script.from) || x.script.from === x.id)) delete x.script;
  for (const x of sources) if (x.plugins?.from !== undefined && (!sourceIds.has(x.plugins.from) || x.plugins.from === x.id)) delete x.plugins;
  for (const x of sources) if (x.repair && (!sourceIds.has(x.repair.from) || x.repair.from === x.id)) delete x.repair;
  const audioSource = (id: string) => {
    const source = sources.find((x) => x.id === id) ?? fail("Clip without audio.");
    if (source.kind === "video") fail("A clip points at a video.");
    return source;
  };
  const link = (v: unknown) => (typeof v === "string" && v ? { link: v.slice(0, 80) } : {});
  const groupRef = (v: unknown) => (typeof v === "string" && v && v.length <= 80 ? { group: v } : {});
  const audioClip = (y: unknown): Clip => {
    const c = obj(y);
    const sourceId = str(c.sourceId, 80);
    return normalizeClip(
      {
        id: str(c.id, 80),
        sourceId,
        name: str(c.name, 300),
        start: num(c.start, 0, MAX_TIME),
        offset: num(c.offset, 0, MAX_TIME),
        length: num(c.length, 0, MAX_TIME),
        gain: num(c.gain, 0, 4),
        fadeIn: num(c.fadeIn ?? 0, 0, MAX_TIME),
        fadeOut: num(c.fadeOut ?? 0, 0, MAX_TIME),
        fadeInShape: fade(c.fadeInShape),
        fadeOutShape: fade(c.fadeOutShape),
        ...(c.mute === true ? { mute: true } : {}),
        ...(c.reverse === true ? { reverse: true } : {}),
        ...(typeof c.pan === "number" && c.pan ? { pan: num(c.pan, -1, 1) } : {}),
        ...link(c.link),
        ...envelope(c.envelope),
        ...groupRef(c.group),
      },
      audioSource(sourceId),
    );
  };
  const midiClip = (y: unknown): Clip => {
    const c = obj(y);
    const notes: Note[] = list(c.notes, 100000).map((z) => {
      const n = obj(z);
      return {
        pitch: Math.round(num(n.pitch, 0, 127)),
        velocity: num(n.velocity, 0, 1),
        time: num(n.time, 0, MAX_TIME),
        length: num(n.length, 0.001, MAX_TIME),
        ...(n.expr && cleanExpression(n.expr) ? { expr: cleanExpression(n.expr) } : {}),
      };
    });
    notes.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
    return normalizeClip({
      id: str(c.id, 80),
      sourceId: "",
      name: str(c.name, 300),
      start: num(c.start, 0, MAX_TIME),
      offset: num(c.offset, 0, MAX_TIME),
      length: num(c.length, 0.001, MAX_TIME),
      gain: num(c.gain ?? 1, 0, 4),
      fadeIn: 0,
      fadeOut: 0,
      fadeInShape: "equalPower",
      fadeOutShape: "equalPower",
      notes,
      ...(c.mute === true ? { mute: true } : {}),
      ...(typeof c.pan === "number" && c.pan ? { pan: num(c.pan, -1, 1) } : {}),
      ...(typeof c.pitch === "number" && Math.round(c.pitch) ? { pitch: Math.round(num(c.pitch, -48, 48)) } : {}),
      ...link(c.link),
      ...envelope(c.envelope),
      ...(c.pattern ? (() => { const pattern = cleanPattern(c.pattern); return pattern ? { pattern } : {}; })() : {}),
      ...groupRef(c.group),
    });
  };
  const ids = new Set<string>();
  const tracks: Track[] = list(d.tracks, MAX_TRACKS, "tracks").map((x) => {
    const t = obj(x);
    const id = str(t.id, 80);
    if (ids.has(id) || id === MASTER) fail("Duplicate track.");
    ids.add(id);
    const kind = t.kind === "bus" ? "bus" : t.kind === "midi" ? "midi" : "audio";
    const pos = list(t.position, 3);
    const clips: Clip[] = kind === "bus" ? [] : list(t.clips).map(kind === "midi" ? midiClip : audioClip);
    const takes: Take[] =
      kind === "audio"
        ? list(t.takes ?? [], 200).map((y) => {
            const k = obj(y);
            return { id: str(k.id, 80), name: typeof k.name === "string" ? k.name.slice(0, 100) : "Take", clips: list(k.clips, 1000).map(audioClip) };
          })
        : [];
    const instrument: Instrument | undefined = kind === "midi" ? clampInstrument(t.instrument ? (obj(t.instrument) as Partial<Instrument>) : undefined) : undefined;
    // A sample must be audio the session holds.
    if (instrument?.sample) {
      const found = sources.find((x) => x.id === instrument.sample);
      if (!found || found.kind === "video") delete instrument.sample;
    }
    const sends: Send[] = list(t.sends ?? [], 32).map((y) => {
      const s = obj(y);
      const regs = spans(s.regions);
      return {
        id: str(s.id, 80),
        target: str(s.target, 80),
        level: num(s.level, 0, MAX_VOLUME),
        pre: bool(s.pre),
        mute: bool(s.mute),
        ...(regs.length ? { regions: regs } : {}),
        ...(typeof s.delay === "number" && s.delay > 0 ? { delay: num(s.delay, 0, 4) } : {}),
        ...(typeof s.reverse === "number" && s.reverse > 0 ? { reverse: num(s.reverse, 0.01, 2) } : {}),
      };
    });
    return {
      id,
      kind,
      name: str(t.name, 300),
      color: color(t.color),
      clips,
      volume: num(t.volume, 0, MAX_VOLUME),
      pan: num(t.pan ?? 0, -1, 1),
      panMode: t.panMode === "3d" ? "3d" : "stereo",
      position: [num(pos[0], -3.4, 3.4), num(pos[1], 0.25, 3), num(pos[2], -4, 2)],
      mute: bool(t.mute),
      solo: bool(t.solo),
      phase: bool(t.phase),
      armed: bool(t.armed),
      output: typeof t.output === "string" ? t.output : MASTER,
      inserts: list(t.inserts ?? [], 16).map(effect),
      sends,
      automation: lanes(t.automation),
      automationMode: mode(t.automationMode),
      ...(instrument ? { instrument } : {}),
      ...(kind === "midi" && Array.isArray(t.midiFx) && t.midiFx.length
        ? { midiFx: t.midiFx.slice(0, 16).map((x, i) => cleanMidiFx(x, id + "-fx" + i)).filter((x): x is MidiFx => !!x) }
        : {}),
      ...(kind === "midi" && t.ignoreShared === true ? { ignoreShared: true } : {}),
      ...(kind !== "bus" && t.choke !== undefined ? { choke: num(t.choke, 0.001, 2) } : {}),
      ...(takes.length ? { takes, showTakes: bool(t.showTakes) } : {}),
      ...(typeof t.height === "number" && Number.isFinite(t.height) ? { height: Math.round(num(t.height, TRACK_ROW_MIN, TRACK_ROW_MAX)) } : {}),
      ...spatial(t.spatial),
      ...(kind !== "bus" && t.freeze ? frozen(t.freeze) : {}),
      ...(typeof t.tempo === "number" && Number.isFinite(t.tempo) ? { tempo: num(t.tempo, 20, 300) } : {}),
    };
  });
  // Routing must point at busses that exist; anything else goes to the master.
  function frozen(v: unknown) {
    if (!v || typeof v !== "object") return {};
    const f = v as Record<string, unknown>;
    const found = typeof f.sourceId === "string" ? sources.find((x) => x.id === f.sourceId) : undefined;
    if (!found || found.kind === "video" || typeof f.key !== "string" || f.key.length > 4 * 1024 * 1024 || !finite(f.start)) return {};
    return { freeze: { sourceId: found.id, key: f.key, start: clamp(f.start, 0, MAX_TIME) } };
  }
  const busses = new Set(tracks.filter((t) => t.kind === "bus").map((t) => t.id));
  for (const t of tracks) {
    if (t.output !== MASTER && (!busses.has(t.output) || t.output === t.id)) t.output = MASTER;
    // A send back into its own bus is only kept when it is delayed (a feedback loop).
    t.sends = t.sends.filter((s) => busses.has(s.target) && (s.target !== t.id || !!s.delay));
  }
  const m = d.master ? obj(d.master) : {};
  const markers: Marker[] = list(d.markers ?? [], 1000, "markers").map((x) => {
    const k = obj(x);
    return { id: str(k.id, 80), time: num(k.time, 0, MAX_TIME), name: typeof k.name === "string" ? k.name.slice(0, 100) : "" };
  });
  const loop = d.loop ? obj(d.loop) : {};
  const meter = Array.isArray(d.meter) ? d.meter : [4, 4];
  const lower = [2, 4, 8, 16].includes(meter[1] as number) ? (meter[1] as number) : 4;
  const start = num(loop.start ?? 0, 0, MAX_TIME);
  let video: VideoTrack | undefined;
  if (d.video) {
    const v = obj(d.video);
    const id = str(v.sourceId, 80);
    if (sources.find((x) => x.id === id)?.kind !== "video") fail("The video track has no video.");
    video = { sourceId: id, start: num(v.start ?? 0, 0, MAX_TIME) };
  }
  const midiMap: MidiMapping[] = list(d.midiMap ?? [], 512, "MIDI mappings").map((x) => {
    const m = obj(x);
    return {
      id: str(m.id, 80),
      channel: Math.round(num(m.channel ?? -1, -1, 15)),
      cc: Math.round(num(m.cc, 0, 127)),
      strip: str(m.strip, 80),
      param: str(m.param, 200),
    };
  });
  const tempoMap = list(d.tempoMap ?? [], 1000).map((x) => {
    const c = obj(x);
    const m = Array.isArray(c.meter) ? c.meter : [4, 4];
    return {
      bar: Math.round(num(c.bar, 1, 100000)),
      tempo: num(c.tempo, 20, 300),
      meter: [Math.round(num(m[0] ?? 4, 1, 32)), [2, 4, 8, 16].includes(m[1] as number) ? (m[1] as number) : 4] as [number, number],
      ...(c.ramp === true ? { ramp: true } : {}),
    };
  });
  tempoMap.sort((a, b) => a.bar - b.bar);
  const punch = punchRange(d.punch);
  const click = clickSettings(d.click);
  const notes = comments(d.comments);
  const tc = timecode(d.timecode);
  const adr = adrCues(d.adr);
  const groups: ClipGroup[] = Array.isArray(d.groups)
    ? d.groups.slice(0, 5000).flatMap((x) => {
        if (!x || typeof x !== "object") return [];
        const g = x as Record<string, unknown>;
        return typeof g.id === "string" && g.id && g.id.length <= 80
          ? [{ id: g.id, name: text(g.name, 100) || "Group", ...(typeof g.parent === "string" && g.parent && g.parent !== g.id ? { parent: g.parent.slice(0, 80) } : {}) }]
          : [];
      })
    : [];
  // Parents must exist and never loop; clips must point at known groups.
  const groupIds = new Set(groups.map((g) => g.id));
  for (const g of groups) if (g.parent && !groupIds.has(g.parent)) delete g.parent;
  for (const g of groups) {
    const seen = new Set([g.id]);
    for (let p = g.parent; p; p = groups.find((x) => x.id === p)?.parent) {
      if (seen.has(p)) {
        delete g.parent;
        break;
      }
      seen.add(p);
    }
  }
  for (const t of tracks) for (const c of t.clips) if (c.group && !groupIds.has(c.group)) delete c.group;
  const guides = Array.isArray(d.tempoGuides) ? d.tempoGuides.slice(0, 10000).filter(finite).map((x) => clamp(x, 0, MAX_TIME)).sort((a, b) => a - b) : [];
  const versions: Version[] = nested || !Array.isArray(d.versions)
    ? []
    : d.versions.slice(-MAX_VERSIONS).flatMap((x) => {
        if (!x || typeof x !== "object") return [];
        const v = x as Record<string, unknown>;
        if (typeof v.id !== "string" || !v.id || v.id.length > 80) return [];
        try {
          return [{ id: v.id, name: text(v.name, 100) || "Version", at: finite(v.at) ? v.at : 0, ...(typeof v.note === "string" && v.note ? { note: v.note.slice(0, 2000) } : {}), session: parseSession(v.session, true) }];
        } catch {
          return [];
        }
      });
  const regions: Region[] = Array.isArray(d.regions)
    ? d.regions.slice(0, 500).flatMap((x) => {
        if (!x || typeof x !== "object") return [];
        const r = x as Record<string, unknown>;
        const kind = r.kind === "loop" || r.kind === "choke" || r.kind === "start" ? r.kind : null;
        if (!kind || typeof r.id !== "string" || !r.id || r.id.length > 80 || !finite(r.start)) return [];
        const start = clamp(r.start, 0, MAX_TIME);
        const end = kind === "start" ? start : clamp(finite(r.end) ? r.end : start, start + 0.01, MAX_TIME);
        const span = kind === "loop" ? clamp(finite(r.span) ? r.span : end - start, 0.01, end - start) : undefined;
        return [{ id: r.id, kind, start, end, ...(span !== undefined ? { span } : {}), ...(typeof r.name === "string" && r.name ? { name: r.name.slice(0, 100) } : {}) }];
      })
    : [];
  const scenes: Scene[] = nested || !Array.isArray(d.scenes)
    ? []
    : d.scenes.slice(0, MAX_SCENES).flatMap((x) => {
        if (!x || typeof x !== "object") return [];
        const v = x as Record<string, unknown>;
        if (typeof v.id !== "string" || !v.id || v.id.length > 80) return [];
        try {
          // A scene's clips play the project's shared sources, so they are checked against those.
          const inner = v.session && typeof v.session === "object" ? { ...(v.session as object), sources: d.sources } : v.session;
          return [{ id: v.id, name: text(v.name, 100) || "Scene", session: { ...parseSession(inner, true), sources: [] } }];
        } catch {
          return [];
        }
      });
  return {
    version: 2,
    name: typeof d.name === "string" ? d.name.slice(0, 100).trim() || undefined : undefined,
    tempo: num(d.tempo ?? 120, 20, 300),
    meter: [Math.round(num(meter[0] ?? 4, 1, 32)), lower],
    sources,
    tracks,
    master: {
      volume: num(m.volume ?? 1, 0, MAX_VOLUME),
      ...(m.softClip === true ? { softClip: true } : {}),
      inserts: list(m.inserts ?? [], 16).map(effect),
      automation: lanes(m.automation),
      automationMode: mode(m.automationMode),
    },
    markers,
    loop: { start, end: Math.max(start + 0.05, num(loop.end ?? base.loop.end, 0, MAX_TIME)), enabled: bool(loop.enabled) },
    ...(video ? { video } : {}),
    ...(midiMap.length ? { midiMap } : {}),
    ...(Array.isArray(d.chords) && d.chords.length
      ? { chords: sortChords(d.chords.slice(0, 4000).map((x, i) => cleanChord(x, "chord" + i)).filter((x): x is ChordEvent => !!x)) }
      : {}),
    ...(Array.isArray(d.grooves) && d.grooves.length
      ? { grooves: d.grooves.slice(0, 200).map(cleanGroove).filter((x): x is Groove => !!x) }
      : {}),
    ...(tempoMap.length ? { tempoMap: tempoMap.filter((c, i) => i === 0 || c.bar !== tempoMap[i - 1].bar) } : {}),
    ...(() => {
      // Launcher slots keep clips of their track's kind, on tracks the session has.
      const kinds = new Map(tracks.map((t) => [t.id, t.kind]));
      const launcher = cleanLauncher(d.launcher, new Set(tracks.filter((t) => t.kind !== "bus").map((t) => t.id)), (c) => {
        try {
          const raw = obj(c);
          return Array.isArray(raw.notes) ? midiClip(c) : audioClip(c);
        } catch {
          return null;
        }
      });
      if (!launcher) return {};
      return { launcher: { ...launcher, slots: launcher.slots.filter((x) => Array.isArray(x.clip.notes) === (kinds.get(x.track) === "midi")) } };
    })(),
    ...meta(d.meta),
    ...timelineBlocks(d.blocks, tracks),
    ...modulators(d.modulators, tracks),
    ...snapshots(d.snapshots),
    ...ampModels(d.ampModels),
    ...(Array.isArray(d.references) && d.references.some((r) => sources.some((x) => x.id === r))
      ? { references: [...new Set(d.references.filter((r): r is string => typeof r === "string" && sources.some((x) => x.id === r)))].slice(0, 16) }
      : {}),
    ...(d.mixerLayout && typeof d.mixerLayout === "object" ? { mixerLayout: normalizeLayout(d.mixerLayout, [...tracks.map((t) => t.id), MASTER]) } : {}),
    ...(punch ? { punch } : {}),
    ...(click ? { click } : {}),
    ...(notes.length ? { comments: notes } : {}),
    ...(tc ? { timecode: tc } : {}),
    ...(adr.length ? { adr } : {}),
    ...(versions.length ? { versions } : {}),
    ...(groups.length ? { groups } : {}),
    ...(d.freeTime === true ? { freeTime: true } : {}),
    ...(guides.length ? { tempoGuides: guides } : {}),
    ...(regions.length ? { regions } : {}),
    ...(scenes.length ? { scenes } : {}),
    ...(scenes.length && typeof d.scene === "string" && d.scene ? { scene: d.scene.slice(0, 100) } : {}),
  };
}

/** Gives every source a fresh id; a file from another browser may reuse local ids for different audio. */
export function remapSources(s: Session, fresh: () => string, shared?: Map<string, string>): { session: Session; map: Map<string, string> } {
  const map = shared ?? new Map<string, string>();
  for (const src of s.sources) if (!map.has(src.id)) map.set(src.id, src.voice ? src.id : fresh());
  const clip = (c: Clip) => (c.notes ? c : { ...c, sourceId: map.get(c.sourceId)! });
  const fxIr = (e: Effect): Effect => (e.ir ? { ...e, ir: map.get(e.ir) ?? e.ir } : e);
  const remapped: Session = {
    ...s,
    sources: s.sources.map((x) => ({ ...x, id: map.get(x.id)!, ...(x.origin ? { origin: { ...x.origin, from: map.get(x.origin.from)! } } : {}), ...(x.script ? { script: { ...x.script, from: map.get(x.script.from)! } } : {}), ...(x.plugins?.from !== undefined ? { plugins: { ...x.plugins, from: map.get(x.plugins.from)! } } : {}), ...(x.repair ? { repair: { ...x.repair, from: map.get(x.repair.from)! } } : {}) })),
    tracks: s.tracks.map((t) => ({
      ...t,
      inserts: t.inserts.map(fxIr),
      clips: t.clips.map(clip),
      ...(t.instrument?.sample ? { instrument: { ...t.instrument, sample: map.get(t.instrument.sample) ?? t.instrument.sample } } : {}),
      ...(t.takes ? { takes: t.takes.map((k) => ({ ...k, clips: k.clips.map(clip) })) } : {}),
      ...(t.freeze ? { freeze: { ...t.freeze, sourceId: map.get(t.freeze.sourceId) ?? t.freeze.sourceId } } : {}),
    })),
    master: { ...s.master, inserts: s.master.inserts.map(fxIr) },
    ...(s.references ? { references: s.references.map((r) => map.get(r) ?? r) } : {}),
    ...(s.blocks ? { blocks: { ...s.blocks, fx: s.blocks.fx.map((x) => ({ ...x, effect: fxIr(x.effect), ...(x.bake ? { bake: { ...x.bake, tracks: Object.fromEntries(Object.entries(x.bake.tracks).map(([id, b]) => [id, { ...b, sourceId: map.get(b.sourceId) ?? b.sourceId }])) } } : {}) })) } } : {}),
    ...(s.launcher ? { launcher: { ...s.launcher, slots: s.launcher.slots.map((x) => ({ ...x, clip: clip(x.clip) })) } } : {}),
    ...(s.video ? { video: { ...s.video, sourceId: map.get(s.video.sourceId)! } } : {}),
    ...(s.versions ? { versions: s.versions.map((v) => ({ ...v, session: remapSources(v.session, fresh, map).session })) } : {}),
    ...(s.scenes ? { scenes: s.scenes.map((v) => ({ ...v, session: remapSources(v.session, fresh, map).session })) } : {}),
  };
  // A bake or freeze that was current stays current under the new source ids.
  if (s.blocks && remapped.blocks) {
    const was = new Set(s.blocks.fx.filter((b) => bakeState(s, b) === "baked").map((b) => b.id));
    const fx = remapped.blocks.fx;
    remapped.blocks = { ...remapped.blocks, fx: fx.map((b) => (b.bake && was.has(b.id) ? { ...b, bake: { ...b.bake, key: bakeKey(remapped, b) } } : b)) };
  }
  remapped.tracks = remapped.tracks.map((t, i) => {
    const before = s.tracks[i];
    return t.freeze && before?.freeze && before.freeze.key === freezeKey(s, before) ? { ...t, freeze: { ...t.freeze, key: freezeKey(remapped, t) } } : t;
  });
  return { map, session: remapped };
}
