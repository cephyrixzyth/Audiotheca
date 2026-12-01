import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { browseSearch, mediaStreamUrl } from "../api/client";
import type { BrowseEntry } from "../api/client";
import { Button } from "../ui";
import { LoadingStatus } from "../ui/LoadingStatus";
import type { Command } from "../studio/commands";
import { listeningPosition, poseListener, synthesize } from "../studio/audio";
import { lane, laneActive, paramInfo, setPoints, writePass } from "../studio/automation";
import type { AutomationPoint } from "../studio/model";
import {
  clipsAt,
  copyClips,
  crossfade,
  deleteClips,
  duplicateClips,
  moveClips,
  pasteClips,
  pruneSources,
  splitClips,
} from "../studio/edit";
import type { Clipboard } from "../studio/edit";
import { Transport, renderSession } from "../studio/engine";
import type { AudioBank } from "../studio/engine";
import { encodeWav } from "../studio/encode";
import { History } from "../studio/history";
import {
  GRID_SIZES,
  MASTER,
  beatSeconds,
  clamp,
  demoSession,
  editTrack,
  findClip,
  formatBars,
  formatClock,
  gridSeconds,
  mapTrack,
  newClip,
  newTrack,
  sessionFilename,
  sessionLength,
  sessionName,
} from "../studio/model";
import type { GridSize, Session, Source, Track } from "../studio/model";
import { PROJECT_EXTENSION, packProject, unpackProject } from "../studio/projectFile";
import { InputRecorder, listInputs, recordingSupport } from "../studio/recorder";
import type { StudioRoom } from "../studio/room";
import { applyRoomPatch, roomBuffer, roomProject } from "../studio/roomAdapter";
import { StudioStore } from "../studio/store";
import { useTheme } from "../contexts/ThemeContext";
import { randomId } from "../utils/randomId";
import { DEFAULT_BOUNCE, ExportPanel, bounce, bounceStems, zipFiles } from "./studio/ExportPanel";
import type { BounceResult, BounceSettings } from "./studio/ExportPanel";
import { Inspector } from "./studio/Inspector";
import { Mixer } from "./studio/Mixer";
import type { ControlPhase } from "./studio/Mixer";
import { Timeline } from "./studio/Timeline";
import { STUDIO_COMMAND_EVENT } from "../studio/events";
import "./SpatialStudio.css";
import "./studio/daw.css";

const audioName = /\.(wav|wave|mp3|flac|ogg|aif|aiff|m4a|opus)$/i;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const supportedFiles = "audio/*,.aif,.aiff,.flac,.ogg,.wav,.mp3,.m4a,.opus";
const PREFS = "audiotheca.studio.prefs";

type View = "arrange" | "mix" | "room";
type EditMode = "slip" | "grid" | "shuffle";
type Prefs = { view: View; editMode: EditMode; grid: GridSize; rulerMode: "bars" | "clock"; bounce: BounceSettings };
type Selection = { track: string; clips: string[] };
type Pass = { stripId: string; param: string; from: number; points: AutomationPoint[]; before: Session; latched: boolean };

function readPrefs(): Prefs {
  const base: Prefs = { view: "arrange", editMode: "grid", grid: "beat", rulerMode: "bars", bounce: DEFAULT_BOUNCE };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS) || "{}");
    return { ...base, ...raw, bounce: { ...DEFAULT_BOUNCE, ...(raw.bounce || {}) } };
  } catch {
    return base;
  }
}

function downloadUrl(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  downloadUrl(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Reads a control's current value from the session. */
function controlValue(s: Session, stripId: string, param: string): number {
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
function setControl(s: Session, stripId: string, param: string, value: number): Session {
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

function withLane(s: Session, stripId: string, param: string, points: AutomationPoint[]): Session {
  const strip = stripId === MASTER ? { ...s.master, sends: [] } : s.tracks.find((t) => t.id === stripId);
  const info = strip && paramInfo(strip, param, s, stripId === MASTER);
  if (!info) return s;
  if (stripId === MASTER)
    return { ...s, master: { ...s.master, automation: setPoints(s.master.automation, param, points, randomId(), info.min, info.max) } };
  return mapTrack(s, stripId, (t) => ({ ...t, automation: setPoints(t.automation, param, points, randomId(), info.min, info.max) }));
}

export function SpatialStudio({ libraryPath }: { libraryPath?: string }) {
  const { activeTheme } = useTheme();
  const { search, state, pathname } = useLocation();
  const navigate = useNavigate();
  const handledImport = useRef("");
  const suppliedPath = libraryPath || new URLSearchParams(search).get("path") || "";
  const initialPrefs = useRef(readPrefs()).current;
  const [session, setSession] = useState<Session>(demoSession);
  const [selection, setSelection] = useState<Selection>({ track: "bass", clips: ["bass-clip"] });
  const [ready, setReady] = useState(false),
    [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [cursor, setCursor] = useState(0),
    [roomError, setRoomError] = useState("");
  const [roomReady, setRoomReady] = useState(false);
  const [rendered, setRendered] = useState<{ session: Session; url: string } | null>(null);
  const [lastBounce, setLastBounce] = useState<{ results: BounceResult[]; url: string; name: string } | null>(null);
  useEffect(
    () => () => {
      if (rendered) URL.revokeObjectURL(rendered.url);
    },
    [rendered],
  );
  useEffect(
    () => () => {
      if (lastBounce) URL.revokeObjectURL(lastBounce.url);
    },
    [lastBounce],
  );
  const [canEnter, setCanEnter] = useState(false),
    [inVR, setInVR] = useState(false);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [saveNote, setSaveNote] = useState("Opening session…");
  const [query, setQuery] = useState(""),
    [files, setFiles] = useState<BrowseEntry[]>([]),
    [fileIndex, setFileIndex] = useState(0);
  const [libraryNote, setLibraryNote] = useState("");
  const [view, setView] = useState<View>(initialPrefs.view);
  const [editMode, setEditMode] = useState<EditMode>(initialPrefs.editMode);
  const [grid, setGrid] = useState<GridSize>(initialPrefs.grid);
  const [rulerMode, setRulerMode] = useState<"bars" | "clock">(initialPrefs.rulerMode);
  const [bounceSettings, setBounceSettings] = useState<BounceSettings>(initialPrefs.bounce);
  const [pps, setPps] = useState(60);
  const [metronome, setMetronome] = useState(false);
  const [countIn, setCountIn] = useState(true);
  const [monitoring, setMonitoring] = useState(false);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [inputId, setInputId] = useState("");
  const [, updateHistory] = useState(0);
  const host = useRef<HTMLDivElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    projectInput = useRef<HTMLInputElement>(null),
    inputMeter = useRef<HTMLElement>(null);
  const transport = useRef<Transport | null>(null),
    store = useRef<StudioStore | null>(null),
    room = useRef<StudioRoom | null>(null),
    recorder = useRef<InputRecorder | null>(null);
  const revision = useRef(0),
    sequence = useRef(0),
    locked = useRef(false);
  const assets = useRef(new Map<string, Blob>());
  const bank = useRef<AudioBank>(new Map());
  const current = useRef(session),
    sel = useRef(selection);
  const history = useRef(new History<Session>(200)).current;
  const clipboard = useRef<Clipboard | null>(null);
  const passes = useRef(new Map<string, Pass>());
  const take = useRef<{ trackId: string; startCursor: number; when: number; captureAt: number } | null>(null);
  const mounted = useRef(false);
  const run = new URLSearchParams(search).get("run");
  const handlers = useRef({
    command: (_action: Command) => {},
    roomDrag: (_id: string, _patch: object, _done: boolean) => {},
    key: (_e: KeyboardEvent) => {},
    palette: (_action: string) => {},
  });
  const track = session.tracks.find((t) => t.id === selection.track);
  const clip = track?.clips.find((c) => selection.clips.includes(c.id)) ?? undefined;
  const duration = sessionLength(session);
  const snapStep = editMode === "grid" ? gridSeconds(session, grid) : 0;

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ view, editMode, grid, rulerMode, bounce: bounceSettings }));
    } catch {
      /* storage unavailable */
    }
  }, [view, editMode, grid, rulerMode, bounceSettings]);

  /* ---------------- Document plumbing ---------------- */

  function select(trackId: string, clips: string[]) {
    sel.current = { track: trackId, clips };
    setSelection(sel.current);
  }
  function apply(next: Session) {
    current.current = next;
    setSession(next);
    const s = sel.current;
    const t = next.tracks.find((x) => x.id === s.track) ?? next.tracks[0];
    const clips = s.clips.filter((id) => findClip(next, id));
    if (!t || t.id !== s.track || clips.length !== s.clips.length) select(t?.id ?? "", t && t.id !== s.track ? (t.clips[0] ? [t.clips[0].id] : []) : clips);
    transport.current?.update(next);
  }
  function persist(next: Session) {
    const db = store.current;
    if (!db) {
      setSaveNote("Session is in memory only");
      return;
    }
    const step = ++revision.current;
    setSaveNote("Saving session…");
    void db
      .save(next, assets.current)
      .then(() => {
        if (mounted.current && step === revision.current) setSaveNote("Saved on this device");
      })
      .catch((e) => {
        if (mounted.current && step === revision.current) {
          setSaveNote("Changes need saving");
          setError(message(e));
        }
      });
  }
  function change(next: Session, label: string) {
    if (next === current.current) return;
    if (history.inGesture) history.commit(current.current);
    history.record(current.current, label);
    const pruned = pruneSources(next);
    apply(pruned);
    persist(pruned);
    updateHistory((n) => n + 1);
  }
  function preview(next: Session, label: string) {
    history.begin(current.current, label);
    apply(next);
  }
  function commit() {
    if (!history.inGesture) return;
    history.commit(current.current);
    persist(current.current);
    updateHistory((n) => n + 1);
  }
  function undo(forward = false) {
    if (history.inGesture) commit();
    const step = forward ? history.redo(current.current) : history.undo(current.current);
    if (!step) return;
    apply(step.doc);
    persist(step.doc);
    updateHistory((n) => n + 1);
  }
  const newId = () => randomId();

  /* ---------------- Transport ---------------- */

  async function playback() {
    const player = transport.current;
    if (!player) return;
    if (recording) {
      stopRecording();
      return;
    }
    if (player.playing) {
      stop();
      return;
    }
    try {
      await player.context.resume();
      if (transport.current !== player) return;
      player.metronome = metronome;
      player.play(current.current);
      startWritePasses();
      setPlaying(player.playing);
    } catch (e) {
      setError(message(e));
    }
  }
  function stop() {
    const player = transport.current;
    if (!player) return;
    const at = player.cursor;
    player.pause();
    finishPasses(at);
    setPlaying(false);
    setCursor(player.cursor);
  }
  function seek(where: number) {
    const player = transport.current;
    if (!player) return;
    if (player.playing && passes.current.size) finishPasses(player.cursor);
    player.seek(Math.max(0, where), current.current);
    setCursor(player.cursor);
  }

  /* ---------------- Automation writing ---------------- */

  function startWritePasses() {
    const player = transport.current!;
    for (const t of current.current.tracks) {
      if (t.automationMode !== "write") continue;
      for (const param of t.panMode === "stereo" ? ["volume", "pan"] : ["volume"]) {
        const key = t.id + "\n" + param;
        passes.current.set(key, {
          stripId: t.id,
          param,
          from: player.cursor,
          points: [{ time: player.cursor, value: controlValue(current.current, t.id, param) }],
          before: current.current,
          latched: true,
        });
        player.touch(t.id, param, true);
      }
    }
  }
  function finishPass(key: string, at: number) {
    const pass = passes.current.get(key);
    if (!pass) return;
    passes.current.delete(key);
    transport.current?.touch(pass.stripId, pass.param, false);
    const value = controlValue(current.current, pass.stripId, pass.param);
    const recorded = [...pass.points, { time: Math.max(at, pass.from), value }];
    const s = current.current;
    const strip = pass.stripId === MASTER ? s.master : s.tracks.find((t) => t.id === pass.stripId);
    if (!strip) return;
    const existing = lane(strip, pass.param)?.points ?? [];
    const step = pass.param === "mute";
    const points = writePass(existing, pass.from, Math.max(at, pass.from + 0.001), recorded, step);
    // Keep the static control where it was before the pass; the lane now holds the move.
    const next = withLane(setControl(s, pass.stripId, pass.param, controlValue(pass.before, pass.stripId, pass.param)), pass.stripId, pass.param, points);
    history.record(pass.before, "Write automation");
    apply(next);
    persist(next);
    updateHistory((n) => n + 1);
  }
  function finishPasses(at: number) {
    for (const key of [...passes.current.keys()]) finishPass(key, at);
  }

  /** Fader, knob and effect gestures from the mixer. */
  function control(stripId: string, param: string, value: number, phase: ControlPhase) {
    const s = current.current;
    const player = transport.current;
    const strip = stripId === MASTER ? s.master : s.tracks.find((t) => t.id === stripId);
    if (!strip || !player) return;
    const key = stripId + "\n" + param;
    const mode = strip.automationMode;
    const writing = player.playing && (mode === "touch" || mode === "latch" || mode === "write");
    if (writing) {
      let pass = passes.current.get(key);
      if (!pass && phase !== "end") {
        pass = { stripId, param, from: player.cursor, points: [], before: s, latched: mode !== "touch" };
        passes.current.set(key, pass);
        player.touch(stripId, param, true);
      }
      if (!pass) return;
      pass.points.push({ time: player.cursor, value });
      apply(setControl(s, stripId, param, value));
      if (phase === "end" && mode === "touch") finishPass(key, player.cursor);
      return;
    }
    const l = lane(strip, param);
    if (laneActive(mode, l) && l) {
      // With automation in Read, a control edit reshapes the lane at the playhead.
      const at = player.cursor;
      const near = l.points.findIndex((p) => Math.abs(p.time - at) < 0.01);
      const points = near >= 0 ? l.points.map((p, i) => (i === near ? { ...p, value } : p)) : [...l.points, { time: at, value }];
      if (phase === "end") {
        if (history.inGesture) {
          preview(withLane(s, stripId, param, points), "Edit automation");
          commit();
        } else change(withLane(s, stripId, param, points), "Edit automation");
      } else preview(withLane(s, stripId, param, points), "Edit automation");
      return;
    }
    if (phase === "end") {
      if (Math.abs(controlValue(s, stripId, param) - value) > 1e-9) preview(setControl(s, stripId, param, value), "Mix change");
      commit();
    } else preview(setControl(s, stripId, param, value), param === "volume" ? "Volume" : param === "pan" ? "Pan" : "Mix change");
  }

  /* ---------------- Editing commands ---------------- */

  function targetClips(): string[] {
    const s = current.current;
    if (sel.current.clips.length) return sel.current.clips;
    return clipsAt(s, [sel.current.track], transport.current?.cursor ?? 0);
  }
  function editCommand(name: string) {
    const s = current.current;
    const at = transport.current?.cursor ?? 0;
    const ids = targetClips();
    const shuffle = editMode === "shuffle";
    switch (name) {
      case "split": {
        const pick = sel.current.clips.length
          ? sel.current.clips
          : clipsAt(s, s.tracks.map((t) => t.id).filter((id) => id === sel.current.track), at);
        const { session: next, created } = splitClips(s, pick, at, newId);
        if (created.length) {
          change(next, "Split");
          select(sel.current.track, created);
        }
        break;
      }
      case "delete":
        if (ids.length) {
          change(deleteClips(s, ids, shuffle), shuffle ? "Shuffle delete" : "Delete clips");
          select(sel.current.track, []);
        }
        break;
      case "duplicate": {
        const { session: next, created } = duplicateClips(s, ids, newId);
        if (created.length) {
          change(next, "Duplicate");
          select(sel.current.track, created);
        }
        break;
      }
      case "copy":
      case "cut": {
        const board = copyClips(s, ids);
        if (!board) return;
        clipboard.current = board;
        if (name === "cut") {
          change(deleteClips(s, ids, shuffle), "Cut");
          select(sel.current.track, []);
        }
        break;
      }
      case "paste": {
        const board = clipboard.current;
        const target = s.tracks.find((t) => t.id === sel.current.track && t.kind === "audio") ?? s.tracks.find((t) => t.kind === "audio");
        if (!board || !target) return;
        const { session: next, created } = pasteClips(s, board, target.id, at, newId, shuffle);
        if (created.length) {
          change(next, "Paste");
          select(target.id, created);
        }
        break;
      }
      case "crossfade":
        change(crossfade(s, ids, Math.min(0.5, beatSeconds(s) / 2)), "Crossfade");
        break;
      case "nudgeLeft":
      case "nudgeRight": {
        if (!sel.current.clips.length) return;
        const step = (snapStep || gridSeconds(s, grid)) * (name === "nudgeLeft" ? -1 : 1);
        change(moveClips(s, sel.current.clips, step), "Nudge");
        break;
      }
      case "selectAll": {
        const t = s.tracks.find((x) => x.id === sel.current.track);
        if (t) select(t.id, t.clips.map((c) => c.id));
        break;
      }
      case "removeTrack": {
        const t = s.tracks.find((x) => x.id === sel.current.track);
        if (!t) return;
        const tracks = s.tracks
          .filter((x) => x.id !== t.id)
          .map((x) => ({
            ...x,
            output: x.output === t.id ? MASTER : x.output,
            sends: x.sends.filter((y) => y.target !== t.id),
            automation: x.automation.filter((l) => !x.sends.some((y) => y.target === t.id && l.param === "send:" + y.id)),
          }));
        change({ ...s, tracks }, "Remove track");
        break;
      }
      case "marker": {
        const n = s.markers.length + 1;
        change({ ...s, markers: [...s.markers, { id: newId(), time: at, name: "Marker " + n }].sort((a, b) => a.time - b.time) }, "Add marker");
        break;
      }
      case "loop":
        change({ ...s, loop: { ...s.loop, enabled: !s.loop.enabled } }, s.loop.enabled ? "Loop off" : "Loop on");
        break;
      case "loopSelection": {
        const picked = s.tracks.flatMap((t) => t.clips.filter((c) => sel.current.clips.includes(c.id)));
        if (!picked.length) return;
        const start = Math.min(...picked.map((c) => c.start));
        const end = Math.max(...picked.map((c) => c.start + c.length));
        change({ ...s, loop: { start, end, enabled: true } }, "Loop selection");
        break;
      }
    }
  }

  function addTrack(kind: Track["kind"] = "audio") {
    const s = current.current;
    const count = s.tracks.filter((t) => t.kind === kind).length + 1;
    const t = newTrack(newId(), (kind === "bus" ? "Bus " : "Audio ") + count, s.tracks.length, kind);
    change({ ...s, tracks: [...s.tracks, t] }, kind === "bus" ? "Add bus" : "Add track");
    select(t.id, []);
  }

  /* ---------------- Import ---------------- */

  async function task(label: string, fn: (player: Transport) => Promise<void>) {
    const player = transport.current;
    if (!player || locked.current) return;
    locked.current = true;
    setBusy(label);
    setError("");
    try {
      await fn(player);
    } catch (e) {
      if (mounted.current) setError(message(e));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy("");
    }
  }

  /** Adds decoded audio as a source and places a clip; a new track unless one is given. */
  function placeSource(source: Source, audio: AudioBuffer, blob: Blob | null, at: number, trackId?: string, trim?: readonly [number, number]) {
    const s = current.current;
    bank.current.set(source.id, audio);
    if (blob) assets.current.set(source.id, blob);
    const c = newClip(newId(), source, at);
    if (trim) {
      c.offset = Math.min(Math.max(0, source.duration - 0.025), source.duration * trim[0]);
      c.length = Math.max(0.025, Math.min(source.duration, source.duration * trim[1]) - c.offset);
    }
    let next: Session = { ...s, sources: [...s.sources, source] };
    let target = trackId;
    if (target && next.tracks.some((t) => t.id === target && t.kind === "audio")) {
      next = mapTrack(next, target, (t) => ({ ...t, clips: [...t.clips, c].sort((a, b) => a.start - b.start) }));
    } else {
      const t = newTrack(newId(), source.name, next.tracks.length);
      t.clips = [c];
      target = t.id;
      next = { ...next, tracks: [...next.tracks, t] };
    }
    change(next, "Add audio");
    select(target!, [c.id]);
  }

  async function importSources(items: { name: string; trim?: readonly [number, number]; read: () => Promise<Blob> }[], at?: number, trackId?: string) {
    await task("Importing audio…", async (player) => {
      let place = at ?? player.cursor;
      for (const item of items) {
        try {
          const blob = await item.read(),
            buffer = await player.context.decodeAudioData(await blob.arrayBuffer());
          if (transport.current !== player || !mounted.current) return;
          placeSource({ id: newId(), name: item.name, duration: buffer.duration }, buffer, blob, place, trackId, item.trim);
          if (trackId) place += buffer.duration;
        } catch (e) {
          throw new Error(item.name + " · " + message(e));
        }
      }
    });
  }
  function addLibrary(path: string, trim?: readonly [number, number]) {
    if (!path) return;
    void importSources([
      {
        name: path.split(/[\\/]/).pop() || path,
        trim,
        read: async () => {
          const response = await fetch(await mediaStreamUrl(path), { credentials: "include" });
          if (!response.ok) throw new Error("Library returned HTTP " + response.status);
          return response.blob();
        },
      },
    ]);
  }
  useEffect(() => {
    const request = state?.studioImport;
    if (!ready || locked.current || !suppliedPath || typeof request !== "string" || request === handledImport.current) return;
    handledImport.current = request;
    const values = state?.sourceTrim;
    const trim: [number, number] | undefined =
      Array.isArray(values) &&
      values.length === 2 &&
      values.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1) &&
      values[0] < values[1]
        ? [values[0], values[1]]
        : undefined;
    navigate({ pathname, search }, { replace: true, state: null });
    addLibrary(suppliedPath, trim);
  }, [ready, suppliedPath, state, pathname, search, navigate]);
  async function searchLibrary(term: string) {
    if (term.trim().length < 2) {
      setLibraryNote("Enter at least two characters.");
      return;
    }
    const request = ++sequence.current;
    setLibraryNote("Searching library…");
    try {
      const data = await browseSearch(term.trim(), "", 100);
      if (request !== sequence.current || !mounted.current) return;
      const matches = data.entries.filter((e) => !e.is_dir && audioName.test(e.name));
      setFiles(matches);
      setFileIndex(0);
      setLibraryNote(matches.length ? matches.length + " matching audio files" : "No matching audio files.");
    } catch (e) {
      if (mounted.current && request === sequence.current) {
        setFiles([]);
        setLibraryNote(message(e));
      }
    }
  }

  /* ---------------- Recording ---------------- */

  async function ensureRecorder() {
    const player = transport.current!;
    if (!recorder.current) recorder.current = new InputRecorder(player.context, player.monitor);
    if (!recorder.current.ready) {
      await recorder.current.open(inputId || undefined);
      setInputs(await listInputs());
    }
    recorder.current.monitor(monitoring);
    return recorder.current;
  }
  async function startRecording() {
    const why = recordingSupport();
    if (why) {
      setError(why);
      return;
    }
    const player = transport.current;
    if (!player || recording) return;
    if (player.playing) stop();
    setError("");
    try {
      await player.context.resume();
      const rec = await ensureRecorder();
      let s = current.current;
      let armed = s.tracks.find((t) => t.armed && t.kind === "audio");
      if (!armed) {
        const chosen = s.tracks.find((t) => t.id === sel.current.track && t.kind === "audio");
        if (chosen) {
          s = editTrack(s, chosen.id, { armed: true });
          armed = s.tracks.find((t) => t.id === chosen.id)!;
        } else {
          const t = newTrack(newId(), "Audio " + (s.tracks.filter((x) => x.kind === "audio").length + 1), s.tracks.length);
          t.armed = true;
          s = { ...s, tracks: [...s.tracks, t] };
          armed = t;
        }
        change(s, "Record arm");
      }
      player.metronome = metronome;
      const startCursor = player.cursor;
      rec.start();
      const captureAt = player.context.currentTime;
      const when = player.play(current.current, countIn);
      take.current = { trackId: armed.id, startCursor, when, captureAt };
      setRecording(true);
      setPlaying(true);
    } catch (e) {
      setError("Could not start recording. " + message(e));
    }
  }
  function stopRecording() {
    const player = transport.current,
      rec = recorder.current,
      info = take.current;
    if (!player || !rec || !info) return;
    const buffer = rec.stop();
    const stopAt = player.cursor;
    player.pause();
    setPlaying(false);
    setRecording(false);
    take.current = null;
    setCursor(player.cursor);
    if (!buffer) return;
    // The take began capturing at captureAt; the timeline started at `when`.
    const lead = info.when - info.captureAt + rec.latency();
    const usable = buffer.duration - Math.max(0, lead);
    if (usable <= 0.05) return;
    const n = current.current.sources.filter((x) => x.name.startsWith("Take ")).length + 1;
    const source: Source = { id: newId(), name: "Take " + n, duration: buffer.duration };
    const blob = encodeWav(
      Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)),
      buffer.sampleRate,
      24,
    );
    bank.current.set(source.id, buffer);
    assets.current.set(source.id, blob);
    const s = current.current;
    const c = { ...newClip(newId(), source, info.startCursor), offset: Math.max(0, lead), length: Math.min(usable, Math.max(0.05, stopAt - info.startCursor)) };
    const next = mapTrack({ ...s, sources: [...s.sources, source] }, info.trackId, (t) => ({ ...t, clips: [...t.clips, c].sort((a, b) => a.start - b.start) }));
    change(next, "Record");
    select(info.trackId, [c.id]);
  }

  /* ---------------- Export ---------------- */

  function exportMix() {
    const name = sessionFilename(current.current) + ".wav";
    const snapshot = current.current;
    if (rendered?.session === snapshot) {
      downloadUrl(rendered.url, name);
      return;
    }
    void task("Rendering stereo WAV…", async () => {
      const audio = await renderSession(snapshot, bank.current);
      if (!mounted.current) return;
      const blob = encodeWav([audio.getChannelData(0), audio.getChannelData(1)], audio.sampleRate, 16);
      const url = URL.createObjectURL(blob);
      setRendered({ session: snapshot, url });
      downloadUrl(url, name);
    });
  }
  function runBounce() {
    const snapshot = current.current,
      o = bounceSettings;
    void task(o.stems ? "Bouncing stems…" : "Bouncing mix…", async () => {
      const results = o.stems ? await bounceStems(snapshot, bank.current, o) : [await bounce(snapshot, bank.current, o)];
      if (!mounted.current) return;
      const blob = o.stems ? await zipFiles(results.map((r) => ({ name: r.name, blob: r.blob }))) : results[0].blob;
      const name = o.stems ? sessionFilename(snapshot) + " stems.zip" : results[0].name;
      const url = URL.createObjectURL(blob);
      setLastBounce({ results, url, name });
      downloadUrl(url, name);
    });
  }
  function saveFile() {
    try {
      download(packProject(current.current, assets.current), sessionFilename(current.current) + PROJECT_EXTENSION);
    } catch (e) {
      setError(message(e));
    }
  }
  function openFile(file: File) {
    void task("Opening project…", async (player) => {
      const { session: opened, assets: blobs } = await unpackProject(file);
      const decoded = new Map<string, AudioBuffer>();
      for (const source of opened.sources) {
        const raw = blobs.get(source.id);
        const audio = source.voice ? synthesize(player.context, source.voice) : await player.context.decodeAudioData(await raw!.arrayBuffer());
        if (Math.abs(audio.duration - source.duration) > 0.15) throw new Error("Audio duration differs for " + source.name);
        decoded.set(source.id, audio);
      }
      if (!mounted.current || transport.current !== player) return;
      for (const [id, blob] of blobs) assets.current.set(id, blob);
      for (const [id, audio] of decoded) bank.current.set(id, audio);
      stop();
      player.seek(0, opened);
      setCursor(0);
      change(opened, "Open project");
      const first = opened.tracks[0];
      select(first?.id ?? "", first?.clips[0] ? [first.clips[0].id] : []);
    });
  }

  /* ---------------- Commands (keyboard, room, palette) ---------------- */

  function command(action: Command) {
    if (!ready) return;
    const s = current.current,
      t = s.tracks.find((x) => x.id === sel.current.track);
    const c = t?.clips.find((x) => sel.current.clips.includes(x.id)) ?? t?.clips[0];
    switch (action) {
      case "play":
        void playback();
        break;
      case "rewind":
        seek(0);
        break;
      case "undo":
        undo();
        break;
      case "redo":
        undo(true);
        break;
      case "export":
        exportMix();
        break;
      case "saveProject":
        saveFile();
        break;
      case "exit":
        void room.current?.leave();
        break;
      case "findAudio":
        setQuery(".wav");
        void searchLibrary(".wav");
        break;
      case "prevFile":
      case "nextFile":
        if (files.length) setFileIndex((i) => (i + (action === "nextFile" ? 1 : -1) + files.length) % files.length);
        break;
      case "addFile":
        if (files[fileIndex]) addLibrary(files[fileIndex].path);
        break;
      case "previous":
      case "next": {
        const list = s.tracks;
        if (!list.length) break;
        const i = (list.findIndex((x) => x.id === t?.id) + list.length + (action === "next" ? 1 : -1)) % list.length;
        select(list[i].id, list[i].clips[0] ? [list[i].clips[0].id] : []);
        break;
      }
      case "mute":
      case "solo":
        if (t) change(editTrack(s, t.id, { [action]: !t[action] }), action === "mute" ? "Mute" : "Solo");
        break;
      case "gainDown":
      case "gainUp":
        if (t) change(editTrack(s, t.id, { volume: t.volume + (action === "gainUp" ? 0.05 : -0.05) }), "Volume");
        break;
      case "inBack":
      case "inForward":
      case "outBack":
      case "outForward":
      case "earlier":
      case "later": {
        if (!c) break;
        const d = action.endsWith("Back") || action === "earlier" ? -0.125 : 0.125;
        if (action === "earlier" || action === "later") change(moveClips(s, [c.id], d), "Move clip");
        else if (action.startsWith("in")) change(applyRoomPatch(s, t!.id, { start: c.offset + d }, [c.id]), "Trim clip start");
        else change(applyRoomPatch(s, t!.id, { end: c.offset + c.length + d }, [c.id]), "Trim clip end");
        break;
      }
    }
  }
  function roomDrag(id: string, patch: object, done: boolean) {
    const next = applyRoomPatch(current.current, id, patch, sel.current.clips);
    if (next !== current.current) preview(next, "Room edit");
    if (done) commit();
  }
  function onKey(e: KeyboardEvent) {
    if (!ready || e.defaultPrevented) return;
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))) {
      if (!(el instanceof HTMLInputElement && el.type === "range" && e.key === " ")) return;
    }
    if (el?.closest("[role=dialog]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (k === " ") void playback();
    else if (mod && k === "z") undo(e.shiftKey);
    else if (mod && k === "y") undo(true);
    else if (mod && k === "c") editCommand("copy");
    else if (mod && k === "x") editCommand("cut");
    else if (mod && k === "v") editCommand("paste");
    else if (mod && k === "d") editCommand("duplicate");
    else if (mod && k === "a") editCommand("selectAll");
    else if (mod && k === "s") saveFile();
    else if (mod) handled = false;
    else if (k === "delete" || k === "backspace") editCommand("delete");
    else if (k === "s") editCommand("split");
    else if (k === "f") editCommand("crossfade");
    else if (k === "m") editCommand("marker");
    else if (k === "l") editCommand("loop");
    else if (k === "r") void (recording ? stopRecording() : startRecording());
    else if (k === "k") setMetronome((m) => !m);
    else if (k === "enter" || k === "home") seek(0);
    else if (k === "end") seek(sessionLength(current.current));
    else if (k === "arrowleft") editCommand("nudgeLeft");
    else if (k === "arrowright") editCommand("nudgeRight");
    else if (k === "arrowup" || k === "arrowdown") command(k === "arrowup" ? "previous" : "next");
    else if (k === "=" || k === "+") zoomBy(1.5);
    else if (k === "-") zoomBy(1 / 1.5);
    else if (k === "1") setView("arrange");
    else if (k === "2") setView("mix");
    else if (k === "3") setView("room");
    else handled = false;
    if (handled) e.preventDefault();
  }
  function palette(action: string) {
    if (!ready) return;
    if (action.startsWith("view:")) setView(action.slice(5) as View);
    else if (action === "record") void (recording ? stopRecording() : startRecording());
    else if (action === "addTrack") addTrack("audio");
    else if (action === "addBus") addTrack("bus");
    else if (action === "undo") undo();
    else if (action === "redo") undo(true);
    else if (action === "bounce") {
      const panel = document.querySelector<HTMLDetailsElement>(".daw-export");
      if (panel) {
        panel.open = true;
        panel.scrollIntoView({ block: "nearest" });
      }
    } else {
      if (view !== "arrange") setView("arrange");
      editCommand(action);
    }
  }
  handlers.current = { command, roomDrag, key: onKey, palette };
  function zoomBy(factor: number) {
    setPps((p) => clamp(p * factor, 4, 2000));
  }
  function zoomFit() {
    const width = document.querySelector(".daw-timeline")?.clientWidth ?? 900;
    setPps(clamp((width - 220) / Math.max(4, sessionLength(current.current) + 2), 4, 2000));
  }

  /* ---------------- Lifecycle ---------------- */

  useEffect(() => {
    const run = (e: Event) => handlers.current.palette(String((e as CustomEvent).detail));
    window.addEventListener(STUDIO_COMMAND_EVENT, run);
    return () => window.removeEventListener(STUDIO_COMMAND_EVENT, run);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => handlers.current.key(e);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (transport.current) transport.current.metronome = metronome;
  }, [metronome]);
  useEffect(() => {
    recorder.current?.monitor(monitoring);
  }, [monitoring]);

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    let db: StudioStore | undefined;
    let ctx: AudioContext | undefined;
    const open = async () => {
      try {
        ctx = new AudioContext({ latencyHint: "interactive" });
        let initial = demoSession(),
          note = "Demo session · edits save on this device";
        let saved = new Map<string, Blob>();
        try {
          db = await StudioStore.open();
        } catch {
          note = "Browser storage unavailable · session is in memory only";
        }
        if (cancelled) {
          db?.close();
          return;
        }
        if (db) {
          const read = await db.read();
          saved = read.assets;
          if (read.session) {
            initial = read.session;
            note = "Saved on this device";
          }
        }
        if (cancelled) return;
        const decoded: AudioBank = new Map();
        for (const source of initial.sources) {
          const asset = saved.get(source.id);
          if (source.voice) decoded.set(source.id, synthesize(ctx, source.voice));
          else if (asset) decoded.set(source.id, await ctx.decodeAudioData(await asset.arrayBuffer()));
        }
        if (cancelled) return;
        assets.current = saved;
        bank.current = decoded;
        transport.current = new Transport(ctx, decoded, initial);
        poseListener(ctx, listeningPosition);
        store.current = db ?? null;
        current.current = initial;
        setSession(initial);
        const first = initial.tracks[0];
        select(first?.id ?? "", first?.clips[0] ? [first.clips[0].id] : []);
        setSaveNote(note);
        setReady(true);
      } catch (e) {
        if (!cancelled) {
          setError(message(e));
          setSaveNote("Session could not open");
        }
      }
    };
    void open();
    return () => {
      cancelled = true;
      mounted.current = false;
      recorder.current?.close();
      recorder.current = null;
      transport.current?.dispose();
      transport.current = null;
      store.current = null;
      // IndexedDB opening is asynchronous and may resolve after React unmounts.
      void cleanup();
      async function cleanup() {
        db?.close();
        if (ctx && ctx.state !== "closed") await ctx.close().catch(() => undefined);
      }
    };
  }, []);

  // The 3D room only exists while its view is open.
  useEffect(() => {
    const element = host.current;
    if (!element || !ready || view !== "room") return;
    let cancelled = false;
    void import("../studio/room")
      .then(({ StudioRoom: Room }) => {
        if (cancelled) return;
        const instance = new Room(element, {
          select: (id) => {
            const t = current.current.tracks.find((x) => x.id === id);
            select(id, t?.clips[0] ? [t.clips[0].id] : []);
          },
          drag: (id, patch, done) => handlers.current.roomDrag(id, patch, done),
          buffer: (id) => roomBuffer(current.current, id, sel.current.clips, bank.current),
          level: (id) => Math.max(...(transport.current?.level(id) ?? [0, 0])),
          command: (cmd) => handlers.current.command(cmd),
          immersive: setInVR,
          listener: (pose) => {
            if (transport.current) poseListener(transport.current.context, pose ?? listeningPosition);
          },
        });
        room.current = instance;
        setRoomReady(true);
        instance.sync(roomProject(current.current, sel.current.clips), sel.current.track, !!transport.current?.playing);
        if (navigator.xr && window.isSecureContext) {
          void navigator.xr
            .isSessionSupported("immersive-vr")
            .then((yes) => {
              if (!cancelled) setCanEnter(yes);
            })
            .catch(() => undefined);
        }
      })
      .catch((e) => {
        if (!cancelled) setRoomError("3D view unavailable. The timeline and mixer still work. " + message(e));
      });
    return () => {
      cancelled = true;
      room.current?.dispose();
      room.current = null;
      setRoomReady(false);
    };
  }, [ready, view]);
  useEffect(() => {
    room.current?.sync(roomProject(session, selection.clips), selection.track, playing, busy || error, files[fileIndex]?.name || libraryNote);
  }, [session, selection, playing, busy, error, files, fileIndex, libraryNote, roomReady]);
  useEffect(() => {
    room.current?.setTheme(activeTheme.id, activeTheme.tokens);
  }, [activeTheme, roomReady]);

  // Playback clock: cursor display, loop scheduling, write passes, input meter.
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const player = transport.current;
      if (!player) return;
      const ended = player.tick();
      const at = player.cursor;
      for (const pass of passes.current.values()) {
        if (!pass.latched) continue;
        const value = controlValue(current.current, pass.stripId, pass.param);
        const last = pass.points[pass.points.length - 1];
        if (!last || Math.abs(last.value - value) > 1e-6 || at - last.time > 0.5) pass.points.push({ time: at, value });
      }
      if (recorder.current && inputMeter.current) inputMeter.current.style.setProperty("--level", Math.min(100, recorder.current.peak() * 100) + "%");
      setCursor(at);
      if (ended) {
        finishPasses(at);
        if (recording) stopRecording();
        setPlaying(false);
      }
    }, 40);
    return () => clearInterval(timer);
  }, [playing, recording]);

  const level = (id: string) => transport.current?.level(id) ?? ([0, 0] as [number, number]);
  const recordingBlocked = recordingSupport();
  const loopOn = session.loop.enabled;

  /* ---------------- Render ---------------- */

  return (
    <section className="spatial-studio daw" aria-label="Studio" aria-busy={!ready && !error}>
      <div className="studio-transport daw-transport">
        <Button variant="primary" disabled={!ready || (!duration && !recording)} onClick={() => void playback()} title="Play or pause (Space)">
          {recording ? "Stop recording" : playing ? "Pause mix" : "Play mix"}
        </Button>
        <Button disabled={!ready} onClick={() => (playing ? (recording ? stopRecording() : stop()) : seek(0))} title="Return to start (Enter)">
          Return to start
        </Button>
        <Button
          className={recording ? "daw-rec is-on" : "daw-rec"}
          disabled={!ready || !!recordingBlocked}
          aria-pressed={recording}
          onClick={() => void (recording ? stopRecording() : startRecording())}
          title={recordingBlocked ?? "Record onto the armed track (R)"}
        >
          ● Record
        </Button>
        <Button active={loopOn} aria-pressed={loopOn} disabled={!ready} onClick={() => editCommand("loop")} title="Loop playback (L). Shift-drag the ruler to set the range.">
          Loop
        </Button>
        <Button active={metronome} aria-pressed={metronome} disabled={!ready} onClick={() => setMetronome((m) => !m)} title="Metronome (K)">
          Click
        </Button>
        <div className="daw-counter" aria-live="off">
          <b>{formatBars(session, cursor)}</b>
          <span>{formatClock(cursor)}</span>
        </div>
        <label className="daw-field daw-tempo">
          <span>Tempo</span>
          <input
            type="number"
            aria-label="Tempo"
            min={20}
            max={300}
            step={0.1}
            key={"tempo" + session.tempo}
            defaultValue={session.tempo}
            onBlur={(e) => {
              const v = clamp(Number(e.target.value) || 120, 20, 300);
              if (v !== current.current.tempo) change({ ...current.current, tempo: v }, "Tempo");
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </label>
        <label className="daw-field daw-meter-sig">
          <span>Meter</span>
          <select
            aria-label="Time signature"
            value={session.meter.join("/")}
            onChange={(e) => {
              const [a, b] = e.target.value.split("/").map(Number);
              change({ ...current.current, meter: [a, b] }, "Time signature");
            }}
          >
            {["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="studio-seek">
          <span>Playhead</span>
          <input
            aria-label="Playhead"
            type="range"
            min="0"
            max={Math.max(duration, cursor) || 1}
            step="0.01"
            value={cursor}
            disabled={!ready || !duration}
            onChange={(e) => seek(e.currentTarget.valueAsNumber)}
          />
        </label>
        <Button disabled={!ready || !!busy || !duration} onClick={exportMix}>
          Export stereo WAV
        </Button>
        {rendered?.session === session && (
          <a href={rendered.url} download={sessionFilename(session) + ".wav"}>
            Download rendered WAV
          </a>
        )}
      </div>
      <div className="studio-project">
        <label className="studio-session-name">
          <span>Project</span>
          <input
            aria-label="Project name"
            key={sessionName(session)}
            maxLength={100}
            defaultValue={sessionName(session)}
            disabled={!ready}
            onBlur={(e) => {
              const name = e.target.value.trim() || "Studio session";
              if (name !== sessionName(current.current)) change({ ...current.current, name }, "Rename project");
              else e.target.value = name;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
          />
        </label>
        <div className="studio-status">{busy ? <LoadingStatus>{busy}</LoadingStatus> : <span role="status">{saveNote}</span>}</div>
        <Button size="sm" disabled={!history.past.length} onClick={() => undo()} title={history.undoLabel ? "Undo " + history.undoLabel : "Nothing to undo"}>
          Undo
        </Button>
        <Button size="sm" disabled={!history.future.length} onClick={() => undo(true)} title={history.redoLabel ? "Redo " + history.redoLabel : "Nothing to redo"}>
          Redo
        </Button>
        <Button size="sm" disabled={!ready || !!busy} onClick={saveFile}>
          Save project file
        </Button>
        <Button size="sm" disabled={!ready || !!busy} onClick={() => projectInput.current?.click()}>
          Open project file
        </Button>
        <input
          className="studio-hidden"
          type="file"
          ref={projectInput}
          aria-label="Open portable project"
          accept={PROJECT_EXTENSION}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) openFile(file);
          }}
        />
      </div>
      {error && (
        <p role="alert" className="studio-error">
          {error}
        </p>
      )}
      <div className="daw-viewbar">
        <div role="tablist" aria-label="Studio views" className="daw-tabs">
          {(
            [
              ["arrange", "Arrange"],
              ["mix", "Mix"],
              ["room", "Room"],
            ] as const
          ).map(([id, label], i) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? "is-on" : ""} onClick={() => setView(id)} title={`${label} (${i + 1})`}>
              {label}
            </button>
          ))}
        </div>
        {view === "arrange" && (
          <div className="daw-edit-tools">
            <label className="daw-field">
              <span>Edit mode</span>
              <select aria-label="Edit mode" value={editMode} onChange={(e) => setEditMode(e.target.value as EditMode)}>
                <option value="grid">Grid (snap)</option>
                <option value="slip">Slip (free)</option>
                <option value="shuffle">Shuffle (close gaps)</option>
              </select>
            </label>
            <label className="daw-field">
              <span>Grid</span>
              <select aria-label="Grid size" value={grid} onChange={(e) => setGrid(e.target.value as GridSize)}>
                {GRID_SIZES.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="daw-button" onClick={() => setRulerMode((m) => (m === "bars" ? "clock" : "bars"))} title="Ruler units">
              {rulerMode === "bars" ? "Bars|Beats" : "Min:Sec"}
            </button>
            <span className="daw-zoom">
              <button type="button" className="daw-button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.5)}>
                −
              </button>
              <button type="button" className="daw-button" onClick={zoomFit} title="Fit the session">
                Fit
              </button>
              <button type="button" className="daw-button" aria-label="Zoom in" onClick={() => zoomBy(1.5)}>
                +
              </button>
            </span>
            <span className="daw-edit-buttons">
              <button type="button" className="daw-button" onClick={() => editCommand("split")} title="Split at playhead (S)">
                Split
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("copy")} title="Copy (Ctrl+C)">
                Copy
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("paste")} disabled={!clipboard.current} title="Paste at playhead (Ctrl+V)">
                Paste
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("crossfade")} title="Crossfade touching clips (F)">
                Crossfade
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("marker")} title="Add marker at playhead (M)">
                Marker
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("loopSelection")} title="Loop the selected clips">
                Loop selection
              </button>
            </span>
          </div>
        )}
      </div>

      {view === "arrange" && (
        <div className="studio-panels daw-arrange">
          <section className="studio-tracklist daw-arrangement" aria-label="Arrangement">
            <header>
              <div>
                <h3>Arrangement</h3>
                <small>
                  {session.tracks.length} tracks · {formatClock(duration)} · {session.tempo} BPM
                </small>
              </div>
              <div className="daw-track-actions">
                <Button size="sm" disabled={!ready} onClick={() => addTrack("audio")}>
                  Add track
                </Button>
                <Button size="sm" disabled={!ready} onClick={() => addTrack("bus")}>
                  Add bus
                </Button>
                <Button disabled={!ready || !!busy} onClick={() => fileInput.current?.click()}>
                  Import audio
                </Button>
              </div>
              <input
                className="studio-hidden"
                ref={fileInput}
                type="file"
                aria-label="Import audio files"
                accept={supportedFiles}
                multiple
                onChange={(e) => {
                  const selectedFiles = Array.from(e.currentTarget.files || []);
                  e.currentTarget.value = "";
                  void importSources(selectedFiles.map((file) => ({ name: file.name, read: async () => file })));
                }}
              />
            </header>
            <div
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) e.preventDefault();
              }}
              onDrop={(e) => {
                const dropped = Array.from(e.dataTransfer.files).filter((f) => audioName.test(f.name) || f.type.startsWith("audio/"));
                if (!dropped.length) return;
                e.preventDefault();
                const row = (e.target as HTMLElement).closest("[data-track]") as HTMLElement | null;
                const lanes = (e.target as HTMLElement).closest(".daw-lane-area") as HTMLElement | null;
                const at = lanes ? Math.max(0, (e.clientX - lanes.getBoundingClientRect().left) / pps) : undefined;
                void importSources(
                  dropped.map((file) => ({ name: file.name, read: async () => file })),
                  at,
                  row?.dataset.track,
                );
              }}
            >
              {ready && (
                <Timeline
                  api={{
                    session,
                    bank: bank.current,
                    selection: selection.clips,
                    track: selection.track,
                    cursor,
                    playing,
                    pps,
                    snapStep,
                    rulerMode,
                    select,
                    seek,
                    preview,
                    commit,
                    change,
                    zoomBy: (f) => zoomBy(f),
                  }}
                />
              )}
              {!ready && !error && <LoadingStatus>Opening your studio…</LoadingStatus>}
            </div>
            <p className="daw-hint">
              Drag clips to move (Alt for no snap), edges to trim, top corners to fade, the bottom bar for clip gain. Shift-click selects several. Drop audio files onto a track.
            </p>
            <div className="studio-browse-link">
              <Link to={{ pathname: "/library", search: run ? new URLSearchParams({ run }).toString() : "" }}>Browse library</Link>
            </div>
            <details className="studio-library" open={suppliedPath ? true : undefined}>
              <summary>Add from library</summary>
              {suppliedPath && (
                <Button disabled={!ready || !!busy} onClick={() => addLibrary(suppliedPath)}>
                  Add {suppliedPath.split(/[\\/]/).pop()}
                </Button>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void searchLibrary(query);
                }}
              >
                <input type="search" aria-label="Search library audio" placeholder="Name or extension" value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
                <Button type="submit" disabled={!ready || query.trim().length < 2}>
                  Search
                </Button>
              </form>
              <p role="status">{libraryNote}</p>
              {files.length > 0 && (
                <>
                  <select aria-label="Library audio results" value={fileIndex} onChange={(e) => setFileIndex(Number(e.currentTarget.value))}>
                    {files.map((f, i) => (
                      <option key={f.path} value={i}>
                        {f.path}
                      </option>
                    ))}
                  </select>
                  <Button disabled={!ready || !!busy} onClick={() => addLibrary(files[fileIndex].path)}>
                    Add selected audio
                  </Button>
                </>
              )}
            </details>
          </section>
          <section className="studio-inspector">
            {ready && (
              <Inspector
                api={{
                  session,
                  bank: bank.current,
                  track,
                  clip,
                  preview,
                  commit,
                  change,
                  command: (name) => editCommand(name),
                }}
              />
            )}
            <details className="daw-record-panel" open={recording || undefined}>
              <summary>Recording</summary>
              {recordingBlocked ? (
                <p className="daw-hint">{recordingBlocked}</p>
              ) : (
                <>
                  <label className="daw-field">
                    <span>Input</span>
                    <select
                      aria-label="Recording input"
                      value={inputId}
                      onChange={(e) => {
                        setInputId(e.target.value);
                        recorder.current?.close(false);
                      }}
                      onFocus={() => void listInputs().then(setInputs)}
                    >
                      <option value="">Default input</option>
                      {inputs.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || "Input " + (i + 1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="daw-check">
                    <input type="checkbox" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} />
                    One-bar count-in
                  </label>
                  <label className="daw-check">
                    <input
                      type="checkbox"
                      checked={monitoring}
                      onChange={(e) => {
                        setMonitoring(e.target.checked);
                        if (e.target.checked) void ensureRecorder().catch((err) => setError(message(err)));
                      }}
                    />
                    Monitor input (use headphones)
                  </label>
                  <div className="daw-input-meter" aria-hidden="true">
                    <i ref={inputMeter} />
                  </div>
                  <p className="daw-hint">Arm a track with R in its header, then press Record. The take lands on the first armed track at the playhead.</p>
                </>
              )}
            </details>
          </section>
        </div>
      )}

      {view === "mix" && ready && (
        <Mixer
          api={{
            session,
            cursor,
            playing,
            track: selection.track,
            select: (id) => {
              const t = current.current.tracks.find((x) => x.id === id);
              select(id, t?.clips[0] ? [t.clips[0].id] : []);
            },
            change,
            control,
            level,
          }}
        />
      )}

      {view === "room" && (
        <section className="studio-room-panel" aria-label="Listening room">
          <div className="studio-room-top">
            <div>
              <h3>Listening room</h3>
              <span>{session.tracks.filter((t) => t.kind === "audio").length} sources · tracks set to 3D are placed here</span>
            </div>{" "}
            <Button
              variant="primary"
              disabled={!canEnter || !ready || inVR}
              onClick={() => {
                setError("");
                void room.current?.enter().catch((e) => setError(message(e)));
              }}
            >
              {inVR ? "In headset" : "Enter VR"}
            </Button>
          </div>
          <div className="studio-scene" ref={host}>
            {!roomReady && !roomError && (
              <div className="studio-scene-message">{error ? error : <LoadingStatus>{ready ? "Preparing the 3D room…" : "Opening your studio…"}</LoadingStatus>}</div>
            )}
            {roomError && <p className="studio-scene-message">{roomError}</p>}
          </div>
          <details className="studio-room-help">
            <summary>Room controls</summary>
            <p>Drag a speaker to place its sound; this switches the track to 3D panning. In VR, hold the trigger to move sources or slide the trim and gain handles. Use the shelf for library audio.</p>
            {!canEnter && <p>Headset mode requires a WebXR browser on HTTPS or localhost.</p>}
          </details>
        </section>
      )}

      <div className="daw-bottom">
      <ExportPanel
        settings={bounceSettings}
        set={setBounceSettings}
        run={runBounce}
        busy={!!busy || !ready || !duration}
        last={lastBounce}
        hasLoop={session.loop.end > session.loop.start}
      />
      <details className="daw-shortcuts">
        <summary>Keyboard shortcuts</summary>
        <dl style={{ "--cols": 3 } as CSSProperties}>
          {[
            ["Space", "Play / pause"],
            ["Enter", "Return to start"],
            ["R", "Record"],
            ["L", "Loop on/off"],
            ["K", "Metronome"],
            ["S", "Split at playhead"],
            ["F", "Crossfade"],
            ["M", "Add marker"],
            ["Del", "Delete clips"],
            ["Ctrl+C / X / V", "Copy, cut, paste"],
            ["Ctrl+D", "Duplicate"],
            ["Ctrl+Z / Shift+Ctrl+Z", "Undo / redo"],
            ["← →", "Nudge by grid"],
            ["↑ ↓", "Previous / next track"],
            ["+ / −", "Zoom"],
            ["1 2 3", "Arrange, Mix, Room"],
          ].map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </details>
      </div>
    </section>
  );
}
export default SpatialStudio;
