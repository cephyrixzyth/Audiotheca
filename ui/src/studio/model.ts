/**
 * Studio session document, version 2.
 *
 * The session is plain data: tracks hold clips that point at sources, plus the
 * mixer state (inserts, sends, routing, automation lanes), tempo, markers and
 * the loop range. Decoded audio lives outside the document in an AudioBank
 * keyed by source id, so cloning a session is cheap and undo keeps whole
 * snapshots. The layering follows SoundCraft's design (MIT OR Apache-2.0,
 * https://github.com/storytold/soundcraft): the document, the mix engine and
 * the commands know nothing about React.
 */
import type { Point, Project as LegacyProject, Voice } from "./session";
import { COLORS, DEMO_DURATION, clamp } from "./session";
import { defaultEffect } from "./effects";
import type { Effect } from "./effects";
import { defaultInstrument } from "./instrument";
import type { Instrument } from "./instrument";
import type { EnvPoint, Warp } from "./shape";

export type { Point, Voice };
export { clamp };

export type FadeShape = "linear" | "equalPower" | "exponential" | "sCurve";
export const FADE_SHAPES: { id: FadeShape; label: string }[] = [
  { id: "equalPower", label: "Equal power" },
  { id: "linear", label: "Linear" },
  { id: "exponential", label: "Exponential" },
  { id: "sCurve", label: "S-curve" },
];

/** A MIDI note. Times are seconds from the clip's content origin, like audio offsets. */
export type Note = {
  pitch: number;
  /** 0..1 */
  velocity: number;
  time: number;
  length: number;
};

export type Clip = {
  id: string;
  /** Audio source id; empty for MIDI clips. */
  sourceId: string;
  name: string;
  /** Timeline position of the clip's first sample, in seconds. */
  start: number;
  /** Where the clip begins inside its source, in seconds. */
  offset: number;
  length: number;
  /** Linear clip gain. */
  gain: number;
  fadeIn: number;
  fadeOut: number;
  fadeInShape: FadeShape;
  fadeOutShape: FadeShape;
  mute?: boolean;
  /** Audio clips: plays the clip window backwards. */
  reverse?: boolean;
  /**
   * Linked copies share this id: an edit to one clip's contents (notes, gain,
   * fades, trim, reverse, audio) is made to every clip with the same link.
   */
  link?: string;
  /** Clip volume envelope (gain over the clip's content time). */
  envelope?: EnvPoint[];
  /** Present on MIDI clips: the notes the clip window shows. */
  notes?: Note[];
};

export const isMidi = (c: Clip) => Array.isArray(c.notes);

export type Source = {
  id: string;
  name: string;
  duration: number;
  voice?: Voice;
  /** "video" for an imported film; audio otherwise. */
  kind?: "video";
  /** A time-stretched, pitch-shifted or warped render of another source. */
  origin?: { from: string; speed: number; semitones: number; warp?: Warp };
};

/** A recorded pass kept for comping. Its clips point at sources like comp clips do. */
export type Take = { id: string; name: string; clips: Clip[] };

export type VideoTrack = {
  sourceId: string;
  /** Timeline position of the first frame, in seconds. */
  start: number;
};

export type Send = {
  id: string;
  target: string;
  /** Linear send level. */
  level: number;
  pre: boolean;
  mute?: boolean;
};

export type AutomationPoint = { time: number; value: number };
export type AutomationLane = {
  id: string;
  /** "volume", "pan", "mute", "send:<sendId>" or "fx:<effectId>:<param>". */
  param: string;
  points: AutomationPoint[];
  show: boolean;
};
export type AutomationMode = "off" | "read" | "touch" | "latch" | "write";
export const AUTOMATION_MODES: AutomationMode[] = [
  "off",
  "read",
  "touch",
  "latch",
  "write",
];

export type TrackKind = "audio" | "midi" | "bus";
export type PanMode = "stereo" | "3d";
export const MASTER = "master";

export type Track = {
  id: string;
  kind: TrackKind;
  name: string;
  color: string;
  clips: Clip[];
  /** Linear fader gain, 0 to 2 (+6 dB). */
  volume: number;
  /** Stereo pan, -1 (left) to 1 (right). */
  pan: number;
  panMode: PanMode;
  position: Point;
  mute: boolean;
  solo: boolean;
  phase: boolean;
  armed: boolean;
  /** "master" or the id of a bus track. */
  output: string;
  inserts: Effect[];
  sends: Send[];
  automation: AutomationLane[];
  automationMode: AutomationMode;
  /** MIDI tracks: the built-in instrument that plays the notes. */
  instrument?: Instrument;
  /** Choke: each clip (or MIDI note) stops when the next starts, fading over this many seconds. */
  choke?: number;
  /** Recorded passes for comping (audio tracks). */
  takes?: Take[];
  showTakes?: boolean;
};

/** Tracks that hold clips (audio or MIDI). */
export const holdsClips = (t: Pick<Track, "kind">) => t.kind !== "bus";

export type MasterStrip = {
  volume: number;
  /** Rounds off peaks above about -3 dBFS so the output never passes 0 dBFS. */
  softClip?: boolean;
  inserts: Effect[];
  automation: AutomationLane[];
  automationMode: AutomationMode;
};

export type Marker = { id: string; time: number; name: string };

/** A MIDI controller knob or fader bound to a mixer or effect control. */
export type MidiMapping = {
  id: string;
  /** MIDI channel 0-15, or -1 for any channel. */
  channel: number;
  cc: number;
  /** Strip id ("master" or a track id). */
  strip: string;
  /** Automation parameter name: "volume", "pan", "send:<id>" or "fx:<id>:<key>". */
  param: string;
};
export type LoopRange = { start: number; end: number; enabled: boolean };

export type Session = {
  version: 2;
  name?: string;
  tempo: number;
  meter: [number, number];
  sources: Source[];
  tracks: Track[];
  master: MasterStrip;
  markers: Marker[];
  loop: LoopRange;
  video?: VideoTrack;
  midiMap?: MidiMapping[];
};

export const MIN_CLIP = 0.01;
export const MAX_TIME = 4 * 3600;
export const MAX_VOLUME = 2;

export const sessionName = (s: Session) => s.name?.trim() || "Studio session";
export const sessionFilename = (s: Session) =>
  sessionName(s)
    .replace(/[^\p{L}\p{N} ._-]/gu, "_")
    .slice(0, 100) || "Studio session";

export const toDb = (gain: number) =>
  gain <= 0.00001 ? -Infinity : 20 * Math.log10(gain);
export const fromDb = (db: number) => (db <= -96 ? 0 : 10 ** (db / 20));
export const formatDb = (gain: number) => {
  const db = toDb(gain);
  return db === -Infinity ? "-∞ dB" : (db > 0 ? "+" : "") + db.toFixed(1) + " dB";
};

export function defaultPosition(index: number): Point {
  const angle = ((index * 2.4) % (Math.PI * 1.2)) - Math.PI * 0.6;
  return [Math.sin(angle) * 1.55, 1.45, -1.7 - Math.cos(angle) * 0.75];
}

export function newClip(
  id: string,
  source: Source,
  start: number,
  name = source.name,
): Clip {
  return {
    id,
    sourceId: source.id,
    name,
    start: clamp(start, 0, MAX_TIME),
    offset: 0,
    length: source.duration,
    gain: 1,
    fadeIn: 0,
    fadeOut: 0,
    fadeInShape: "equalPower",
    fadeOutShape: "equalPower",
  };
}

export function newTrack(
  id: string,
  name: string,
  index: number,
  kind: TrackKind = "audio",
): Track {
  const t: Track = {
    id,
    kind,
    name,
    color: COLORS[index % COLORS.length],
    clips: [],
    volume: kind === "bus" ? 1 : 0.7,
    pan: 0,
    panMode: "stereo",
    position: defaultPosition(index),
    mute: false,
    solo: false,
    phase: false,
    armed: false,
    output: MASTER,
    inserts: [],
    sends: [],
    automation: [],
    automationMode: "read",
  };
  if (kind === "midi") t.instrument = defaultInstrument();
  return t;
}

export function emptySession(): Session {
  return {
    version: 2,
    tempo: 120,
    meter: [4, 4],
    sources: [],
    tracks: [],
    master: { volume: 1, softClip: true, inserts: [], automation: [], automationMode: "read" },
    markers: [],
    loop: { start: 0, end: 8, enabled: false },
  };
}

/** The built-in demo: three synthesized voices placed in the listening room, plus a reverb bus. */
export function demoSession(): Session {
  const voices: Voice[] = ["bass", "keys", "percussion"];
  const names = ["Low tide", "Glass keys", "Brush pulse"];
  const positions: Point[] = [
    [-1.22, 1.4, -1.85],
    [0, 1.72, -2.48],
    [1.22, 1.4, -1.85],
  ];
  const session = emptySession();
  session.tempo = 160;
  session.loop = { start: 0, end: 6, enabled: false };
  const reverb = newTrack("demo-room", "Room reverb", 3, "bus");
  const room = defaultEffect("reverb", "demo-room-fx");
  room.params.mix = 1;
  reverb.inserts = [room];
  reverb.color = "#9fb4c8";
  session.sources = voices.map((voice, i) => ({
    id: voice,
    name: names[i],
    duration: DEMO_DURATION,
    voice,
  }));
  session.tracks = voices.map((voice, i) => {
    const t = newTrack(voice, names[i], i);
    t.panMode = "3d";
    t.position = positions[i];
    t.clips = [newClip(voice + "-clip", session.sources[i], 0)];
    t.sends = [{ id: voice + "-send", target: reverb.id, level: 0.18, pre: false }];
    return t;
  });
  session.tracks.push(reverb);
  return session;
}

/** Converts a version 1 (one clip per track) project. Source ids keep the old track ids. */
export function migrateLegacy(project: LegacyProject): Session {
  const session = emptySession();
  session.name = project.name;
  project.tracks.forEach((old, i) => {
    const source: Source = {
      id: old.id,
      name: old.name,
      duration: old.duration,
      ...(old.voice ? { voice: old.voice } : {}),
    };
    session.sources.push(source);
    const track = newTrack(old.id, old.name, i);
    track.color = old.color;
    track.volume = old.volume;
    track.mute = old.mute;
    track.solo = old.solo;
    track.position = old.position;
    track.panMode = "3d";
    track.clips = [
      {
        ...newClip(old.id + "-clip", source, old.offset, old.name),
        offset: old.start,
        length: old.end - old.start,
      },
    ];
    session.tracks.push(track);
  });
  return session;
}

export const clipEnd = (c: Clip) => c.start + c.length;

export function sessionLength(s: Session) {
  let end = 0;
  for (const t of s.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

/** Every source the session still needs: clips, takes, the video, and the originals of stretched audio. */
export function usedSources(s: Session): Set<string> {
  const used = new Set<string>();
  for (const t of s.tracks) {
    for (const c of t.clips) if (!isMidi(c)) used.add(c.sourceId);
    for (const k of t.takes ?? []) for (const c of k.clips) used.add(c.sourceId);
  }
  if (s.video) used.add(s.video.sourceId);
  for (const x of s.sources) if (used.has(x.id) && x.origin) used.add(x.origin.from);
  return used;
}

export function findClip(s: Session, clipId: string) {
  for (const track of s.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return undefined;
}

export const sourceOf = (s: Session, id: string) =>
  s.sources.find((x) => x.id === id);

/** Clamps a clip so it stays inside its source and its fades fit. */
export function normalizeClip(clip: Clip, source?: Source): Clip {
  const duration = isMidi(clip) ? MAX_TIME : (source?.duration ?? clip.offset + clip.length);
  const c = { ...clip };
  c.offset = clamp(c.offset, 0, Math.max(0, duration - MIN_CLIP));
  c.length = clamp(c.length, Math.min(MIN_CLIP, duration), duration - c.offset);
  c.start = clamp(c.start, 0, MAX_TIME);
  c.gain = clamp(c.gain, 0, 4);
  c.fadeIn = clamp(c.fadeIn, 0, c.length);
  c.fadeOut = clamp(c.fadeOut, 0, c.length - c.fadeIn);
  return c;
}

export function mapTrack(
  s: Session,
  id: string,
  fn: (t: Track) => Track,
): Session {
  return { ...s, tracks: s.tracks.map((t) => (t.id === id ? fn(t) : t)) };
}

export function editTrack(s: Session, id: string, patch: Partial<Track>): Session {
  return mapTrack(s, id, (t) => {
    const n = { ...t, ...patch };
    n.volume = clamp(n.volume, 0, MAX_VOLUME);
    n.pan = clamp(n.pan, -1, 1);
    n.position = [
      clamp(n.position[0], -3.4, 3.4),
      clamp(n.position[1], 0.25, 3),
      clamp(n.position[2], -4, 2),
    ];
    if (patch.output !== undefined && !allowedOutputs(s, t.id).includes(n.output))
      n.output = t.output;
    return n;
  });
}

export function editClip(s: Session, clipId: string, patch: Partial<Clip>): Session {
  return {
    ...s,
    tracks: s.tracks.map((t) =>
      t.clips.some((c) => c.id === clipId)
        ? {
            ...t,
            clips: t.clips.map((c) =>
              c.id === clipId
                ? normalizeClip({ ...c, ...patch }, sourceOf(s, c.sourceId))
                : c,
            ),
          }
        : t,
    ),
  };
}

/** Bus ids a track feeds, directly or through other busses. */
function downstream(s: Session, id: string, seen = new Set<string>()): Set<string> {
  const t = s.tracks.find((x) => x.id === id);
  if (!t || seen.has(id)) return seen;
  seen.add(id);
  for (const target of [t.output, ...t.sends.map((x) => x.target)])
    if (target !== MASTER) downstream(s, target, seen);
  return seen;
}

/** Outputs (and send targets) that cannot create a feedback loop. */
export function allowedOutputs(s: Session, trackId: string): string[] {
  return [
    MASTER,
    ...s.tracks
      .filter((b) => b.kind === "bus" && b.id !== trackId && !downstream(s, b.id).has(trackId))
      .map((b) => b.id),
  ];
}

/**
 * Which strips pass sound. Mute wins over solo. A bus stays open when a soloed
 * track feeds it (implicit solo), so soloing a vocal keeps its reverb return.
 */
export function audibleTracks(s: Session): Set<string> {
  const soloed = s.tracks.filter((t) => t.solo);
  const open = new Set<string>();
  if (!soloed.length) {
    for (const t of s.tracks) if (!t.mute) open.add(t.id);
    return open;
  }
  for (const t of soloed) for (const id of downstream(s, t.id)) open.add(id);
  for (const t of s.tracks) if (t.mute) open.delete(t.id);
  return open;
}

/* ---- Tempo and grid ---- */

export const beatSeconds = (s: Pick<Session, "tempo" | "meter">) =>
  (60 / s.tempo) * (4 / s.meter[1]);
export const barSeconds = (s: Pick<Session, "tempo" | "meter">) =>
  beatSeconds(s) * s.meter[0];

export type GridSize = "bar" | "beat" | "half" | "quarter" | "eighth" | "second" | "tenth";
export const GRID_SIZES: { id: GridSize; label: string }[] = [
  { id: "bar", label: "1 bar" },
  { id: "beat", label: "1 beat" },
  { id: "half", label: "1/2 beat" },
  { id: "quarter", label: "1/4 beat" },
  { id: "eighth", label: "1/8 beat" },
  { id: "second", label: "1 second" },
  { id: "tenth", label: "0.1 second" },
];
export function gridSeconds(s: Pick<Session, "tempo" | "meter">, grid: GridSize) {
  const beat = beatSeconds(s);
  return {
    bar: barSeconds(s),
    beat,
    half: beat / 2,
    quarter: beat / 4,
    eighth: beat / 8,
    second: 1,
    tenth: 0.1,
  }[grid];
}
export const snap = (time: number, step: number) =>
  step > 0 ? Math.round(time / step) * step : time;

export function formatBars(s: Pick<Session, "tempo" | "meter">, time: number) {
  const beat = beatSeconds(s);
  const totalBeats = time / beat;
  const bar = Math.floor(totalBeats / s.meter[0]) + 1;
  const inBar = totalBeats - (bar - 1) * s.meter[0];
  const b = Math.floor(inBar + 1e-9) + 1;
  const ticks = Math.floor((inBar - (b - 1)) * 960 + 1e-6);
  return `${bar}|${b}|${String(ticks).padStart(3, "0")}`;
}
export function formatClock(time: number) {
  const t = Math.max(0, time);
  const m = Math.floor(t / 60);
  const sec = t - m * 60;
  return `${m}:${sec.toFixed(3).padStart(6, "0")}`;
}
export const seconds = (n: number) => n.toFixed(2) + " s";

/* ---- Mixer strips (tracks and the master) ---- */

export type StripView = Pick<Track, "id" | "name" | "volume" | "pan" | "mute" | "sends" | "inserts" | "automation" | "automationMode"> & {
  master: boolean;
};

export function stripOf(s: Session, id: string): StripView | undefined {
  if (id === MASTER)
    return { ...s.master, id: MASTER, name: "Master", pan: 0, mute: false, sends: [], master: true };
  const t = s.tracks.find((x) => x.id === id);
  return t && { ...t, master: false };
}

/** Changes a strip's automation lanes or mode, on a track or the master. */
export function mapStripAutomation(
  s: Session,
  id: string,
  fn: (strip: { automation: AutomationLane[]; automationMode: AutomationMode }) => {
    automation: AutomationLane[];
    automationMode: AutomationMode;
  },
): Session {
  if (id === MASTER) {
    const r = fn(s.master);
    return { ...s, master: { ...s.master, automation: r.automation, automationMode: r.automationMode } };
  }
  return mapTrack(s, id, (t) => ({ ...t, ...fn(t) }));
}
