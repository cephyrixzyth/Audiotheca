/**
 * Studio session document, version 2.
 *
 * The session is plain data: tracks hold clips that point at sources, plus the
 * mixer state (inserts, sends, routing, automation lanes), tempo, markers and
 * the loop range. Decoded audio lives outside the document in an AudioBank
 * keyed by source id, so cloning a session is cheap and undo keeps whole
 * snapshots. The document, the mix engine and the commands know nothing
 * about React.
 */
import type { Launcher } from "./launcher";
import type { Point, Project as LegacyProject, Voice } from "./session";
import { COLORS, DEMO_DURATION, clamp } from "./session";
import { defaultEffect } from "./effects";
import { updateGroup } from "./surfaceLayout";
import type { LayoutGroup, SurfaceLayout } from "./surfaceLayout";
import type { Effect } from "./effects";
import type { AmpModel } from "./nam";
import { defaultInstrument } from "./instrument";
import type { Instrument } from "./instrument";
import type { EnvPoint, Warp } from "./shape";
import type { PluginRender } from "./plugins";
import type { RepairChain } from "./restore";
import type { SfxSpec } from "./sfx";
import type { StepPattern } from "./sequencer";
import type { ChordEvent, Groove, MidiFx } from "./midiFx";

export type { Point, Voice };
export type { SpatialRole } from "./surround";
import type { TimelineBlocks } from "./blocks";
import type { Modulator } from "./modulators";
import type { MixSnapshot } from "./mixSnapshots";
import type { SpatialRole } from "./surround";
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
  /** Per-note expression (MPE): curves in seconds from the note's start. */
  expr?: NoteExpression;
};

/** A point on a per-note expression curve: `t` seconds after the note starts. */
export type ExprPoint = { t: number; v: number };
/**
 * Per-note expression, as MPE controllers send it: pitch bend in semitones,
 * pressure 0..1 (scales the note's level) and timbre 0..1 (the CC 74 slide,
 * opening a filter on the note).
 */
export type NoteExpression = { bend?: ExprPoint[]; pressure?: ExprPoint[]; timbre?: ExprPoint[] };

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
  /** MIDI clips: a step-sequencer pattern that plays (looping) alongside the notes. */
  pattern?: StepPattern;
  /** Clip pan offset, -1 (left) to 1 (right), on top of the track's pan. */
  pan?: number;
  /** MIDI clips: semitones added to every note the clip plays. */
  pitch?: number;
  /** The clip group (block of clips that select and move together) the clip is in. */
  group?: string;
};

/** A named group of clips; `parent` nests it inside another group. */
export type ClipGroup = { id: string; name: string; parent?: string };

export const isMidi = (c: Clip) => Array.isArray(c.notes);

export type Source = {
  id: string;
  name: string;
  duration: number;
  voice?: Voice;
  /** "video" for an imported film; audio otherwise. */
  kind?: "video";
  /** The Library file this audio came from, when it was added from the Library. */
  library?: string;
  /** A time-stretched, pitch-shifted or warped render of another source. */
  origin?: { from: string; speed: number; semitones: number; warp?: Warp };
  /** Audio made by running a clip script over another source. */
  script?: { from: string; name: string; code: string };
  /** Audio rendered through third-party plugins: another source's audio, or a MIDI clip's notes. */
  plugins?: PluginRender;
  /** Audio restored or cleaned from another source by a chain of repair modules. */
  repair?: RepairChain;
  /** A sound effect made in the sound designer (no source underneath). */
  sfx?: SfxSpec;
  /** Words spoken in this audio, with times in the source's own seconds. */
  transcript?: Transcript;
  /** Field recorder details read from the file (BWF and iXML). */
  field?: FieldInfo;
};

/** A spoken word (or a pause marker) in a source, in the source's own seconds. */
export type Word = { start: number; end: number; text: string; speaker?: string };
export type Transcript = { words: Word[]; language?: string; engine?: string; at?: number };

/** What a field recorder wrote into a file. */
export type FieldInfo = {
  /** Samples since midnight at the start of the file (BWF time reference), as seconds. */
  timecode?: number;
  /** The recorder's frame rate, when the file says. */
  fps?: number;
  scene?: string;
  take?: string;
  tape?: string;
  note?: string;
  /** The recorder's name for this channel. */
  channel?: string;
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
  /** Timeline spans the send is open in (seconds). Unset is always open. */
  regions?: { start: number; end: number }[];
  /** Seconds the receive sounds after the send. A delayed send may feed back into its own path. */
  delay?: number;
  /** The receive sits before the send: the audio arrives reversed, in windows this many seconds long. */
  reverse?: number;
};

export type AutomationPoint = { time: number; value: number };
export type AutomationLane = {
  id: string;
  /** "volume", "pan", "mute", "send:<sendId>" or "fx:<effectId>:<param>". */
  param: string;
  points: AutomationPoint[];
  show: boolean;
  /** A narrower range for this lane: the lane is drawn across it and plays inside it. */
  range?: { min: number; max: number };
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
  /** MIDI tracks: MIDI effects (arpeggiator, chord, scale lock and so on) the notes pass through before the instrument. */
  midiFx?: MidiFx[];
  /** MIDI tracks: set to leave the session's shared pitch and tone lanes (on the master) out of this track. */
  ignoreShared?: boolean;
  /** Choke: each clip (or MIDI note) stops when the next starts, fading over this many seconds. */
  choke?: number;
  /** Recorded passes for comping (audio tracks). */
  takes?: Take[];
  showTakes?: boolean;
  /** Row height in the arrange view, in px, when someone dragged it to a size; unset follows the Track height setting. */
  height?: number;
  /** Surround and ambisonic exports: part of the bed, or an object placed by its 3D position. Unset follows the pan mode. */
  spatial?: SpatialRole;
  /** Frozen audio standing in for the clips, instrument and inserts while they stay as they were. */
  freeze?: Freeze;
  /** The track's own tempo, when it differs from the session's: its tempo-synced effects follow it. */
  tempo?: number;
};

/** A track rendered to audio. `key` records what it was rendered from (see freeze.ts). */
export type Freeze = { sourceId: string; key: string; start: number };

/** Bounds for a track row someone sized by hand. */
export const TRACK_ROW_MIN = 30;
export const TRACK_ROW_MAX = 480;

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

/** Recording only lands inside [start, end); playback starts preRoll seconds earlier. */
export type PunchRange = { start: number; end: number; enabled: boolean; preRoll: number; postRoll: number };

export type ClickSound = "beep" | "wood" | "stick" | "cowbell" | "hat" | "low";
export const CLICK_SOUNDS: { id: ClickSound; label: string }[] = [
  { id: "beep", label: "Beep" },
  { id: "wood", label: "Woodblock" },
  { id: "stick", label: "Sticks" },
  { id: "cowbell", label: "Cowbell" },
  { id: "hat", label: "Hi-hat" },
  { id: "low", label: "Low thump" },
];
/** Metronome: sound, level, which beats are accented, subdivisions and count-in. */
export type ClickSettings = {
  sound: ClickSound;
  /** 0..1 */
  level: number;
  /** Per beat of the bar: 0 silent, 1 normal, 2 accent. Shorter than the bar repeats; empty accents beat 1. */
  pattern: number[];
  /** Clicks per beat: 1, 2, 3 or 4. */
  subdivision: number;
  /** Bars of count-in before recording. */
  countIn: number;
  /** Only click while recording. */
  recordOnly?: boolean;
};
export const DEFAULT_CLICK: ClickSettings = { sound: "beep", level: 0.7, pattern: [], subdivision: 1, countIn: 1 };

/** A note left on the timeline, with replies. */
export type Comment = {
  id: string;
  time: number;
  /** Set for a range comment. */
  end?: number;
  /** Set when the note is about one track. */
  track?: string;
  author: string;
  text: string;
  /** Milliseconds since 1970. */
  at: number;
  resolved?: boolean;
  replies?: { id: string; author: string; text: string; at: number }[];
};

/** How timeline time is shown as SMPTE timecode. */
export type Timecode = { fps: number; drop: boolean; /** Timecode of timeline zero, in seconds. */ start: number };

/** An ADR (dialogue replacement) cue: a line to re-record against picture. */
export type AdrCue = { id: string; start: number; end: number; character: string; line: string; note?: string; status: "todo" | "recorded" | "approved" };

/** A named copy of the session kept inside the project. */
export type Version = { id: string; name: string; at: number; note?: string; session: Session };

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
  /** Tempo and meter changes, each starting at a bar line. The session's tempo and meter apply before the first. */
  tempoMap?: TempoChange[];
  /** How the mixer's strips are grouped and stacked; unset shows one row in track order. */
  mixerLayout?: SurfaceLayout;
  /** The chord track: chords along the timeline that MIDI effects and generated parts can follow. */
  chords?: ChordEvent[];
  /** Groove templates made in this session (extracted from clips); the built-in ones are always there. */
  grooves?: Groove[];
  /** The clip launcher: clips per track and scene for playing live. */
  launcher?: Launcher;
  /** Title, artist and the other tags written into exported files. */
  meta?: SessionMeta;
  /** Effects, automation and sends placed on the timeline over a stretch of tracks. */
  blocks?: TimelineBlocks;
  /** LFOs, random steps, envelope followers and macro knobs that move controls on any track. */
  modulators?: Modulator[];
  /** Reference tracks (source ids) for A/B listening and tone matching; never part of the mix. */
  references?: string[];
  /** Saved mix scenes: faders, pans, mutes, insert settings and send levels. */
  snapshots?: MixSnapshot[];
  /** Neural amp models (.nam captures) that amp model inserts load. */
  ampModels?: AmpModel[];
  punch?: PunchRange;
  click?: ClickSettings;
  comments?: Comment[];
  timecode?: Timecode;
  adr?: AdrCue[];
  /** Named versions, newest last. Their sessions never hold versions of their own. */
  versions?: Version[];
  groups?: ClipGroup[];
  /** No tempo yet: the grid is in seconds until tempo guides are placed. */
  freeTime?: boolean;
  /** Bar-start times placed while in free time; they become the tempo map. */
  tempoGuides?: number[];
  /** Timeline regions that loop or choke what is under them, or mark restart points. */
  regions?: Region[];
  /** Other arrangements (scenes) of this project; they share its sources. */
  scenes?: Scene[];
  /** The name of the arrangement shown now, when the project has scenes. */
  scene?: string;
};

export type SessionMeta = Partial<Record<"title" | "artist" | "album" | "albumArtist" | "year" | "genre" | "track" | "composer" | "comment" | "copyright" | "isrc", string>>;

/**
 * A timeline region. "loop" repeats the first `span` seconds of what is under it to its end,
 * "choke" cuts each clip off where the next one on its track starts, "start" is a restart
 * point that Return to start goes back to.
 */
export type Region = { id: string; kind: "loop" | "choke" | "start"; start: number; end: number; span?: number; name?: string };

/** A stored arrangement. Its session holds no sources: those stay in the project's shared pool. */
export type Scene = { id: string; name: string; session: Session };

/**
 * A tempo (and meter) change at the start of a bar. `bar` counts from 0, so bar 4 is the fifth bar.
 * With `ramp` the tempo glides from the previous section's tempo to this one over the bars before it.
 */
export type TempoChange = { bar: number; tempo: number; meter: [number, number]; ramp?: boolean };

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

/** Every source the session still needs: clips, takes, the video, instrument samples, and the originals of stretched audio. */
export function usedSources(s: Session): Set<string> {
  const used = new Set<string>();
  for (const t of s.tracks) {
    for (const c of t.clips) if (!isMidi(c)) used.add(c.sourceId);
    for (const k of t.takes ?? []) for (const c of k.clips) used.add(c.sourceId);
    if (t.instrument?.sample) used.add(t.instrument.sample);
    if (t.freeze) used.add(t.freeze.sourceId);
  }
  // Impulse responses loaded by convolver and cabinet inserts.
  for (const t of [s.master, ...s.tracks]) for (const e of t.inserts) if (e.ir) used.add(e.ir);
  for (const b of s.blocks?.fx ?? []) {
    if (b.effect.ir) used.add(b.effect.ir);
    // Audio a block was baked into.
    for (const x of Object.values(b.bake?.tracks ?? {})) used.add(x.sourceId);
  }
  for (const r of s.references ?? []) used.add(r);
  if (s.video) used.add(s.video.sourceId);
  for (const slot of s.launcher?.slots ?? []) if (!isMidi(slot.clip)) used.add(slot.clip.sourceId);
  // Named versions keep the audio they play, so restoring one never finds it missing.
  for (const v of s.versions ?? []) for (const id of usedSources(v.session)) used.add(id);
  for (const v of s.scenes ?? []) for (const id of usedSources({ ...v.session, sources: s.sources })) used.add(id);
  return includeOriginals(s.sources, used);
}

export function includeOriginals(sources: Source[], used: Set<string>): Set<string> {
  // Follow each source back through its renders (stretch, warp, scripts, plugins, repairs) to the original.
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of sources) {
      if (!used.has(x.id)) continue;
      for (const from of [x.origin?.from, x.script?.from, x.plugins?.from, x.repair?.from]) if (from && !used.has(from)) used.add(from), (grew = true);
    }
  }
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
  const groups = groupControls(s);
  const muted = (t: Track) => t.mute || !!groups.get(t.id)?.mute;
  const soloed = s.tracks.filter((t) => t.solo || groups.get(t.id)?.solo);
  const open = new Set<string>();
  if (!soloed.length) {
    for (const t of s.tracks) if (!muted(t)) open.add(t.id);
    return open;
  }
  for (const t of soloed) for (const id of downstream(s, t.id)) open.add(id);
  for (const t of s.tracks) if (muted(t)) open.delete(t.id);
  return open;
}

export type GroupControl = { id: string; gain: number; mute: boolean; solo: boolean };

/**
 * The group fader, mute and solo each track is under, for tracks in a mixer
 * group that has a group fader. The fader scales each member after its own
 * fader, so post-fader sends follow it and the members keep their balance.
 */
export function groupControls(s: Pick<Session, "mixerLayout">): Map<string, GroupControl> {
  const out = new Map<string, GroupControl>();
  for (const row of s.mixerLayout?.rows ?? []) {
    for (const group of row.groups) {
      if (group.gain === undefined) continue;
      const control = { id: group.id, gain: group.gain, mute: !!group.mute, solo: !!group.solo };
      for (const item of group.items) if (item !== MASTER && !out.has(item)) out.set(item, control);
    }
  }
  return out;
}

/* ---- Tempo and grid ---- */

export type TempoSource = Pick<Session, "tempo" | "meter" | "tempoMap">;

/** Length of a beat at the session's starting tempo. */
export const beatSeconds = (s: Pick<Session, "tempo" | "meter">) =>
  (60 / s.tempo) * (4 / s.meter[1]);
export const barSeconds = (s: Pick<Session, "tempo" | "meter">) =>
  beatSeconds(s) * s.meter[0];

/**
 * A stretch of the timeline with one meter. Its tempo is steady, or glides
 * from `tempo` to `endTempo` over `beats` beats when the next change ramps.
 * `beat` is the beat length where the section starts and `barLen` the
 * average bar length.
 */
export type TempoSection = {
  bar: number;
  time: number;
  tempo: number;
  meter: [number, number];
  beat: number;
  barLen: number;
  endTempo?: number;
  /** Beats in a ramp section. */
  beats?: number;
};

function section(bar: number, time: number, tempo: number, meter: [number, number]): TempoSection {
  const beat = (60 / tempo) * (4 / meter[1]);
  return { bar, time, tempo, meter, beat, barLen: beat * meter[0] };
}

const isRamp = (sec: TempoSection) => sec.endTempo !== undefined && sec.beats !== undefined && Math.abs(sec.endTempo - sec.tempo) > 1e-9;

/**
 * Seconds from a section's start to `beats` beats into it. In a ramp the
 * tempo changes linearly with the beat: T(b) = T0 + (T1 - T0) b / B, so the
 * time is the integral of 60 / T, a logarithm.
 */
export function sectionSeconds(sec: TempoSection, beats: number) {
  if (!isRamp(sec)) return beats * sec.beat;
  const B = sec.beats!, T0 = sec.tempo, T1 = sec.endTempo!;
  const inRamp = Math.min(beats, B);
  const k = 60 * (4 / sec.meter[1]);
  const t = ((k * B) / (T1 - T0)) * Math.log((T0 + ((T1 - T0) * inRamp) / B) / T0);
  return beats > B ? t + (beats - B) * k / T1 : beats < 0 ? beats * sec.beat : t;
}

/** Beats from a section's start to `seconds` into it (the inverse of sectionSeconds). */
export function sectionBeats(sec: TempoSection, seconds: number) {
  if (!isRamp(sec) || seconds <= 0) return seconds / sec.beat;
  const B = sec.beats!, T0 = sec.tempo, T1 = sec.endTempo!;
  const k = 60 * (4 / sec.meter[1]);
  const total = sectionSeconds(sec, B);
  if (seconds >= total) return B + ((seconds - total) * T1) / k;
  return ((B * T0) / (T1 - T0)) * (Math.exp((seconds * (T1 - T0)) / (k * B)) - 1);
}

/** The tempo map as sections in time order, starting at bar 0. */
export function tempoSections(s: TempoSource): TempoSection[] {
  const out = [section(0, 0, s.tempo, s.meter)];
  const changes = [...(s.tempoMap ?? [])].sort((a, b) => a.bar - b.bar);
  for (const c of changes) {
    const last = out[out.length - 1];
    if (c.bar <= last.bar) {
      if (c.bar === last.bar && out.length > 1) out[out.length - 1] = section(last.bar, last.time, c.tempo, c.meter);
      continue;
    }
    if (c.ramp) {
      last.endTempo = c.tempo;
      last.beats = (c.bar - last.bar) * last.meter[0];
      last.barLen = sectionSeconds(last, last.beats) / (c.bar - last.bar);
    }
    out.push(section(c.bar, last.time + (c.bar - last.bar) * last.barLen, c.tempo, c.meter));
  }
  return out;
}

export function sectionAt(s: TempoSource, time: number): TempoSection {
  const list = tempoSections(s);
  let k = 0;
  while (k < list.length - 1 && list[k + 1].time <= time + 1e-9) k++;
  return list[k];
}

/** The tempo at a moment inside a section. */
function tempoIn(sec: TempoSection, time: number) {
  if (!isRamp(sec)) return sec.tempo;
  const b = clamp(sectionBeats(sec, time - sec.time), 0, sec.beats!);
  return sec.tempo + ((sec.endTempo! - sec.tempo) * b) / sec.beats!;
}

export const tempoAt = (s: TempoSource, time: number) => tempoIn(sectionAt(s, time), time);
/** Beat length at a moment, following ramps. */
export function beatSecondsAt(s: TempoSource, time: number) {
  const sec = sectionAt(s, time);
  return (60 / tempoIn(sec, time)) * (4 / sec.meter[1]);
}

/** Start time of a bar (counting from 0). */
export function barTime(s: TempoSource, bar: number) {
  const list = tempoSections(s);
  let k = 0;
  while (k < list.length - 1 && list[k + 1].bar <= bar) k++;
  return list[k].time + sectionSeconds(list[k], (bar - list[k].bar) * list[k].meter[0]);
}

/** The bar a time falls in (counting from 0) and how far into it, in beats. */
export function barAt(s: TempoSource, time: number) {
  const sec = sectionAt(s, time);
  const beats = sectionBeats(sec, time - sec.time);
  const inSection = Math.floor(beats / sec.meter[0] + 1e-9);
  return { bar: sec.bar + inSection, beat: beats - inSection * sec.meter[0], section: sec };
}

/** Quarter notes from the start of the timeline to `time`, following tempo changes and ramps. */
export function quartersAt(s: TempoSource, time: number) {
  const list = tempoSections(s);
  let q = 0;
  for (let k = 0; k < list.length; k++) {
    const sec = list[k];
    const next = list[k + 1];
    const qPerBeat = 4 / sec.meter[1];
    if (!next || time < next.time) return q + sectionBeats(sec, time - sec.time) * qPerBeat;
    q += (next.bar - sec.bar) * sec.meter[0] * qPerBeat;
  }
  return q;
}

/** The time `quarters` quarter notes from the start of the timeline (the inverse of quartersAt). */
export function timeAtQuarters(s: TempoSource, quarters: number) {
  const list = tempoSections(s);
  let q = 0;
  for (let k = 0; k < list.length; k++) {
    const sec = list[k];
    const next = list[k + 1];
    const qPerBeat = 4 / sec.meter[1];
    const span = next ? (next.bar - sec.bar) * sec.meter[0] * qPerBeat : Infinity;
    if (quarters < q + span || !next) return sec.time + sectionSeconds(sec, (quarters - q) / qPerBeat);
    q += span;
  }
  return 0;
}

/** Bar lines and beats from `from` to `to`, for rulers, grids and the metronome. */
export function beatGrid(s: TempoSource, from: number, to: number) {
  const out: { time: number; bar: number; beat: number }[] = [];
  const list = tempoSections(s);
  for (let k = 0; k < list.length; k++) {
    const sec = list[k];
    const end = Math.min(to, list[k + 1]?.time ?? Infinity);
    if (end < from) continue;
    const first = Math.max(0, Math.ceil(sectionBeats(sec, from - sec.time) - 1e-6));
    for (let i = first; ; i++) {
      const time = sec.time + sectionSeconds(sec, i);
      if (time >= end - 1e-9) break;
      out.push({ time, bar: sec.bar + Math.floor(i / sec.meter[0]), beat: i % sec.meter[0] });
      if (out.length > 200000) return out;
    }
    if (end >= to) break;
  }
  return out;
}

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
const gridOf = (sec: { beat: number; barLen: number }, grid: GridSize) =>
  ({ bar: sec.barLen, beat: sec.beat, half: sec.beat / 2, quarter: sec.beat / 4, eighth: sec.beat / 8, second: 1, tenth: 0.1 })[grid];
/** Grid steps in beats, for the grid sizes that follow the tempo. */
const GRID_BEATS: Partial<Record<GridSize, number>> = { beat: 1, half: 0.5, quarter: 0.25, eighth: 0.125 };
/** Grid step at the start of the session (or at `time` when given). */
export function gridSeconds(s: TempoSource, grid: GridSize, time = 0) {
  const sec = sectionAt(s, time);
  if (!isRamp(sec)) return gridOf(sec, grid);
  const beat = beatSecondsAt(s, time);
  return gridOf({ beat, barLen: beat * sec.meter[0] }, grid);
}
export const snap = (time: number, step: number) =>
  step > 0 ? Math.round(time / step) * step : time;

/** Snaps a time to the grid, following tempo and meter changes and ramps. */
export function snapToGrid(s: TempoSource, time: number, grid: GridSize) {
  if (grid === "second" || grid === "tenth") return snap(time, gridOf({ beat: 1, barLen: 1 }, grid));
  const list = tempoSections(s);
  let k = 0;
  while (k < list.length - 1 && list[k + 1].time <= time + 1e-9) k++;
  const sec = list[k];
  const stepBeats = grid === "bar" ? sec.meter[0] : GRID_BEATS[grid]!;
  let t = sec.time + sectionSeconds(sec, Math.round(sectionBeats(sec, time - sec.time) / stepBeats) * stepBeats);
  const next = list[k + 1];
  if (next && t > next.time) t = next.time;
  if (next && next.time - time < Math.abs(t - time)) t = next.time;
  return Math.max(0, t);
}

export function formatBars(s: TempoSource, time: number) {
  const { bar, beat } = barAt(s, time);
  const b = Math.floor(beat + 1e-9) + 1;
  const ticks = Math.floor((beat - (b - 1)) * 960 + 1e-6);
  return `${bar + 1}|${b}|${String(ticks).padStart(3, "0")}`;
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
  /** A mixer group's fader: it has a level and a mute, and nothing else. */
  group?: true;
};

/** A mixer group's fader is addressed as a strip with this id, for controls, automation and MIDI learn. */
export const groupStripId = (groupId: string) => "group:" + groupId;
export const isGroupStrip = (stripId: string) => stripId.startsWith("group:");

/** The mixer group a group strip id stands for, when that group has a fader. */
export function mixerGroup(s: Pick<Session, "mixerLayout">, stripId: string): LayoutGroup | undefined {
  if (!isGroupStrip(stripId)) return undefined;
  const id = stripId.slice(6);
  for (const row of s.mixerLayout?.rows ?? []) {
    const group = row.groups.find((g) => g.id === id);
    if (group) return group.gain === undefined ? undefined : group;
  }
  return undefined;
}

/** Every mixer group that has a fader. */
export const faderGroups = (s: Pick<Session, "mixerLayout">) =>
  (s.mixerLayout?.rows ?? []).flatMap((row) => row.groups.filter((g) => g.gain !== undefined));

/** A group's name, or its members' names. */
export function groupName(s: Pick<Session, "tracks">, group: LayoutGroup) {
  if (group.name) return group.name;
  return group.items.map((id) => (id === MASTER ? "Master" : s.tracks.find((t) => t.id === id)?.name ?? id)).join(", ");
}

function mapGroup(s: Session, stripId: string, patch: Partial<LayoutGroup>): Session {
  const id = stripId.slice(6);
  return s.mixerLayout ? { ...s, mixerLayout: updateGroup(s.mixerLayout, id, patch) } : s;
}

/** Sets a group fader's level or the group's mute. */
export function setGroupControl(s: Session, stripId: string, param: string, value: number): Session {
  if (!mixerGroup(s, stripId)) return s;
  if (param === "volume") return mapGroup(s, stripId, { gain: value });
  if (param === "mute") return mapGroup(s, stripId, { mute: value >= 0.5 });
  return s;
}

export function stripOf(s: Session, id: string): StripView | undefined {
  if (id === MASTER)
    return { ...s.master, id: MASTER, name: "Master", pan: 0, mute: false, sends: [], master: true };
  const group = mixerGroup(s, id);
  if (group) {
    return {
      id, name: groupName(s, group), volume: group.gain ?? 1, pan: 0, mute: !!group.mute, sends: [], inserts: [],
      automation: group.automation ?? [], automationMode: group.automationMode ?? "read", master: false, group: true,
    };
  }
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
  const group = mixerGroup(s, id);
  if (group) {
    const r = fn({ automation: group.automation ?? [], automationMode: group.automationMode ?? "read" });
    return mapGroup(s, id, { automation: r.automation, automationMode: r.automationMode });
  }
  return mapTrack(s, id, (t) => ({ ...t, ...fn(t) }));
}
