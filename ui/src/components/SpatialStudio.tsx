import { count } from "../utils/format";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { browseSearch, mediaStreamUrl, saveStudioBounce } from "../api/client";
import type { BrowseEntry } from "../api/client";
import { Button } from "../ui";
import { LoadingStatus } from "../ui/LoadingStatus";
import type { Command } from "../studio/commands";
import { listeningPosition, poseListener, synthesize } from "../studio/audio";
import { lane, laneActive, valueAt, writePass } from "../studio/automation";
import { controlValue, setControl, withLane } from "../studio/controls";
import type { AutomationPoint } from "../studio/model";
import {
  clipsAt,
  copyClips,
  crossfade,
  deleteClips,
  duplicateClips,
  insertTime,
  removeTime,
  moveClips,
  pasteClips,
  pruneSources,
  splitClips,
} from "../studio/edit";
import type { Clipboard } from "../studio/edit";
import { Transport, releaseTail, renderSession } from "../studio/engine";
import { landRecording } from "../studio/comp";
import { duplicateLinked, propagateLinks, unlinkClips } from "../studio/link";
import { importMidi, newMidiClip, parseMidiFile, writeMidiFile } from "../studio/midi";
import { runScriptInWorker } from "../studio/clipScript";
import { INSTRUMENT_PRESETS, instrumentFromPreset, usesSample } from "../studio/instrument";
import type { ExpressiveVoice } from "../studio/engine";
import type { ExpressionEvent } from "../studio/expression";
import { MidiInput, NoteCapture, midiSupport } from "../studio/midiInput";
import type { ControlEvent, NoteEvent } from "../studio/midiInput";
import { ccToValue, learnMapping, mappingsFor } from "../studio/midiMap";
import { MidiLearn } from "./studio/MidiLearn";
import { ControlSurfacePanel } from "./studio/ControlSurfacePanel";
import { KeyBindings } from "./studio/KeyBindings";
import { TempoMap } from "./studio/TempoMap";
import { RestorePanel } from "./studio/RestorePanel";
import { SoundDesigner } from "./studio/SoundDesigner";
import { StepSequencer } from "./studio/StepSequencer";
import { ScoreView } from "./studio/ScoreView";
import { TextureField } from "./studio/TextureField";
import { GeneratePanel } from "./studio/GeneratePanel";
import { recordTakes } from "../studio/launcher";
import { KitMaker } from "./studio/KitMaker";
import { Launcher } from "./studio/Launcher";
import { SetlistPanel } from "./studio/SetlistPanel";
import { ChordTrack } from "./studio/ChordTrack";
import { ArrangeToolsPanel, ClipToolsPanel } from "./studio/EditPanels";
import type { EditApi } from "./studio/EditPanels";
import { PitchPanel, SpeechPanel } from "./studio/VoicePanels";
import { CapturePanel, CollabPanel, PostPanel } from "./studio/RecordPanels";
import { declick, magnetSnap, restartPoint, shiftFrom, stretchSpeed } from "../studio/editTools";
import { bakedClip, expandToGroups, groupClips, retrigger, scrubMix, scrubPeriod, stampClips, topGroup, ungroup } from "../studio/capture";
import { freezeKey, freezeRenderTrack, freezeStart } from "../studio/freeze";
import { addComment } from "../studio/versions";
import { repairInWorker } from "../studio/restoreClient";
import type { RepairReport, RepairStep } from "../studio/restore";
import { SFX_RECIPES } from "../studio/sfx";
import type { SfxSpec } from "../studio/sfx";
import { actionFor, comboOf, readOverrides, resolveKeys, writeOverrides } from "../studio/keymap";
import { stretchAudio, warpAudio } from "../studio/stretch";
import { toRoot, warpAnchors, warpLength } from "../studio/shape";
import type { Warp } from "../studio/shape";
import type { AudioBank, ListenMode, StudioTapSource } from "../studio/engine";
import type { Effect } from "../studio/effects";
import { BlocksPanel } from "./studio/BlocksPanel";
import { ModulatorsPanel } from "./studio/ModulatorsPanel";
import { MasteringPanel } from "./studio/MasteringPanel";
import { AnalyserPanel } from "./studio/AnalyserPanel";
import { SnapshotsPanel } from "./studio/SnapshotsPanel";
import { encodeWav } from "../studio/encode";
import { CLIP_RANGE_MIME, readLibraryDrop } from "../utils/libraryDrag";
import { MAX_RENDER_NOTES, chainLabel, renderChain } from "../studio/plugins";
import type { PluginSlot } from "../studio/plugins";
import { History } from "../studio/history";
import { releaseUnusedMedia } from "../studio/mediaRetention";
import {
  GRID_SIZES,
  MASTER,
  beatSeconds,
  clamp,
  demoSession,
  emptySession,
  editClip,
  editTrack,
  findClip,
  formatBars,
  formatClock,
  gridSeconds,
  holdsClips,
  snapToGrid,
  barAt,
  barTime,
  isMidi,
  mapTrack,
  newClip,
  newTrack,
  tempoAt,
  sourceOf,
  beatSecondsAt,
  sessionFilename,
  sessionLength,
  sessionName,
} from "../studio/model";
import type { Clip, GridSize, Session, Source, Track } from "../studio/model";
import { MAX_AMP_MODELS, parseNamFile } from "../studio/nam";
import { bakeBlocked, bakeKey, renderBake } from "../studio/bake";
import { blockTracks } from "../studio/blocks";
import { EFFECTS } from "../studio/effects";
import type { BlockBake } from "../studio/bake";
import { PROJECT_EXTENSION, packProject, unpackProject } from "../studio/projectFile";
import { mergeSession } from "../studio/merge";
import { STUDIO_OPEN_EVENT, STUDIO_PROJECT, forgetRecent, hasNativeOpen, pickFile, readTarget, rememberRecent, saveToAccount, takeQueuedOpens, writeProject } from "../studio/projectIo";
import type { ProjectTarget, RecentProject } from "../studio/projectIo";
import { ProjectMenu } from "./studio/ProjectMenu";
import { ImportDialog } from "./studio/ImportDialog";
import { AccountProjectsDialog } from "../account/AccountProjectsDialog";
import { useAccount } from "../account/AccountContext";
import type { ImportMode } from "./studio/ImportDialog";
import { buildSession } from "../studio/import/build";
import type { DecodedMedia } from "../studio/import/build";
import type { ImportedProject, ReportLine } from "../studio/import/types";
import type { MediaStatus } from "../studio/import/resolve";
import { InputRecorder, listInputs, recordingSupport } from "../studio/recorder";
import type { StudioRoom } from "../studio/room";
import { applyRoomPatch, roomBuffer, roomProject } from "../studio/roomAdapter";
import { applyRoomGearEdit, ROOM_CONSOLE_IDS, roomMixStrips, type RoomGearEdit } from "../studio/roomGear";
import type { RoomGearActions } from "../studio/roomGearMesh";
import { StudioStore } from "../studio/store";
import { encodeManifest, MAX_TRACKS } from "../studio/validate";
import { useTheme } from "../contexts/ThemeContext";
import { findGearSkin, resolveGear } from "../themes/gear";
import { randomId } from "../utils/randomId";
import { ExportPanel, bounce, bounceStems, zipFiles } from "./studio/ExportPanel";
import type { BounceResult, BounceSettings } from "./studio/ExportPanel";
import type { ExportTags } from "../studio/tags";
import { Inspector } from "./studio/Inspector";
import { Mixer } from "./studio/Mixer";
import type { ControlPhase } from "./studio/Mixer";
import { Timeline, TRACK_HEIGHTS, setTrackHeights } from "./studio/Timeline";
import type { TimelineMenuTarget } from "./studio/Timeline";
import { ContextMenu, liveMenu, menuPoint } from "./studio/ContextMenu";
import type { MenuState } from "./studio/ContextMenu";
import { NameDialog } from "./studio/NameDialog";
import { SwapSimilarDialog } from "./studio/SwapSimilarDialog";
import { libraryPathOf, swapClipSource } from "../studio/swapSound";
import { trackBeats } from "../utils/beatTrack";
import { drumsToNotes, melodyToNotes } from "../studio/audioToMidi";
import { mono } from "../utils/spectrogram";
import { stripMenu, timelineMenu } from "./studio/studioMenus";
import type { MenuActions } from "./studio/studioMenus";
import { removeTrack } from "../studio/trackOps";
import { useFitHeight } from "./studio/useFitHeight";
import { PianoRoll } from "./studio/PianoRoll";
import { VideoPanel } from "./studio/VideoPanel";
import { HistoryPanel, MarkersPanel, MetersPanel } from "./studio/LayoutPanels";
import { LayoutOptions, StudioDocks, useStudioLayout } from "./studio/StudioLayout";
import { StudioAudioSetup } from "./studio/StudioAudioSetup";
import { EidolariumSends } from "./studio/EidolariumSends";
import { SyncOutPanel } from "./studio/SyncOutPanel";
import { NetworkTempoPanel } from "./studio/NetworkTempoPanel";
import { OscOutPanel } from "./studio/OscOutPanel";
import { playedClipNotes } from "../studio/midiFx";
import { faderGroups, groupStripId, quartersAt, sectionAt as tempoSectionAt, stripOf } from "../studio/model";
import { studioTapOptions, studioTapSource } from "../studio/eidolariumTaps";
import { RoomGearControls } from "./studio/RoomGearControls";
import { STUDIO_PRESETS, type StudioView as View } from "../studio/layout";
import { STUDIO_COMMAND_EVENT, takeStudioCommands } from "../studio/events";
import {
  PREFS,
  audioName,
  download,
  downloadUrl,
  isVideoFile,
  message,
  midiName,
  projectName,
  readPrefs,
  supportedFiles,
  type EditMode,
  type TrackHeight,
} from "./studio/studioPrefs";
import "./SpatialStudio.css";
import "./studio/daw.css";

import { t } from "../i18n";
const DEFAULT_ROOM_VOICE = "Concert grand";
const DEFAULT_ROOM_INSTRUMENT = instrumentFromPreset(DEFAULT_ROOM_VOICE);

type Selection = { track: string; clips: string[] };
/** How long a MIDI controller must rest before its automation pass lets go. */
const CONTROL_REST_MS = 500;
type Pass = { stripId: string; param: string; from: number; points: AutomationPoint[]; before: Session; latched: boolean };

export type StudioMixImport = { file: File; settled: () => void; /** A marker per track, seconds into the mix. */ markers?: { time: number; name: string }[] };

export function SpatialStudio({ active = true, libraryPath, mixImport }: {
  active?: boolean;
  libraryPath?: string;
  mixImport?: StudioMixImport;
}) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const { activeTheme, gearOverrides } = useTheme();
  const gearSkins = useMemo(() => resolveGear(activeTheme.gear, gearOverrides), [activeTheme, gearOverrides]);
  const { search, state, pathname } = useLocation();
  const navigate = useNavigate();
  const handledImport = useRef("");
  const handledMix = useRef<StudioMixImport | undefined>(undefined);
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
  const [lastBounce, setLastBounce] = useState<{ results: BounceResult[]; url: string; name: string; blob: Blob } | null>(null);
  const [savedBounce, setSavedBounce] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [midiNote, setMidiNote] = useState("");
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
  const [tool, setTool] = useState<"slice" | "stamp" | null>(null);
  const hoverAt = useRef<{ time: number; depth: number } | null>(null);
  const scrubbing = useRef<{ timer: number; node: AudioBufferSourceNode | null } | null>(null);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [saveNote, setSaveNote] = useState("Opening session…");
  const [query, setQuery] = useState(""),
    [files, setFiles] = useState<BrowseEntry[]>([]),
    [fileIndex, setFileIndex] = useState(0);
  const [libraryNote, setLibraryNote] = useState("");
  const [view, setView] = useState<View>(initialPrefs.view);
  const layout = useStudioLayout(view, setView);
  const [openPanel, setOpenPanel] = useState<"piano" | "export" | null>(null);
  const [editMode, setEditMode] = useState<EditMode>(initialPrefs.editMode);
  const [grid, setGrid] = useState<GridSize>(initialPrefs.grid);
  const [rulerMode, setRulerMode] = useState<"bars" | "clock">(initialPrefs.rulerMode);
  const [trackHeight, setTrackHeight] = useState<TrackHeight>(initialPrefs.trackHeight);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [naming, setNaming] = useState<{ kind: "clip" | "track"; id: string } | null>(null);
  const [swapping, setSwapping] = useState<string | null>(null);
  const [showWaveforms, setShowWaveforms] = useState(initialPrefs.showWaveforms);
  const [bounceSettings, setBounceSettings] = useState<BounceSettings>(initialPrefs.bounce);
  const [cover, setCover] = useState<ExportTags["cover"]>();
  const [pps, setPps] = useState(60);
  const [metronome, setMetronome] = useState(false);
  const [countIn, setCountIn] = useState(true);
  const [monitoring, setMonitoring] = useState(false);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [inputId, setInputId] = useState(initialPrefs.inputId);
  const [, updateHistory] = useState(0);
  const importInput = useRef<HTMLInputElement>(null);
  const [dawImport, setDawImport] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const account = useAccount();
  // Web app: projects can be kept on the server, per signed-in person.
  const accountLabel = account.web && account.state.user ? (account.state.user.kind === "user" ? "your account" : "this server") : "";
  const openRef = useRef<(file: Blob, target?: ProjectTarget) => void>(() => undefined);
  const [roomHost, setRoomHost] = useState<HTMLDivElement | null>(null);
  // The 3D room grows with the window instead of staying a fixed strip.
  const roomHeight = useFitHeight(roomHost, { min: 275, floor: 0.55 });
  const [roomConsole, setRoomConsole] = useState(initialPrefs.roomConsole);
  const [roomStripId, setRoomStripId] = useState(MASTER);
  const [roomTrackId, setRoomTrackId] = useState("");
  const roomTrackRef = useRef("");
  const roomMidi = useRef(false);
  const gearActions = useRef<RoomGearActions | null>(null);
  const fileInput = useRef<HTMLInputElement>(null),
    projectInput = useRef<HTMLInputElement>(null),
    videoInput = useRef<HTMLInputElement>(null),
    inputMeter = useRef<HTMLElement>(null);
  const transport = useRef<Transport | null>(null),
    store = useRef<StudioStore | null>(null),
    room = useRef<StudioRoom | null>(null),
    recorder = useRef<InputRecorder | null>(null),
    midiIn = useRef<MidiInput | null>(null);
  const auditionNode = useRef<AudioBufferSourceNode | null>(null);
  /** What the setlist does when a song plays to its end. */
  const songEnd = useRef<(() => void) | null>(null);
  const keyClipRef = useRef<{ trackId: string; clipId: string } | null>(null);
  const [keyClip, setKeyClip] = useState<{ trackId: string; clipId: string } | null>(null);
  const held = useRef(new Map<string, { voice: ExpressiveVoice | null; trackId: string; channel: number; pitch: number }>());
  const startingTake = useRef(false);
  const revision = useRef(0),
    sequence = useRef(0),
    locked = useRef(false);
  const assets = useRef(new Map<string, Blob>());
  const bank = useRef<AudioBank>(new Map());
  const current = useRef(session),
    sel = useRef(selection);
  const history = useRef(new History<Session>(200)).current;
  const projectFile = history.project.target;
  const clipboard = useRef<Clipboard | null>(null);
  const rendering = useRef<Session | null>(null);
  const passes = useRef(new Map<string, Pass>());
  const take = useRef<{ trackId?: string; midiTrackId?: string; capture?: NoteCapture; startCursor: number; when: number; captureAt: number } | null>(null);
  const mounted = useRef(false);
  const punchStop = useRef<number | undefined>(undefined);
  const stopRef = useRef<() => void>(() => {});
  const run = new URLSearchParams(search).get("run");
  const handlers = useRef({
    command: (_action: Command) => {},
    roomDrag: (_id: string, _patch: object, _done: boolean) => {},
    key: (_e: KeyboardEvent) => {},
    keyUp: (_e: KeyboardEvent) => {},
    blur: () => {},
    palette: (_action: string) => {},
    note: (_e: NoteEvent) => {},
    control: (_e: ControlEvent) => {},
    expression: (_e: ExpressionEvent) => {},
  });
  const [keyOverrides, setKeyOverrides] = useState(readOverrides);
  const [learning, setLearning] = useState<{ strip: string; param: string } | null>(null);
  const learnRef = useRef<{ strip: string; param: string } | null>(null);
  const controlCommit = useRef<number | undefined>(undefined);
  /** The control whose gesture ended last, and when. */
  const released = useRef({ key: "", at: 0 });
  /** Timers that release a controller-driven automation pass once the controller rests. */
  const controlRest = useRef(new Map<string, number>());
  const track = session.tracks.find((t) => t.id === selection.track);
  const roomInstrument = (session.tracks.find((t) => t.kind === "midi" && t.id === roomTrackId) ??
    (track?.kind === "midi" ? track : undefined))?.instrument;
  const roomVoice = roomInstrument?.preset ?? DEFAULT_ROOM_VOICE;
  const roomStrips = roomHost ? roomMixStrips(session) : [];
  const roomStrip = roomStrips.find((strip) => strip.id === roomStripId) ?? roomStrips[0];
  const clip = track?.clips.find((c) => selection.clips.includes(c.id)) ?? undefined;
  const midiClip = track?.kind === "midi" && clip && isMidi(clip) ? clip : undefined;
  const duration = sessionLength(session);
  // In free time (no tempo yet) the grid is in tenths of a second.
  const liveGrid: GridSize = session.freeTime ? "tenth" : grid;
  const snapStep = editMode === "grid" || editMode === "magnet" ? gridSeconds(session, liveGrid) : 0;
  const snapTime = (t: number) =>
    editMode === "grid" ? snapToGrid(current.current, t, liveGrid) : editMode === "magnet" ? magnetSnap(current.current, t, liveGrid, 0.6, sel.current.clips) : t;

  useEffect(() => {
    try {
      localStorage.setItem(PREFS, JSON.stringify({ view, editMode, grid, rulerMode, bounce: bounceSettings, inputId, roomConsole, rowSize: trackHeight, showWaveforms }));
    } catch {
      /* storage unavailable */
    }
  }, [view, editMode, grid, rulerMode, bounceSettings, inputId, roomConsole, trackHeight, showWaveforms]);

  // The video element plays the stored file through an object URL.
  const videoSource = session.video?.sourceId ?? "";
  useEffect(() => {
    const blob = videoSource ? assets.current.get(videoSource) : undefined;
    if (!blob) {
      setVideoUrl("");
      return;
    }
    const url = URL.createObjectURL(blob);
    setVideoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [videoSource, ready]);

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
  function releaseMedia() {
    releaseUnusedMedia(bank.current, assets.current, current.current, history, clipboard.current, rendering.current);
  }
  function persist(next: Session) {
    releaseMedia();
    const db = store.current;
    if (!db) {
      setSaveNote("Session is in memory only");
      return;
    }
    const step = ++revision.current;
    setSaveNote("Autosaving on this device…");
    void db
      .save(next, assets.current)
      .then(() => {
        if (mounted.current && step === revision.current) setSaveNote("Autosaved on this device");
      })
      .catch((e) => {
        if (mounted.current && step === revision.current) {
          setSaveNote("Changes need saving");
          setError(message(e));
        }
      });
  }
  function change(next: Session, label: string, opened?: { target?: ProjectTarget }) {
    if (next === current.current) return;
    if (next.tracks.length > MAX_TRACKS) {
      setError(`Studio supports up to ${MAX_TRACKS} tracks per project.`);
      return;
    }
    if (history.inGesture) history.commit(current.current);
    history.record(current.current, label, opened);
    const pruned = pruneSources(opened ? next : propagateLinks(current.current, next));
    apply(pruned);
    persist(pruned);
    updateHistory((n) => n + 1);
  }
  function preview(next: Session, label: string) {
    history.begin(current.current, label);
    apply(propagateLinks(current.current, next));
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
      if (transport.current !== player || !activeRef.current) return;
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
    player.pause();
    // Read after the pause: the parked position is where the fader will be shown,
    // and the lane goes back to its old shape a millisecond past the pass.
    finishPasses(player.cursor);
    setPlaying(false);
    setCursor(player.cursor);
  }
  function seek(where: number) {
    const player = transport.current;
    if (!player) return;
    if (player.playing && passes.current.size) finishPasses(player.cursor);
    player.seek(Math.max(0, where), current.current);
    lastTick.current = player.cursor;
    // Strips in Write keep writing from the new position.
    if (player.playing) startWritePasses();
    setCursor(player.cursor);
  }

  /* ---------------- Automation writing ---------------- */

  /** Where the playback clock last saw the playhead, to tell a loop jump from a stop. */
  const lastTick = useRef(0);
  function startWritePasses() {
    const player = transport.current!;
    const groups = faderGroups(current.current).map((g) => ({ id: groupStripId(g.id), automationMode: g.automationMode ?? "read", panMode: "none" }));
    for (const t of [...current.current.tracks, ...groups]) {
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
    const strip = stripOf(s, pass.stripId);
    if (!strip) return;
    const drawn = lane(strip, pass.param)?.points ?? [];
    const step = pass.param === "mute";
    // A Touch pass on an empty lane still goes back to where the control stood once the hand lets go,
    // and a switch keeps its old state before the press (a lane holds its first point back to 0 s).
    const existing = drawn.length || (pass.latched && !step) ? drawn : [{ time: 0, value: controlValue(pass.before, pass.stripId, pass.param) }];
    const points = writePass(existing, pass.from, Math.max(at, pass.from + 0.001), recorded, step, !pass.latched);
    // Keep the static control where it was before the pass; the lane now holds the move.
    // Undo goes back to this session without the pass, not to the session the pass started on:
    // other edits (and other passes) made while it ran stay.
    const before = setControl(s, pass.stripId, pass.param, controlValue(pass.before, pass.stripId, pass.param));
    const next = withLane(before, pass.stripId, pass.param, points);
    if (history.inGesture) history.commit(s);
    history.record(before, "Write automation");
    apply(next);
    persist(next);
    updateHistory((n) => n + 1);
  }
  function finishPasses(at: number) {
    // Stopped after the loop jumped back but before the clock saw it: file the wrap first.
    if (at < lastTick.current - 0.02 && passes.current.size && current.current.loop.enabled) wrapPasses();
    for (const key of [...passes.current.keys()]) finishPass(key, at);
    for (const timer of controlRest.current.values()) window.clearTimeout(timer);
    controlRest.current.clear();
  }
  /**
   * The loop jumped back: files what each pass wrote up to the loop's end and
   * carries the pass on from the loop's start, with the control where the hand left it.
   */
  function wrapPasses() {
    const loop = current.current.loop;
    for (const [key, pass] of [...passes.current]) {
      const value = controlValue(current.current, pass.stripId, pass.param);
      finishPass(key, Math.max(loop.end, pass.from));
      const s = current.current;
      if (!stripOf(s, pass.stripId)) continue;
      passes.current.set(key, { ...pass, from: loop.start, points: [{ time: loop.start, value }], before: s });
      transport.current?.touch(pass.stripId, pass.param, true);
      apply(setControl(s, pass.stripId, pass.param, value));
    }
  }
  /** Whether a live pass is writing this control, so its fader shows the hand and not the old lane. */
  const writing = (stripId: string, param: string) => passes.current.has(stripId + "\n" + param);

  /** Fader, knob and effect gestures from the mixer. */
  function control(stripId: string, param: string, value: number, phase: ControlPhase) {
    if (phase === "switch") {
      switchControl(stripId, param, value);
      return;
    }
    const s = current.current;
    const player = transport.current;
    const strip = stripOf(s, stripId);
    if (!strip || !player) return;
    const key = stripId + "\n" + param;
    const mode = strip.automationMode;
    const writing = player.playing && (mode === "touch" || mode === "latch" || mode === "write");
    if (writing) {
      let pass = passes.current.get(key);
      // Letting go of a fader with the mouse can send one more move after the release;
      // it must not open a second Touch pass that nothing would end.
      const now = performance.now();
      if (!pass && phase === "move" && released.current.key === key && now - released.current.at < 60) return;
      if (phase === "end") released.current = { key, at: now };
      if (!pass && phase !== "end") {
        pass = { stripId, param, from: player.cursor, points: [], before: s, latched: mode !== "touch" };
        passes.current.set(key, pass);
        player.touch(stripId, param, true);
      }
      if (pass) {
        pass.points.push({ time: player.cursor, value });
        apply(setControl(s, stripId, param, value));
        if (phase === "end" && mode === "touch") finishPass(key, player.cursor);
        return;
      }
      // A one-shot change with nothing held (a double-click reset) edits like Read does.
    }
    const l = lane(strip, param);
    if (laneActive(mode, l) && l) {
      // With automation in Read, a control edit reshapes the lane at the playhead.
      const at = player.cursor;
      // Pressing or releasing a control without moving it (a click, tabbing past it) adds no point.
      if (phase === "start") return;
      if (phase === "end" && !history.inGesture && Math.abs(valueAt(l.points, at, param === "mute") - value) < 1e-9) return;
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
    if (phase === "start") return;
    if (phase === "end") {
      if (Math.abs(controlValue(s, stripId, param) - value) > 1e-9) preview(setControl(s, stripId, param, value), "Mix change");
      commit();
    } else preview(setControl(s, stripId, param, value), param === "volume" ? "Volume" : param === "pan" ? "Pan" : "Mix change");
  }

  /**
   * A button such as mute. While playing in Touch, Latch or Write it records:
   * a button has no hold, so the pass keeps the new state until the transport
   * stops (or the loop or a seek files it). Otherwise it is a one-step edit, of
   * the lane at the playhead when the lane plays, or of the button itself.
   */
  function switchControl(stripId: string, param: string, value: number) {
    const s = current.current;
    const player = transport.current;
    const strip = stripOf(s, stripId);
    if (!strip || !player) return;
    const mode = strip.automationMode;
    if (player.playing && (mode === "touch" || mode === "latch" || mode === "write")) {
      const key = stripId + "\n" + param;
      let pass = passes.current.get(key);
      if (!pass) {
        pass = { stripId, param, from: player.cursor, points: [], before: s, latched: true };
        passes.current.set(key, pass);
        player.touch(stripId, param, true);
      }
      pass.points.push({ time: player.cursor, value });
      apply(setControl(s, stripId, param, value));
      return;
    }
    const label = param === "mute" ? (value >= 0.5 ? "Mute" : "Unmute") : "Mix change";
    const l = lane(strip, param);
    if (laneActive(mode, l) && l) {
      const at = player.cursor;
      if (valueAt(l.points, at, param === "mute") === value) return;
      const near = l.points.findIndex((p) => Math.abs(p.time - at) < 0.01);
      const points = near >= 0 ? l.points.map((p, i) => (i === near ? { ...p, value } : p)) : [...l.points, { time: at, value }];
      change(withLane(s, stripId, param, points), label);
      return;
    }
    if (controlValue(s, stripId, param) !== value) change(setControl(s, stripId, param, value), label);
  }

  /* ---------------- Editing commands ---------------- */

  function targetClips(): string[] {
    const s = current.current;
    if (sel.current.clips.length) return sel.current.clips;
    return clipsAt(s, [sel.current.track], transport.current?.cursor ?? 0);
  }
  /** Runs an edit command at the playhead, or at `atTime` (a right-click menu's position). */
  function editCommand(name: string, atTime?: number) {
    const s = current.current;
    const at = atTime ?? transport.current?.cursor ?? 0;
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
      case "duplicateLinked": {
        const { session: next, created } = duplicateLinked(s, ids, newId);
        if (created.length) {
          change(next, "Linked copy");
          select(sel.current.track, created);
        }
        break;
      }
      case "unlink":
        if (ids.length) change(unlinkClips(s, ids), "Unlink clips");
        break;
      case "reverse": {
        const picked = s.tracks.flatMap((t) => (t.kind === "audio" ? t.clips : [])).filter((c) => ids.includes(c.id) && !isMidi(c));
        if (!picked.length) return;
        const on = !picked.every((c) => c.reverse);
        const tracks = s.tracks.map((t) => ({
          ...t,
          clips: t.clips.map((c) => {
            if (!picked.includes(c)) return c;
            const next: Clip = { ...c, reverse: true };
            if (!on) delete next.reverse;
            return next;
          }),
        }));
        change({ ...s, tracks }, on ? "Reverse clip" : "Play clip forwards");
        break;
      }
      case "bounceTrack":
        void bounceTrack();
        break;
      case "sampleClip": {
        // A new MIDI track whose sampler plays the clip's audio, from where the clip starts in it.
        const found = s.tracks.flatMap((t) => t.clips).find((c) => ids.includes(c.id) && !isMidi(c));
        const source = found && sourceOf(s, found.sourceId);
        if (!found || !source) return;
        const t = newTrack(newId(), found.name + " sampler", s.tracks.length, "midi");
        const inst = instrumentFromPreset("Sampler");
        inst.sample = source.id;
        inst.params.start = Math.min(0.99, Math.max(0, found.offset / Math.max(1e-6, source.duration)));
        t.instrument = inst;
        const start = snapToGrid(s, found.start, "bar");
        const length = barTime(s, barAt(s, start + 1e-6).bar + 1) - start;
        t.clips = [{ ...newMidiClip(newId(), start, length, found.name), notes: [{ pitch: 60, velocity: 0.8, time: 0, length: Math.min(length, found.length) }] }];
        change({ ...s, tracks: [...s.tracks, t] }, "Play on a sampler");
        select(t.id, [t.clips[0].id]);
        break;
      }
      case "insertBar": {
        // One bar of silence at the bar line under the playhead.
        const from = snapToGrid(s, at, "bar");
        change(insertTime(s, from, barTime(s, barAt(s, from + 1e-6).bar + 1) - from, newId), "Insert bar");
        break;
      }
      case "removeRange": {
        const n = barAt(s, at).bar;
        const from = s.loop.enabled ? s.loop.start : barTime(s, n);
        const length = s.loop.enabled ? s.loop.end - s.loop.start : barTime(s, n + 1) - from;
        change(removeTime(s, from, length, newId), s.loop.enabled ? "Remove loop range" : "Remove bar");
        break;
      }
      case "copy":
      case "cut": {
        const board = copyClips(s, ids);
        if (!board) return;
        clipboard.current = board;
        releaseMedia();
        if (name === "cut") {
          change(deleteClips(s, ids, shuffle), "Cut");
          select(sel.current.track, []);
        }
        break;
      }
      case "paste": {
        const board = clipboard.current;
        const target = s.tracks.find((t) => t.id === sel.current.track && holdsClips(t)) ?? s.tracks.find(holdsClips);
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
        change(removeTrack(s, t.id), "Remove track");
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

  /* ---------------- Right-click menus ---------------- */

  /** Picking a Track height applies it to every track, so hand-sized rows follow it again. */
  function chooseTrackHeight(next: TrackHeight) {
    setTrackHeight(next);
    const s = current.current;
    if (s.tracks.some((t) => t.height !== undefined)) change(setTrackHeights(s, s.tracks.map((t) => t.id), undefined), "Track height");
  }
  function menuActions(): MenuActions {
    const keys = resolveKeys(keyOverrides);
    return {
      session: current.current,
      clips: sel.current.clips,
      cursor: transport.current?.cursor ?? cursor,
      canPaste: !!clipboard.current,
      heightSetting: trackHeight,
      rulerMode,
      shortcut: (id) => keys.get(id)?.[0],
      command: (name, at) => editCommand(name, at),
      change,
      select,
      seek,
      openClip,
      addTrack: (kind) => void addTrack(kind),
      setHeightSetting: chooseTrackHeight,
      setRulerMode,
      zoom: (how) => (how === "fit" ? zoomFit() : zoomBy(how === "in" ? 1.5 : 1 / 1.5)),
      renameClip: (id) => setNaming({ kind: "clip", id }),
      renameTrack: (id) => setNaming({ kind: "track", id }),
      control: (strip, param, value) => control(strip, param, value, param === "mute" ? "switch" : "end"),
      openEffect: () => {},
      swapSimilar: (id) => setSwapping(id),
      tempoFromClip,
      audioToMidi: clipToMidi,
      newId,
    };
  }
  function openMenu(e: ReactMouseEvent, build: () => { label: string; items: MenuState["items"] }) {
    const { label } = build();
    const items = liveMenu(() => build().items);
    if (!items.length) return;
    const { x, y } = menuPoint(e);
    const focus = document.activeElement;
    setMenu({ x, y, label, items, returnFocus: focus instanceof HTMLElement && focus !== document.body ? focus : null });
  }
  function timelineContextMenu(e: ReactMouseEvent, target: TimelineMenuTarget) {
    openMenu(e, () => timelineMenu(menuActions(), target));
  }
  function mixerContextMenu(e: ReactMouseEvent, strip: string, openEffect: (id: string) => void) {
    if (strip !== MASTER) select(strip, []);
    openMenu(e, () => stripMenu({ ...menuActions(), openEffect: (_, id) => openEffect(id) }, strip));
  }
  const namingTrack = naming?.kind === "track" ? session.tracks.find((t) => t.id === naming.id) : undefined;
  const namingClip = naming?.kind === "clip" ? session.tracks.flatMap((t) => t.clips).find((c) => c.id === naming.id) : undefined;
  const swappingClip = swapping ? session.tracks.flatMap((t) => t.clips).find((c) => c.id === swapping) : undefined;
  const swappingPath = swappingClip ? libraryPathOf(session, swappingClip) : undefined;

  function addTrack(kind: Track["kind"] = "audio", preset?: string) {
    const s = current.current;
    const nth = s.tracks.filter((t) => t.kind === kind).length + 1;
    const t = newTrack(newId(), ({ bus: "Bus ", midi: "MIDI ", audio: "Audio " } as const)[kind] + nth, s.tracks.length, kind);
    let clipId = "";
    if (kind === "midi") {
      if (preset) {
        const instrument = instrumentFromPreset(preset);
        const sample = s.sources.find((source) => source.kind !== "video")?.id;
        t.instrument = usesSample(instrument) && sample ? { ...instrument, sample } : instrument;
      }
      // Start with an empty four-bar clip at the playhead, ready for the piano roll.
      const n = barAt(s, transport.current?.cursor ?? 0).bar;
      const at = barTime(s, n);
      const c = newMidiClip(newId(), at, barTime(s, n + 4) - at, "MIDI clip");
      t.clips = [c];
      clipId = c.id;
    }
    change({ ...s, tracks: [...s.tracks, t] }, kind === "bus" ? "Add bus" : kind === "midi" ? "Add MIDI track" : "Add track");
    select(t.id, clipId ? [clipId] : []);
    return t;
  }

  /**
   * Renders a track (its instrument, inserts, fader and sends) to audio on a
   * new track below it, and mutes the original so it can be edited later.
   */
  /**
   * Renders the selected track to audio on a new track under it and mutes the
   * original; with a plugin chain, the audio also goes through the plugins and
   * the new clip keeps the chain. Resolves to an error message, or "".
   */
  async function bounceTrack(chain?: PluginSlot[]): Promise<string> {
    const s0 = current.current;
    const t = s0.tracks.find((x) => x.id === sel.current.track);
    if (!t || !holdsClips(t)) return "Select a track with clips first.";
    const live = t.clips.filter((c) => !c.mute);
    if (!live.length) {
      setError("This track has no clips to bounce.");
      return "This track has no clips to bounce.";
    }
    const from = Math.min(...live.map((c) => c.start));
    const to = Math.max(...live.map((c) => c.start + c.length));
    let failure = "";
    await task((chain ? "Bouncing " + t.name + " through plugins…" : "Bouncing " + t.name + "…"), async (player) => {
      const rate = player.context.sampleRate;
      const rendered = await renderSession({ ...s0, tracks: s0.tracks.map((x) => (x.id === t.id ? { ...x, mute: false, solo: false } : { ...x, solo: false })) }, bank.current, {
        from,
        to,
        tail: Math.max(0.5, releaseTail(s0)),
        sampleRate: rate,
        only: new Set([t.id]),
        bypassMaster: true,
      });
      if (!mounted.current) return;
      const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
      const bounced: Source = { id: newId(), name: t.name + " (bounced)", duration: rendered.duration };
      const wav = encodeWav(channels, rate, 24);
      const added: Source[] = [bounced];
      let printedSource = bounced;
      let printedBuffer: AudioBuffer = rendered;
      if (chain) {
        let bytes: ArrayBuffer;
        try {
          bytes = await renderChain(chain, { wav, sampleRate: rate, bpm: tempoAt(s0, from) });
        } catch (e) {
          failure = message(e);
          return;
        }
        printedBuffer = await player.context.decodeAudioData(bytes.slice(0));
        if (!mounted.current) return;
        printedSource = { id: newId(), name: `${t.name} (${chainLabel(chain)})`, duration: printedBuffer.duration, plugins: { from: bounced.id, chain } };
        assets.current.set(printedSource.id, new Blob([bytes], { type: "audio/wav" }));
        added.push(printedSource);
      }
      bank.current.set(bounced.id, rendered);
      assets.current.set(bounced.id, wav);
      bank.current.set(printedSource.id, printedBuffer);
      const s = current.current;
      const index = s.tracks.findIndex((x) => x.id === t.id);
      if (index < 0) return;
      const printed = newTrack(newId(), printedSource.name, s.tracks.length, "audio");
      printed.color = t.color;
      printed.clips = [newClip(newId(), printedSource, from)];
      const tracks = [...s.tracks];
      tracks[index] = { ...tracks[index], mute: true };
      tracks.splice(index + 1, 0, printed);
      change({ ...s, sources: [...s.sources, ...added], tracks }, chain ? "Bounce through plugins" : "Bounce track in place");
      select(printed.id, [printed.clips[0].id]);
    });
    return failure;
  }

  /** Opens a MIDI clip in the piano roll. */
  function openClip(clipId: string) {
    const owner = current.current.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (!owner) return;
    select(owner.id, [clipId]);
    layout.reveal("piano", "arrange");
    setOpenPanel("piano");
  }

  /* ---------------- Live MIDI (keyboards, the piano roll) ---------------- */

  /** The MIDI track live notes play on: the armed one, else the selected one. */
  function liveTrack() {
    const s = current.current;
    const roomTarget = take.current?.midiTrackId || (view === "room" || roomMidi.current ? roomTrackRef.current : "");
    return s.tracks.find((t) => t.kind === "midi" && t.id === roomTarget) ??
      s.tracks.find((t) => t.kind === "midi" && t.armed) ??
      s.tracks.find((t) => t.kind === "midi" && t.id === sel.current.track);
  }
  function noteEvent(e: NoteEvent, trackId?: string, source = "midi") {
    const player = transport.current;
    if (!player) return;
    const key = source + ":" + e.pitch;
    const prev = held.current.get(key);
    if (prev) {
      prev.voice?.stop(player.context.currentTime);
      held.current.delete(key);
    }
    const rec = take.current;
    if (prev && rec?.capture && rec.midiTrackId === prev.trackId && player.playing) {
      rec.capture.event({ ...e, on: false }, player.cursor, source);
    }
    if (!e.on || !activeRef.current) return;
    // A keyboard locked onto an audio clip plays that clip, pitched, instead of the MIDI track.
    const locked = source === "midi" && !trackId ? keyClipRef.current : null;
    if (locked && findClip(current.current, locked.clipId)) {
      void player.context.resume();
      const v = player.clipNote(current.current, locked.trackId, locked.clipId, e.pitch, e.velocity);
      held.current.set(key, { voice: v, trackId: locked.trackId, channel: e.channel ?? 0, pitch: e.pitch });
      return;
    }
    const targetId = trackId || liveTrack()?.id;
    if (!targetId) return;
    void player.context.resume();
    const voice = player.liveNote(current.current, targetId, e.pitch, e.velocity, source === "midi");
    held.current.set(key, { voice, trackId: targetId, channel: e.channel ?? 0, pitch: e.pitch });
    if (rec?.capture && rec.midiTrackId === targetId && player.playing) rec.capture.event(e, player.cursor, source);
  }

  function roomInstrumentTrack(preset?: string) {
    const s = current.current;
    const find = (id: string) => s.tracks.find((t) => t.kind === "midi" && t.id === id);
    let target = find(roomTrackRef.current) ?? find(sel.current.track);
    if (!target) target = addTrack("midi", preset ?? DEFAULT_ROOM_VOICE);
    else if (preset && target.instrument?.preset !== preset) {
      const instrument = instrumentFromPreset(preset);
      const sample = target.instrument?.sample ?? s.sources.find((source) => source.kind !== "video")?.id;
      change(editTrack(s, target.id, { instrument: usesSample(instrument) && sample ? { ...instrument, sample } : instrument }), "Room instrument preset");
    }
    roomTrackRef.current = target.id;
    if (target.id !== roomTrackId) setRoomTrackId(target.id);
    return target.id;
  }

  function roomNote(pitch: number, on: boolean, source: string) {
    if (on && !activeRef.current) return;
    noteEvent({ pitch, on, velocity: on ? 0.82 : 0 }, on ? roomInstrumentTrack() : undefined, source);
  }

  function changeRoomSample(sample: string) {
    const id = roomInstrumentTrack();
    const s = current.current;
    const instrument = s.tracks.find((t) => t.id === id)?.instrument;
    if (instrument && usesSample(instrument) && (!sample || s.sources.some((source) => source.id === sample && source.kind !== "video"))) {
      change(editTrack(s, id, { instrument: { ...instrument, sample: sample || undefined } }), "Room instrument sample");
    }
  }

  function editRoomGear(id: string, edit: RoomGearEdit) {
    const label = { gain: "Room channel gain", mute: "Room channel mute", solo: "Room channel solo",
      insert: "Add room processor", bypass: "Bypass room processor", parameter: "Adjust room processor" };
    change(applyRoomGearEdit(current.current, id, edit, newId), label[edit.kind]);
  }

  function recordRoomInstrument() {
    if (take.current) stopRecording();
    else if (!startingTake.current) void startRecording(roomInstrumentTrack());
  }
  async function connectMidi(target: "workstation" | "room" = "workstation") {
    setError("");
    try {
      if (!midiIn.current) midiIn.current = new MidiInput();
      const names = await midiIn.current.open();
      roomMidi.current = target === "room";
      midiIn.current.listener = (e) => handlers.current.note(e);
      midiIn.current.control = (e) => { if (activeRef.current) handlers.current.control(e); };
      midiIn.current.expression = (e) => handlers.current.expression(e);
      setMidiNote(names.length ? "Connected: " + names.join(", ") : "MIDI is on. Plug in a keyboard; it connects automatically.");
    } catch (e) {
      setMidiNote("");
      setError(message(e));
    }
  }

  /** Starts or cancels MIDI learn for a control; connects MIDI first if needed. */
  function learnControl(target: { strip: string; param: string } | null) {
    learnRef.current = target;
    setLearning(target);
    if (target && !midiIn.current?.ready && !midiSupport()) void connectMidi();
  }

  /** A controller knob moved: learn it, or drive the controls it is mapped to. */
  /** Per-note expression from a controller: moves the held notes on that channel and records it while recording. */
  function expressionEvent(e: ExpressionEvent) {
    if (!activeRef.current) return;
    for (const [key, h] of held.current) {
      if (!key.startsWith("midi:") || h.channel !== e.channel || (e.pitch !== undefined && e.pitch !== h.pitch)) continue;
      h.voice?.express?.(e.kind, e.value);
    }
    const player = transport.current;
    if (take.current?.capture && player?.playing) take.current.capture.expression(e, player.cursor);
  }

  function controlEvent(e: ControlEvent) {
    const s = current.current;
    const target = learnRef.current;
    if (target) {
      learnRef.current = null;
      setLearning(null);
      change(learnMapping(s, { id: newId(), channel: e.channel, cc: e.cc, ...target }), "MIDI learn");
      return;
    }
    let next = s;
    const live: [string, string, number][] = [];
    const rolling = !!transport.current?.playing;
    for (const m of mappingsFor(s, e.channel, e.cc)) {
      const v = ccToValue(next, m, e.value);
      if (v === null) continue;
      const mode = stripOf(s, m.strip)?.automationMode;
      // During playback a strip in Touch, Latch or Write records the controller like a held fader.
      if (rolling && (mode === "touch" || mode === "latch" || mode === "write")) {
        // A mute button on a controller is a switch: it records until the transport stops.
        if (m.param === "mute") control(m.strip, m.param, v, "switch");
        else live.push([m.strip, m.param, v]);
      }
      else next = setControl(next, m.strip, m.param, v);
    }
    if (next !== s) {
      // A run of knob moves is one undo step, filed once the knob rests.
      preview(next, "MIDI control");
      window.clearTimeout(controlCommit.current);
      controlCommit.current = window.setTimeout(() => commit(), 400);
    }
    for (const [strip, param, v] of live) {
      control(strip, param, v, "move");
      // A controller has no release; the pass lets go once it has rested (Touch only ends there).
      const key = strip + "\n" + param;
      window.clearTimeout(controlRest.current.get(key));
      controlRest.current.set(key, window.setTimeout(() => {
        controlRest.current.delete(key);
        if (passes.current.has(key)) control(strip, param, v, "end");
      }, CONTROL_REST_MS));
    }
  }

  /* ---------------- Time and pitch ---------------- */

  function stretchClip(speed: number, semitones: number, clipId?: string) {
    const s0 = current.current;
    const owner = clipId ? s0.tracks.find((t) => t.clips.some((x) => x.id === clipId)) : s0.tracks.find((t) => t.id === sel.current.track);
    const c = owner?.clips.find((x) => (clipId ? x.id === clipId : sel.current.clips.includes(x.id)) && !isMidi(x));
    const src = c && s0.sources.find((x) => x.id === c.sourceId);
    if (!c || !src) return;
    const root = (src.origin && s0.sources.find((x) => x.id === src.origin!.from)) || src;
    void task("Rendering time and pitch…", async (player) => {
      let target = root;
      if (Math.abs(speed - 1) > 1e-4 || Math.abs(semitones) > 1e-4) {
        target =
          s0.sources.find((x) => x.origin && !x.origin.warp && x.origin.from === root.id && Math.abs(x.origin.speed - speed) < 1e-4 && Math.abs(x.origin.semitones - semitones) < 1e-4) ??
          root;
        if (target === root) {
          const audio = bank.current.get(root.id);
          if (!audio) throw new Error("The original audio for " + root.name + " is not loaded.");
          // Let the busy note paint before the render ties up the page.
          await new Promise((r) => setTimeout(r, 30));
          const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
          const out = stretchAudio(channels, audio.sampleRate, { speed, semitones });
          const buffer = player.context.createBuffer(out.length, out[0].length, audio.sampleRate);
          out.forEach((d, i) => buffer.getChannelData(i).set(d));
          const label = [Math.abs(speed - 1) > 1e-4 ? Math.round(speed * 1000) / 10 + "%" : "", Math.abs(semitones) > 1e-4 ? (semitones > 0 ? "+" : "") + semitones.toFixed(1) + " st" : ""].filter(Boolean).join(", ");
          target = { id: newId(), name: `${root.name} (${label})`, duration: buffer.duration, origin: { from: root.id, speed, semitones } };
          bank.current.set(target.id, buffer);
          assets.current.set(target.id, encodeWav(out, audio.sampleRate, 24));
        }
      }
      if (!mounted.current) return;
      const s = current.current;
      const now = s.tracks.flatMap((t) => t.clips).find((x) => x.id === c.id);
      if (!now) return;
      // Map the clip's window back to the original, then forward into the new render.
      const k = 1 / (target.origin?.speed ?? 1);
      const a = toRoot(src, now.offset) * k;
      const b = toRoot(src, now.offset + now.length) * k;
      const scale = (b - a) / Math.max(1e-6, now.length);
      const sources = s.sources.some((x) => x.id === target.id) ? s.sources : [...s.sources, target];
      const next = mapTrack({ ...s, sources }, owner!.id, (t) => ({
        ...t,
        clips: t.clips.map((x) =>
          x.id === c.id
            ? {
                ...x,
                sourceId: target.id,
                offset: Math.min(target.duration - 0.01, a),
                length: Math.max(0.01, Math.min(target.duration - a, b - a)),
                fadeIn: x.fadeIn * scale,
                fadeOut: x.fadeOut * scale,
                ...(x.envelope ? { envelope: x.envelope.map((p) => ({ ...p, time: Math.max(0, a + (p.time - x.offset) * scale) })) } : {}),
              }
            : x,
        ),
      }));
      change(next, "Time and pitch");
    });
  }

  /**
   * Warps the selected clip: renders its window of the original audio with
   * each marker's moment moved to its new place, or goes back to the original
   * when `warp` is null. Pitch shifts from Time and pitch are kept.
   */
  function warpClip(warp: Warp | null) {
    const s0 = current.current;
    const owner = s0.tracks.find((t) => t.id === sel.current.track);
    const c = owner?.clips.find((x) => sel.current.clips.includes(x.id) && !isMidi(x));
    const src = c && s0.sources.find((x) => x.id === c.sourceId);
    if (!owner || !c || !src) return;
    const root = (src.origin && s0.sources.find((x) => x.id === src.origin!.from)) || src;
    const semitones = src.origin?.semitones ?? 0;
    void task(warp ? "Rendering warp…" : "Removing warp…", async (player) => {
      let target = root;
      let offset: number, length: number;
      if (warp) {
        const audio = bank.current.get(root.id);
        if (!audio) throw new Error("The original audio for " + root.name + " is not loaded.");
        await new Promise((r) => setTimeout(r, 30));
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        const out = warpAudio(channels, audio.sampleRate, warpAnchors(warp), semitones);
        const buffer = player.context.createBuffer(out.length, out[0].length, audio.sampleRate);
        out.forEach((d, i) => buffer.getChannelData(i).set(d));
        target = { id: newId(), name: root.name + " (warped)", duration: buffer.duration, origin: { from: root.id, speed: 1, semitones, warp } };
        bank.current.set(target.id, buffer);
        assets.current.set(target.id, encodeWav(out, audio.sampleRate, 24));
        offset = 0;
        length = Math.min(buffer.duration, warpLength(warp));
      } else {
        offset = toRoot(src, c.offset);
        length = toRoot(src, c.offset + c.length) - offset;
      }
      if (!mounted.current) return;
      const s = current.current;
      const now = s.tracks.flatMap((t) => t.clips).find((x) => x.id === c.id);
      if (!now) return;
      const scale = length / Math.max(1e-6, now.length);
      const sources = s.sources.some((x) => x.id === target.id) ? s.sources : [...s.sources, target];
      const next = mapTrack({ ...s, sources }, owner.id, (t) => ({
        ...t,
        clips: t.clips.map((x) => {
          if (x.id !== c.id) return x;
          const y = { ...x, sourceId: target.id, offset, length, fadeIn: Math.min(length, x.fadeIn * scale), fadeOut: Math.min(length, x.fadeOut * scale) };
          if (x.envelope) y.envelope = x.envelope.map((p) => ({ ...p, time: Math.max(0, offset + (p.time - x.offset) * scale) }));
          return y;
        }),
      }));
      change(next, warp ? "Warp" : "Remove warp");
    });
  }

  /**
   * Runs a clip script over the selected clip's audio and points the clip at
   * the result, or goes back to the audio before the script when `code` is
   * null. Resolves to an error message, or "" when it worked.
   */
  async function scriptClip(name: string, code: string | null): Promise<string> {
    const s0 = current.current;
    const owner = s0.tracks.find((t) => t.id === sel.current.track);
    const c = owner?.clips.find((x) => sel.current.clips.includes(x.id) && !isMidi(x));
    const src = c && s0.sources.find((x) => x.id === c.sourceId);
    if (!owner || !c || !src) return "Select an audio clip first.";
    let failure = "";
    await task(code === null ? "Removing script…" : "Running script…", async (player) => {
      let target: Source;
      if (code !== null) {
        const audio = bank.current.get(src.id);
        if (!audio) throw new Error("The audio for " + src.name + " is not loaded.");
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        let out: Float32Array[];
        try {
          out = await runScriptInWorker(code, { channels, rate: audio.sampleRate, beat: beatSecondsAt(s0, c.start) });
        } catch (e) {
          failure = message(e);
          return;
        }
        const buffer = player.context.createBuffer(out.length, out[0].length, audio.sampleRate);
        out.forEach((d, i) => buffer.getChannelData(i).set(d));
        const base = src.script ? (s0.sources.find((x) => x.id === src.script!.from)?.name ?? src.name) : src.name;
        target = { id: newId(), name: `${base} (${name || "script"})`, duration: buffer.duration, script: { from: src.id, name: name || "Script", code } };
        bank.current.set(target.id, buffer);
        assets.current.set(target.id, encodeWav(out, audio.sampleRate, 24));
      } else {
        const back = src.script && s0.sources.find((x) => x.id === src.script!.from);
        if (!back) return;
        target = back;
      }
      if (!mounted.current) return;
      const s = current.current;
      const now = s.tracks.flatMap((t) => t.clips).find((x) => x.id === c.id);
      if (!now) return;
      // A script that changes the length scales the clip's window with it.
      const k = target.duration / Math.max(1e-6, src.duration);
      const offset = Math.min(target.duration - 0.01, now.offset * k);
      const length = Math.max(0.01, Math.min(target.duration - offset, now.length * k));
      const sources = s.sources.some((x) => x.id === target.id) ? s.sources : [...s.sources, target];
      const next = mapTrack({ ...s, sources }, owner.id, (t) => ({
        ...t,
        clips: t.clips.map((x) => {
          if (x.id !== c.id) return x;
          const y = { ...x, sourceId: target.id, offset, length, fadeIn: Math.min(length, x.fadeIn * k), fadeOut: Math.min(length, x.fadeOut * k) };
          if (x.envelope) y.envelope = x.envelope.map((p) => ({ ...p, time: p.time * k }));
          return y;
        }),
      }));
      change(next, code === null ? "Remove script" : "Run script");
    });
    return failure;
  }

  /* ---------------- Restoration ---------------- */

  /**
   * Renders the repair chain over every selected audio clip, each from the
   * audio under its own restoration, and points the clips at the results; with
   * `steps` null the clips go back to that audio. Resolves to an error message
   * ("" when it worked) and what the chain did.
   */
  /* ---------------- Editing tools: slice and stamp, scrub, groups, stretch, freeze ---------------- */

  const channelsOf = (sourceId: string) => {
    const b = bank.current.get(sourceId);
    return b ? { channels: Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i)), rate: b.sampleRate } : undefined;
  };
  function applyTool(trackId: string, clipId: string | null, time: number) {
    const s = current.current;
    if (tool === "slice") {
      const ids = clipId ? [clipId] : clipsAt(s, [trackId], time);
      const { session: next, created } = splitClips(s, ids, time, newId);
      if (!created.length) return;
      // Fresh cut edges get a few milliseconds of fade so slices don't click.
      change(declick(next, [...ids, ...created]), "Slice");
      select(trackId, created);
    } else if (tool === "stamp") {
      const ids = sel.current.clips.length ? sel.current.clips : clipId ? [clipId] : [];
      const { session: next, created } = stampClips(s, ids, time, newId);
      if (!created.length) return;
      change(next, "Stamp copies");
    }
  }
  function startScrub() {
    const player = transport.current;
    if (!player || scrubbing.current) return;
    void player.context.resume();
    const state: { timer: number; node: AudioBufferSourceNode | null } = { timer: 0, node: null };
    scrubbing.current = state;
    const beat = () => {
      if (scrubbing.current !== state) return;
      const h = hoverAt.current;
      const ctx = player.context;
      if (h) {
        // Retriggers playback from the pointer; lower in the row repeats faster (1 s to 0.1 ms).
        const period = scrubPeriod(h.depth);
        const total = Math.max(0.06, Math.min(1, period));
        const mix = scrubMix(current.current, channelsOf, h.time, Math.max(period, 0.06), ctx.sampleRate);
        const out = retrigger(mix, ctx.sampleRate, period, total);
        const buffer = ctx.createBuffer(2, out[0].length, ctx.sampleRate);
        out.forEach((d, i) => buffer.getChannelData(i).set(d));
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(player.monitor);
        node.start();
        state.node = node;
        state.timer = window.setTimeout(beat, total * 1000 - 5);
      } else state.timer = window.setTimeout(beat, 50);
    };
    beat();
  }
  function stopScrub() {
    const state = scrubbing.current;
    if (!state) return;
    scrubbing.current = null;
    window.clearTimeout(state.timer);
    try {
      state.node?.stop();
    } catch {
      /* already ended */
    }
  }
  function stretchTo(clipId: string, length: number) {
    const s = current.current;
    const found = s.tracks.flatMap((t) => t.clips).find((x) => x.id === clipId);
    const src = found && s.sources.find((x) => x.id === found.sourceId);
    if (!found || !src) return;
    const now = src.origin && !src.origin.warp ? src.origin : { speed: 1, semitones: 0 };
    stretchClip(stretchSpeed(now.speed, found.length, length), now.semitones, clipId);
  }
  /** The unprocessed audio under a clip whose source is a same-length render, for the faint overlay. */
  function originalOf(c: Clip) {
    const src = current.current.sources.find((x) => x.id === c.sourceId);
    const from = src?.repair?.from ?? src?.plugins?.from ?? src?.script?.from;
    const buf = from ? bank.current.get(from) : undefined;
    return buf && src && Math.abs(buf.duration - src.duration) < 0.05 ? buf : undefined;
  }
  function makeSource(channels: Float32Array[], rate: number, name: string, extra: Partial<Source> = {}): { source: Source; buffer: AudioBuffer } | null {
    const player = transport.current;
    if (!player || !channels[0]?.length) return null;
    const buffer = player.context.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((d, i) => buffer.getChannelData(i).set(d));
    const source: Source = { id: newId(), name, duration: buffer.duration, ...extra };
    bank.current.set(source.id, buffer);
    assets.current.set(source.id, encodeWav(channels, rate, 24));
    return { source, buffer };
  }
  function addAudio(channels: Float32Array[], rate: number, name: string, at: number, trackId?: string, extra?: Partial<Source>) {
    const made = makeSource(channels, rate, name, extra);
    if (made) placeSource(made.source, made.buffer, null, at, trackId);
  }
  function replaceAudio(items: { clipId: string; channels: Float32Array[]; rate: number; name: string }[], label: string) {
    let s = current.current;
    const fresh: Source[] = [];
    const swap = new Map<string, string>();
    for (const it of items) {
      const made = makeSource(it.channels, it.rate, it.name);
      if (!made) continue;
      fresh.push(made.source);
      swap.set(it.clipId, made.source.id);
    }
    if (!fresh.length) return;
    s = {
      ...s,
      sources: [...s.sources, ...fresh],
      tracks: s.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (swap.has(c.id) ? bakedClip(c, swap.get(c.id)!) : c)) })),
    };
    change(s, label);
  }
  function addField(tracks: { name: string; channels: Float32Array[]; rate: number; at: number; info: Source["field"] }[], timecodeStart?: number) {
    let s = current.current;
    for (const item of tracks) {
      const made = makeSource(item.channels, item.rate, item.name, item.info ? { field: item.info } : {});
      if (!made) continue;
      const t = newTrack(newId(), item.name, s.tracks.length);
      t.clips = [newClip(newId(), made.source, item.at)];
      s = { ...s, sources: [...s.sources, made.source], tracks: [...s.tracks, t] };
    }
    if (timecodeStart !== undefined && !s.timecode) s = { ...s, timecode: { fps: tracks.find((x) => x.info?.fps)?.info?.fps ?? 25, drop: false, start: timecodeStart } };
    if (s !== current.current) change(s, "Import field recordings");
  }
  async function freezeTrack(trackId: string) {
    const s0 = current.current;
    const t = s0.tracks.find((x) => x.id === trackId);
    if (!t || !t.clips.length) return;
    await task("Freezing " + t.name + "…", async (player) => {
      const rate = player.context.sampleRate;
      const plain = freezeRenderTrack(t);
      const from = freezeStart(plain);
      const to = Math.max(...plain.clips.map((c) => c.start + c.length));
      const rendered = await renderSession({ ...s0, tracks: s0.tracks.map((x) => (x.id === t.id ? plain : { ...x, solo: false })) }, bank.current, {
        from,
        to,
        tail: Math.max(0.5, releaseTail(s0)),
        sampleRate: rate,
        only: new Set([t.id]),
        bypassMaster: true,
      });
      if (!mounted.current) return;
      const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
      const source: Source = { id: newId(), name: t.name + " (frozen)", duration: rendered.duration };
      bank.current.set(source.id, rendered);
      assets.current.set(source.id, encodeWav(channels, rate, 24));
      const s = current.current;
      const now = s.tracks.find((x) => x.id === trackId);
      if (!now) return;
      const next = { ...s, sources: [...s.sources, source] };
      change(editTrack(next, trackId, { freeze: { sourceId: source.id, key: freezeKey(s, now), start: from } }), "Freeze track");
    });
  }

  async function repairClips(steps: RepairStep[] | null, progress: (done: number, label: string) => void): Promise<{ error: string; report: RepairReport }> {
    const s0 = current.current;
    const owner = s0.tracks.find((t) => t.id === sel.current.track);
    const clips = owner?.clips.filter((x) => sel.current.clips.includes(x.id) && !isMidi(x)) ?? [];
    if (!owner || !clips.length) return { error: "Select an audio clip first.", report: [] };
    let failure = "";
    let report: RepairReport = [];
    await task(steps ? "Restoring…" : "Removing restoration…", async (player) => {
      // One render per original audio, shared by clips that play the same audio.
      const made = new Map<string, Source>();
      for (const [n, c] of clips.entries()) {
        const src = s0.sources.find((x) => x.id === c.sourceId);
        if (!src) continue;
        const root = (src.repair && s0.sources.find((x) => x.id === src.repair!.from)) || src;
        if (!steps) {
          if (src.repair) made.set(c.id, root);
          continue;
        }
        const reuse = [...made.values()].find((x) => x.repair?.from === root.id);
        if (reuse) {
          made.set(c.id, reuse);
          continue;
        }
        const audio = bank.current.get(root.id);
        if (!audio) throw new Error("The audio for " + root.name + " is not loaded.");
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        let out: { channels: Float32Array[]; report: RepairReport };
        try {
          out = await repairInWorker({ channels, rate: audio.sampleRate }, steps, (done, label) =>
            progress((n + done) / clips.length, clips.length > 1 ? `Clip ${n + 1} of ${clips.length}: ${label}` : label));
        } catch (e) {
          failure = message(e);
          return;
        }
        report = out.report;
        const buffer = player.context.createBuffer(out.channels.length, out.channels[0].length, audio.sampleRate);
        out.channels.forEach((d, i) => buffer.getChannelData(i).set(d));
        const target: Source = { id: newId(), name: root.name + " (restored)", duration: buffer.duration, repair: { from: root.id, steps } };
        bank.current.set(target.id, buffer);
        assets.current.set(target.id, encodeWav(out.channels, audio.sampleRate, 24));
        made.set(c.id, target);
      }
      if (!mounted.current || !made.size) return;
      const s = current.current;
      const fresh = [...new Set(made.values())].filter((x) => !s.sources.some((y) => y.id === x.id));
      const next = mapTrack({ ...s, sources: [...s.sources, ...fresh] }, owner.id, (t) => ({
        ...t,
        clips: t.clips.map((x) => (made.has(x.id) ? { ...x, sourceId: made.get(x.id)!.id } : x)),
      }));
      change(next, steps ? "Restore audio" : "Remove restoration");
    });
    return { error: failure, report };
  }

  /** Plays audio straight to the monitor output, outside the mix (null stops it). */
  function audition(channels: Float32Array[] | null, rate: number) {
    try {
      auditionNode.current?.stop();
    } catch {
      /* already stopped */
    }
    auditionNode.current = null;
    const player = transport.current;
    if (!channels || !player || !channels[0]?.length) return;
    const buffer = player.context.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((d, i) => buffer.getChannelData(i).set(d));
    const node = player.context.createBufferSource();
    node.buffer = buffer;
    node.connect(player.monitor);
    node.onended = () => {
      node.disconnect();
      if (auditionNode.current === node) auditionNode.current = null;
    };
    void player.context.resume();
    node.start();
    auditionNode.current = node;
  }

  /** Puts rendered audio on a new track at the playhead. */
  function placeAudio(channels: Float32Array[], name: string) {
    const player = transport.current;
    if (!player || !channels[0]?.length) return;
    const rate = player.context.sampleRate;
    const buffer = player.context.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((d, i) => buffer.getChannelData(i).set(d));
    const source: Source = { id: newId(), name, duration: buffer.duration };
    bank.current.set(source.id, buffer);
    assets.current.set(source.id, encodeWav(channels, rate, 24));
    const s = current.current;
    const t = newTrack(newId(), name, s.tracks.length);
    const c = newClip(newId(), source, player.cursor);
    c.name = name;
    t.clips = [c];
    change({ ...s, sources: [...s.sources, source], tracks: [...s.tracks, t] }, "Add " + name.toLowerCase());
    select(t.id, [c.id]);
  }

  function placeSfx(sounds: { spec: SfxSpec; channels: Float32Array[] }[], replace: boolean) {
    const player = transport.current;
    if (!player || !sounds.length) return;
    const rate = player.context.sampleRate;
    const make = ({ spec, channels }: (typeof sounds)[number]) => {
      const buffer = player.context.createBuffer(channels.length, channels[0].length, rate);
      channels.forEach((d, i) => buffer.getChannelData(i).set(d));
      const source: Source = { id: newId(), name: SFX_RECIPES[spec.recipe].label + " " + spec.seed, duration: buffer.duration, sfx: spec };
      bank.current.set(source.id, buffer);
      assets.current.set(source.id, encodeWav(channels, rate, 24));
      return source;
    };
    const s = current.current;
    if (replace) {
      const owner = s.tracks.find((t) => t.id === sel.current.track);
      const c = owner?.clips.find((x) => sel.current.clips.includes(x.id) && !isMidi(x) && s.sources.find((y) => y.id === x.sourceId)?.sfx);
      if (!owner || !c) return;
      const source = make(sounds[0]);
      const next = mapTrack({ ...s, sources: [...s.sources, source] }, owner.id, (t) => ({
        ...t,
        clips: t.clips.map((x) => (x.id === c.id ? { ...x, sourceId: source.id, offset: 0, length: source.duration, name: source.name, fadeIn: Math.min(x.fadeIn, source.duration / 2), fadeOut: Math.min(x.fadeOut, source.duration / 2) } : x)),
      }));
      change(next, "Update sound");
      return;
    }
    const at = player.cursor;
    const sources = sounds.map(make);
    const t = newTrack(newId(), sounds.length > 1 ? SFX_RECIPES[sounds[0].spec.recipe].label + " takes" : sources[0].name, s.tracks.length);
    let place = at;
    t.clips = sources.map((src) => {
      const c = newClip(newId(), src, place);
      c.name = src.name;
      // Takes sit a beat apart so each can be heard on its own.
      place += src.duration + beatSeconds(s);
      return c;
    });
    change({ ...s, sources: [...s.sources, ...sources], tracks: [...s.tracks, t] }, sounds.length > 1 ? "Add sound variations" : "Add sound");
    select(t.id, t.clips.map((c) => c.id));
  }

  /* ---------------- Plugins (desktop app) ---------------- */

  /**
   * Renders the selected audio clip through a plugin chain and points the clip
   * at the result, or goes back to the audio before the plugins when `chain`
   * is null. A clip that already went through plugins is rendered again from
   * the audio (or the notes) underneath, so chains never stack. Resolves to an
   * error message, or "" when it worked.
   */
  async function pluginClip(chain: PluginSlot[] | null): Promise<string> {
    const s0 = current.current;
    const owner = s0.tracks.find((t) => t.id === sel.current.track);
    const c = owner?.clips.find((x) => sel.current.clips.includes(x.id) && !isMidi(x));
    const src = c && s0.sources.find((x) => x.id === c.sourceId);
    if (!owner || !c || !src) return "Select an audio clip first.";
    let failure = "";
    await task(chain ? "Rendering plugins…" : "Removing plugins…", async (player) => {
      let target: Source;
      const base = src.plugins?.from !== undefined ? s0.sources.find((x) => x.id === src.plugins!.from) : src.plugins ? undefined : src;
      if (chain) {
        let bytes: ArrayBuffer;
        try {
          if (src.plugins?.midi) {
            const m = src.plugins.midi;
            bytes = await renderChain(chain, { sampleRate: player.context.sampleRate, length: m.length, bpm: m.bpm, notes: m.notes });
          } else {
            if (!base) throw new Error("The audio under these plugins is missing.");
            const audio = bank.current.get(base.id);
            if (!audio) throw new Error("The audio for " + base.name + " is not loaded.");
            const wav = assets.current.get(base.id) ?? encodeWav(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)), audio.sampleRate, 24);
            bytes = await renderChain(chain, { wav, sampleRate: audio.sampleRate, bpm: tempoAt(s0, c.start) });
          }
        } catch (e) {
          failure = message(e);
          return;
        }
        const buffer = await player.context.decodeAudioData(bytes.slice(0));
        const name = src.plugins ? src.name.replace(/ \([^()]*\)$/, "") : src.name;
        target = { id: newId(), name: `${name} (${chainLabel(chain)})`, duration: buffer.duration, plugins: { ...(src.plugins?.midi ? { midi: src.plugins.midi } : { from: base!.id }), chain } };
        bank.current.set(target.id, buffer);
        assets.current.set(target.id, new Blob([bytes], { type: "audio/wav" }));
      } else {
        if (!base) return;
        target = base;
      }
      if (!mounted.current) return;
      const s = current.current;
      const now = s.tracks.flatMap((t) => t.clips).find((x) => x.id === c.id);
      if (!now) return;
      // Plugins keep time, so the clip's window stays where it was (a tail may follow it).
      const offset = Math.min(Math.max(0, target.duration - 0.01), now.offset);
      const length = Math.max(0.01, Math.min(target.duration - offset, now.length));
      const sources = s.sources.some((x) => x.id === target.id) ? s.sources : [...s.sources, target];
      const next = mapTrack({ ...s, sources }, owner.id, (t) => ({
        ...t,
        clips: t.clips.map((x) => (x.id === c.id ? { ...x, sourceId: target.id, offset, length } : x)),
      }));
      change(next, chain ? "Plugins" : "Remove plugins");
    });
    return failure;
  }

  /**
   * Plays the selected MIDI clip's notes through an instrument plugin (and any
   * effects after it) into audio on a new track under the MIDI track, and mutes
   * the MIDI clip. Resolves to an error message, or "" when it worked.
   */
  async function renderInstrument(chain: PluginSlot[]): Promise<string> {
    const s0 = current.current;
    const owner = s0.tracks.find((t) => t.id === sel.current.track);
    const c = owner?.clips.find((x) => sel.current.clips.includes(x.id) && isMidi(x));
    if (!owner || !c) return "Select a MIDI clip first.";
    const notes = playedClipNotes(s0, owner, c).slice(0, MAX_RENDER_NOTES);
    if (!notes.length) return "This clip has no notes to play.";
    let failure = "";
    await task("Rendering instrument…", async (player) => {
      const midi = { notes, length: c.length, bpm: tempoAt(s0, c.start) };
      let bytes: ArrayBuffer;
      try {
        bytes = await renderChain(chain, { sampleRate: player.context.sampleRate, ...midi });
      } catch (e) {
        failure = message(e);
        return;
      }
      const buffer = await player.context.decodeAudioData(bytes.slice(0));
      if (!mounted.current) return;
      const source: Source = { id: newId(), name: `${c.name || owner.name} (${chainLabel(chain)})`, duration: buffer.duration, plugins: { chain, midi } };
      bank.current.set(source.id, buffer);
      assets.current.set(source.id, new Blob([bytes], { type: "audio/wav" }));
      const s = current.current;
      const index = s.tracks.findIndex((x) => x.id === owner.id);
      if (index < 0) return;
      const printed = newTrack(newId(), source.name, s.tracks.length, "audio");
      printed.color = owner.color;
      printed.clips = [newClip(newId(), source, c.start)];
      const tracks = s.tracks.map((t) => (t.id === owner.id ? { ...t, clips: t.clips.map((x) => (x.id === c.id ? { ...x, mute: true } : x)) } : t));
      tracks.splice(index + 1, 0, printed);
      change({ ...s, sources: [...s.sources, source], tracks }, "Render instrument plugin");
      select(printed.id, [printed.clips[0].id]);
    });
    return failure;
  }

  /* ---------------- Import ---------------- */

  async function task(label: string, fn: (player: Transport) => Promise<void>) {
    const player = transport.current;
    if (!player || locked.current) return;
    locked.current = true;
    rendering.current = current.current;
    setBusy(label);
    setError("");
    try {
      await fn(player);
    } catch (e) {
      if (mounted.current) setError(message(e));
    } finally {
      rendering.current = null;
      releaseMedia();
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

  async function importSources(
    items: { name: string; type?: string; knownAudio?: boolean; library?: string; trim?: readonly [number, number]; read: () => Promise<Blob> }[],
    at?: number,
    trackId?: string,
  ) {
    await task("Importing…", async (player) => {
      let place = at ?? player.cursor;
      for (const item of items) {
        try {
          if (midiName.test(item.name)) {
            const parsed = parseMidiFile(await (await item.read()).arrayBuffer());
            if (!parsed.tracks.length) throw new Error("The MIDI file has no notes.");
            if (transport.current !== player || !mounted.current) return;
            const base = item.name.replace(/\.[^.]+$/, "");
            const { session: next, created } = importMidi(current.current, parsed, place, base, newId, (drums) => instrumentFromPreset(drums ? "Drum kit" : "Soft keys"));
            change(next, "Import MIDI");
            select(created[0].id, created[0].clips.map((c) => c.id));
            continue;
          }
          if (!item.knownAudio && isVideoFile(item)) {
            await importVideo(item.name, await item.read(), player);
            continue;
          }
          const blob = await item.read(),
            buffer = await player.context.decodeAudioData(await blob.arrayBuffer());
          if (transport.current !== player || !mounted.current) return;
          placeSource({ id: newId(), name: item.name, duration: buffer.duration, ...(item.library ? { library: item.library } : {}) }, buffer, blob, place, trackId, item.trim);
          if (trackId) place += buffer.duration;
        } catch (e) {
          throw new Error(item.name + " · " + message(e));
        }
      }
    });
  }
  /** Adds a film to score against. Its soundtrack, if the browser can decode it, lands on a new audio track. */
  async function importVideo(name: string, blob: Blob, player: Transport) {
    const url = URL.createObjectURL(blob);
    let duration = 0;
    try {
      duration = await new Promise<number>((resolve, reject) => {
        const probe = document.createElement("video");
        probe.preload = "metadata";
        probe.muted = true;
        probe.onloadedmetadata = () => resolve(probe.duration);
        probe.onerror = () => reject(new Error("This browser cannot play " + name + "."));
        probe.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Could not read the length of " + name + ".");
    let soundtrack: AudioBuffer | null = null;
    try {
      soundtrack = await player.context.decodeAudioData(await blob.arrayBuffer());
    } catch {
      soundtrack = null; // silent film, or a codec the browser cannot decode as audio
    }
    if (transport.current !== player || !mounted.current) return;
    const id = newId();
    assets.current.set(id, blob);
    const s = current.current;
    let next: Session = { ...s, sources: [...s.sources, { id, name, duration, kind: "video" }], video: { sourceId: id, start: s.video?.start ?? 0 } };
    if (soundtrack) {
      const audioId = newId();
      bank.current.set(audioId, soundtrack);
      assets.current.set(audioId, encodeWav(Array.from({ length: soundtrack.numberOfChannels }, (_, i) => soundtrack!.getChannelData(i)), soundtrack.sampleRate, 24));
      const source: Source = { id: audioId, name: name.replace(/\.[^.]+$/, "") + " (audio)", duration: soundtrack.duration };
      const t = newTrack(newId(), source.name, next.tracks.length);
      const c = newClip(newId(), source, next.video!.start);
      t.clips = [c];
      next = { ...next, sources: [...next.sources, source], tracks: [...next.tracks, t] };
    }
    change(next, "Import video");
  }
  function removeVideo() {
    const s = current.current;
    if (!s.video) return;
    const { video: _gone, ...rest } = s;
    void _gone;
    change(rest, "Remove video");
  }

  async function readLibrary(path: string): Promise<Blob> {
    const response = await fetch(await mediaStreamUrl(path), { credentials: "include" });
    if (!response.ok) throw new Error("Library returned HTTP " + response.status);
    return response.blob();
  }
  function addLibrary(path: string, trim?: readonly [number, number], at?: number, trackId?: string) {
    if (!path) return;
    void importSources([{ name: path.split(/[\\/]/).pop() || path, library: path, trim, read: () => readLibrary(path) }], at, trackId);
  }
  /** Hears the beat in a clip and makes it the project tempo (one undo step). */
  function tempoFromClip(clipId: string) {
    const s = current.current;
    const clip = s.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
    const buffer = clip && bank.current.get(clip.sourceId);
    if (!clip || !buffer) {
      setError("This clip's audio is not loaded yet.");
      return;
    }
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const from = Math.floor(clip.offset * buffer.sampleRate);
    const to = Math.min(buffer.length, Math.ceil((clip.offset + clip.length) * buffer.sampleRate));
    const found = trackBeats(mono(channels).subarray(from, to), buffer.sampleRate);
    if (!found) {
      setError("No steady beat was found in " + (clip.name || "this clip") + ".");
      return;
    }
    setError("");
    change({ ...s, tempo: clamp(found.bpm, 20, 300) }, "Tempo from clip");
  }
  /** The audio a clip plays (its trimmed part), as one channel. */
  function clipAudio(clip: Clip): { data: Float32Array; rate: number } | null {
    const buffer = bank.current.get(clip.sourceId);
    if (!buffer) return null;
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const from = Math.floor(clip.offset * buffer.sampleRate);
    const to = Math.min(buffer.length, Math.ceil((clip.offset + clip.length) * buffer.sampleRate));
    const data = mono(channels).subarray(from, to);
    return { data: clip.reverse ? Float32Array.from(data).reverse() : data, rate: buffer.sampleRate };
  }
  /** Writes the notes (or drum hits) heard in a clip onto a new MIDI track under the same time. */
  function clipToMidi(clipId: string, mode: "melody" | "drums") {
    const s = current.current;
    const clip = s.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
    const audio = clip && clipAudio(clip);
    if (!clip || !audio) {
      setError("This clip's audio is not loaded yet.");
      return;
    }
    const notes = mode === "drums" ? drumsToNotes(audio.data, audio.rate) : melodyToNotes(audio.data, audio.rate);
    if (!notes.length) {
      setError(mode === "drums" ? "No drum hits were heard in this clip." : "No clear notes were heard. Melody works on one note at a time, such as a voice or a bass line.");
      return;
    }
    setError("");
    const base = (clip.name || "Clip").replace(/\.[^.]+$/, "");
    const t = newTrack(newId(), base + (mode === "drums" ? " drums" : " notes"), s.tracks.length, "midi");
    t.instrument = instrumentFromPreset(mode === "drums" ? "Drum kit" : "Soft keys");
    const midi = newMidiClip(newId(), clip.start, clip.length, base + " (MIDI)");
    midi.notes = notes.filter((n) => n.time < clip.length);
    t.clips = [midi];
    change({ ...s, tracks: [...s.tracks, t] }, "Convert to MIDI");
    select(t.id, [midi.id]);
  }
  /** Replaces a clip's audio with another Library file, keeping its place and mix settings. */
  function swapSound(clipId: string, path: string) {
    const name = path.split(/[\\/]/).pop() || path;
    void task("Swapping sound…", async (player) => {
      try {
        const blob = await readLibrary(path);
        const buffer = await player.context.decodeAudioData(await blob.arrayBuffer());
        if (transport.current !== player || !mounted.current) return;
        const source: Source = { id: newId(), name, duration: buffer.duration, library: path };
        bank.current.set(source.id, buffer);
        assets.current.set(source.id, blob);
        change(swapClipSource(current.current, clipId, source), "Swap sound");
      } catch (e) {
        throw new Error(name + " · " + message(e));
      }
    });
  }
  // Import once per request using the current editor and layout callbacks.
  const importLibraryRequest = useEffectEvent(addLibrary);
  const importMixRequest = useEffectEvent(({ file, settled, markers }: StudioMixImport) => {
    showView("arrange");
    const at = transport.current?.cursor ?? 0;
    // A DJ recording can use the WebM container even though it contains audio only.
    void importSources([{ name: file.name, knownAudio: true, read: async () => file }], at).then(() => {
      if (!markers?.length || !mounted.current) return;
      const s = current.current;
      const added = markers.map((marker) => ({ id: newId(), time: at + marker.time, name: marker.name.slice(0, 120) }));
      change({ ...s, markers: [...s.markers, ...added].sort((a, b) => a.time - b.time) }, "Add tracklist markers");
    }).finally(settled);
  });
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
    importLibraryRequest(suppliedPath, trim);
  }, [ready, busy, suppliedPath, state, pathname, search, navigate]);
  useEffect(() => {
    if (!mixImport) {
      handledMix.current = undefined;
      return;
    }
    if (!active || !ready || busy || locked.current || handledMix.current === mixImport) return;
    handledMix.current = mixImport;
    importMixRequest(mixImport);
  }, [active, ready, busy, mixImport]);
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

  function chooseInput(deviceId: string) {
    setInputId(deviceId);
    recorder.current?.close(false);
  }

  async function ensureRecorder() {
    const player = transport.current!;
    const input = recorder.current ??= new InputRecorder(player.context, player.monitor);
    if (!input.ready) {
      try {
        await input.open(inputId || undefined);
      } catch (error) {
        if (input === recorder.current) input.close(false);
        throw error;
      }
      const nextInputs = await listInputs();
      if (activeRef.current) setInputs(nextInputs);
    }
    if (input !== recorder.current || !activeRef.current || !input.ready) {
      input.close();
      if (input === recorder.current) recorder.current = null;
      throw new Error("The recording input is inactive.");
    }
    input.monitor(monitoring);
    return input;
  }
  async function startRecording(targetMidiId?: string) {
    const player = transport.current;
    if (!player || take.current || startingTake.current) return;
    startingTake.current = true;
    if (player.playing) stop();
    setError("");
    try {
      await player.context.resume();
      if (transport.current !== player || !activeRef.current) return;
      let s = current.current;
      let audioTrack = targetMidiId ? undefined : s.tracks.find((t) => t.armed && t.kind === "audio");
      let midiTrack = s.tracks.find((t) => t.kind === "midi" && (targetMidiId ? t.id === targetMidiId : t.armed));
      if (targetMidiId && !midiTrack) return;
      if (!audioTrack && !midiTrack) {
        const chosen = s.tracks.find((t) => t.id === sel.current.track && holdsClips(t));
        if (chosen) {
          s = editTrack(s, chosen.id, { armed: true });
          if (chosen.kind === "midi") midiTrack = chosen;
          else audioTrack = chosen;
        } else {
          const t = newTrack(newId(), "Audio " + (s.tracks.filter((x) => x.kind === "audio").length + 1), s.tracks.length);
          t.armed = true;
          s = { ...s, tracks: [...s.tracks, t] };
          audioTrack = t;
        }
        change(s, "Record arm");
      }
      if (audioTrack) {
        const why = recordingSupport();
        if (why) {
          setError(why);
          return;
        }
      }
      const rec = audioTrack ? await ensureRecorder() : null;
      if (midiTrack && !targetMidiId && !midiIn.current?.ready && !midiSupport()) await connectMidi();
      if (transport.current !== player || !activeRef.current) return;
      player.metronome = metronome;
      const punch = current.current.punch?.enabled && audioTrack ? current.current.punch : null;
      // Punch recording starts the pre-roll before the punch range and stops after the post-roll.
      if (punch) seek(Math.max(0, punch.start - punch.preRoll));
      const startCursor = player.cursor;
      rec?.start();
      const captureAt = player.context.currentTime;
      const when = player.play(current.current, countIn, true);
      window.clearTimeout(punchStop.current);
      if (punch) punchStop.current = window.setTimeout(() => stopRef.current(), Math.max(0, (punch.end + punch.postRoll - startCursor + (when - player.context.currentTime)) * 1000));
      take.current = { trackId: audioTrack?.id, midiTrackId: midiTrack?.id, capture: midiTrack ? new NoteCapture() : undefined, startCursor, when, captureAt };
      setRecording(true);
      setPlaying(true);
    } catch (e) {
      if (activeRef.current) setError("Could not start recording. " + message(e));
    } finally {
      startingTake.current = false;
    }
  }
  function stopRecording() {
    const player = transport.current,
      rec = recorder.current,
      info = take.current;
    if (!player || !info) return;
    window.clearTimeout(punchStop.current);
    const buffer = info.trackId && rec ? rec.stop() : null;
    const stopAt = player.cursor;
    player.pause();
    // Fader moves written while the take ran are filed now, not left open for the next playback.
    finishPasses(player.cursor);
    setPlaying(false);
    setRecording(false);
    take.current = null;
    setCursor(player.cursor);
    let s = current.current;
    let selectTrack = "",
      selectClips: string[] = [];
    const loopOn = s.loop.enabled && s.loop.end - s.loop.start > 0.05 ? s.loop : null;
    // MIDI: the captured notes become a clip; loop passes overdub into it.
    if (info.midiTrackId && info.capture) {
      const notes = info.capture.close(stopAt);
      if (notes.length) {
        const from = Math.min(info.startCursor, ...notes.map((n) => n.time));
        const to = Math.max(stopAt, ...notes.map((n) => n.time + n.length), from + 0.05);
        const c = newMidiClip(newId(), from, to - from, "Recorded MIDI");
        c.notes = notes.map((n) => ({ ...n, time: n.time - from })).sort((a, b) => a.time - b.time || a.pitch - b.pitch);
        s = mapTrack(s, info.midiTrackId, (t) => ({ ...t, clips: [...t.clips, c].sort((a, b) => a.start - b.start) }));
        selectTrack = info.midiTrackId;
        selectClips = [c.id];
      }
    }
    if (buffer && rec && info.trackId) {
      // The take began capturing at captureAt; the timeline started at `when`.
      const lead = info.when - info.captureAt + rec.latency();
      const usable = buffer.duration - Math.max(0, lead);
      if (usable > 0.05) {
        const n = s.sources.filter((x) => x.name.startsWith("Take ")).length + 1;
        const source: Source = { id: newId(), name: "Take " + n, duration: buffer.duration };
        const blob = encodeWav(
          Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)),
          buffer.sampleRate,
          24,
        );
        bank.current.set(source.id, buffer);
        assets.current.set(source.id, blob);
        // How long the timeline ran: wall-clock time since `when`, which includes loop passes.
        const ran = Math.max(0.05, player.context.currentTime - info.when);
        const looped = loopOn && info.startCursor < loopOn.end;
        const length = Math.min(usable, looped ? ran : Math.max(0.05, stopAt - info.startCursor));
        const c = { ...newClip(newId(), source, info.startCursor), offset: Math.max(0, lead), length };
        const punch = s.punch?.enabled ? s.punch : null;
        const landed = landRecording({ ...s, sources: [...s.sources, source] }, info.trackId, c, looped ? loopOn : null, newId, (k) => "Take " + k, punch);
        s = landed.session;
        selectTrack = info.trackId;
        selectClips = landed.comp;
      }
    }
    if (s !== current.current) {
      change(s, "Record");
      if (selectTrack) select(selectTrack, selectClips);
    }
  }

  stopRef.current = stopRecording;

  /* ---------------- Export ---------------- */

  function exportMix() {
    const name = sessionFilename(current.current) + ".wav";
    const snapshot = current.current;
    if (rendered?.session === snapshot) {
      downloadUrl(rendered.url, name);
      return;
    }
    void task("Rendering stereo WAV…", async () => {
      const audio = await renderSession(snapshot, bank.current, { tail: releaseTail(snapshot) });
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
      const results = o.stems ? await bounceStems(snapshot, bank.current, o, cover) : [await bounce(snapshot, bank.current, o, undefined, "", cover)];
      if (!mounted.current) return;
      const blob = o.stems ? await zipFiles(results.map((r) => ({ name: r.name, blob: r.blob }))) : results[0].blob;
      const name = o.stems ? sessionFilename(snapshot) + " stems.zip" : results[0].name;
      const url = URL.createObjectURL(blob);
      setLastBounce({ results, url, name, blob });
      setSavedBounce("");
      downloadUrl(url, name);
    });
  }
  function saveBounce(folder: string) {
    const last = lastBounce;
    if (!last) return;
    void task("Saving to the library…", async () => {
      const saved = await saveStudioBounce(last.blob, last.name, folder);
      if (mounted.current) setSavedBounce("Saved to " + saved.path);
    });
  }
  function exportMidi() {
    const s = current.current;
    const t = s.tracks.find((x) => x.id === sel.current.track);
    const c = t?.clips.find((x) => sel.current.clips.includes(x.id) && isMidi(x));
    if (!t || !c) return;
    // Exports what the clip plays: its notes, its step pattern and the track's MIDI effects.
    const notes = playedClipNotes(s, t, c);
    const bytes = writeMidiFile(notes, s.tempo, s.meter, c.name, t.instrument?.type === "drums" ? 9 : 0);
    download(new Blob([bytes], { type: "audio/midi" }), (c.name.replace(/[^\p{L}\p{N} ._-]/gu, "_") || "clip") + ".mid");
  }
  function saveFile(as = false) {
    const project = history.project;
    let blob: Blob;
    try {
      blob = packProject(current.current, assets.current);
    } catch (e) {
      setError(message(e));
      return;
    }
    void task(as ? "Saving a copy…" : "Saving project…", async () => {
      const where = await writeProject(blob, sessionFilename(current.current) + PROJECT_EXTENSION, as ? undefined : project.target);
      if (!mounted.current || !where) return;
      // An Undo during the write may have already switched projects.
      if (where !== "downloaded") {
        project.target = where;
        void rememberRecent(where);
      }
      if (history.project === project) setSaveNote(where === "downloaded" ? "Project file downloaded" : "Saved to " + where.name);
    });
  }
  /** Saves to the signed-in account on the server (over the same project when it came from there). */
  function saveToAccountFile() {
    const project = history.project;
    let blob: Blob;
    try {
      blob = packProject(current.current, assets.current);
    } catch (e) {
      setError(message(e));
      return;
    }
    void task("Saving to " + accountLabel + "…", async () => {
      const where = await saveToAccount(blob, sessionFilename(current.current), project.target?.kind === "account" ? project.target.id : undefined);
      if (!mounted.current) return;
      project.target = where;
      void rememberRecent(where);
      if (history.project === project) setSaveNote("Saved to " + accountLabel + " as " + where.name);
    });
  }
  /** Decodes a project's audio so it can play. */
  async function decodeProject(opened: Session, blobs: Map<string, Blob>, context: AudioContext) {
    const decoded = new Map<string, AudioBuffer>();
    for (const source of opened.sources) {
      const raw = blobs.get(source.id);
      if (source.kind === "video") continue;
      const audio = source.voice ? synthesize(context, source.voice) : await context.decodeAudioData(await raw!.arrayBuffer());
      if (Math.abs(audio.duration - source.duration) > 0.15) throw new Error("Audio duration differs for " + source.name);
      decoded.set(source.id, audio);
    }
    return decoded;
  }
  function openFile(file: Blob, target?: ProjectTarget, after?: () => void) {
    void task("Opening project…", async (player) => {
      const { session: opened, assets: blobs } = await unpackProject(file);
      encodeManifest(opened, opened.sources.map((s) => blobs.get(s.id)?.size ?? 0));
      const decoded = await decodeProject(opened, blobs, player.context);
      if (!mounted.current || transport.current !== player) return;
      // Finish automation in the old session before installing the new media.
      stop();
      for (const [id, blob] of blobs) assets.current.set(id, blob);
      for (const [id, audio] of decoded) bank.current.set(id, audio);
      player.seek(0, opened);
      setCursor(0);
      change(opened, "Open project", { target });
      const first = opened.tracks[0];
      select(first?.id ?? "", first?.clips[0] ? [first.clips[0].id] : []);
      if (target) void rememberRecent(target);
      setSaveNote(target ? "Opened " + target.name : "Opened project");
      after?.();
    });
  }
  /** Adds another project's tracks, sources and markers to this session at `at` (the playhead by default). */
  function importProject(file: Blob, name: string, at?: number) {
    void task("Importing " + name + "…", async (player) => {
      const { session: incoming, assets: blobs } = await unpackProject(file);
      const decoded = await decodeProject(incoming, blobs, player.context);
      if (!mounted.current || transport.current !== player) return;
      const merged = mergeSession(current.current, incoming, at ?? player.cursor, newId, new Map([...assets.current, ...blobs]));
      if (!merged.tracks.length) throw new Error(name + " has no tracks.");
      for (const [id, blob] of blobs) assets.current.set(id, blob);
      for (const [id, audio] of decoded) bank.current.set(id, audio);
      change(merged.session, "Import project");
      const first = merged.session.tracks.find((t) => t.id === merged.tracks[0])!;
      select(first.id, first.clips[0] ? [first.clips[0].id] : []);
      setSaveNote(`Imported ${merged.tracks.length} track${merged.tracks.length === 1 ? "" : "s"} from ${name}`);
    });
  }
  function newProject() {
    stop();
    transport.current?.seek(0, current.current);
    setCursor(0);
    change({ ...emptySession(), tempo: current.current.tempo, meter: current.current.meter }, "New project", {});
    setSaveNote("New project · Undo brings the previous session back");
  }
  async function chooseProject(then: (file: Blob, name: string, target?: ProjectTarget) => void, fallback: HTMLInputElement | null) {
    if (!hasNativeOpen()) return fallback?.click();
    try {
      const picked = await pickFile([STUDIO_PROJECT]);
      if (picked) then(picked.file, picked.name, picked.target);
    } catch (e) {
      setError(message(e));
    }
  }
  /** Imports another DAW's project: decodes the audio that was found, builds a session, then opens or merges it. */
  async function runDawImport(p: ImportedProject, statuses: MediaStatus[], mode: ImportMode): Promise<ReportLine[]> {
    const player = transport.current;
    if (!player || locked.current) throw new Error("Studio is busy. Try again in a moment.");
    locked.current = true;
    setBusy("Importing " + p.name + "…");
    try {
      const decoded = new Map<string, DecodedMedia>();
      const failed: string[] = [];
      for (const st of statuses) {
        if (st.from === "missing") continue;
        try {
          let blob: Blob;
          if (st.from === "embedded") blob = await st.ref.data!();
          else if (st.from === "added") blob = st.file!;
          else {
            const response = await fetch(await mediaStreamUrl(st.libraryPath!), { credentials: "include" });
            if (!response.ok) throw new Error("library returned HTTP " + response.status);
            blob = await response.blob();
          }
          const buffer = await player.context.decodeAudioData(await blob.arrayBuffer());
          decoded.set(st.ref.key, { source: { id: newId(), name: st.ref.name, duration: buffer.duration }, buffer, blob });
        } catch (e) {
          failed.push(st.ref.name + " (" + message(e) + ")");
        }
      }
      const built = buildSession(p, decoded, newId);
      const report = [...built.report];
      if (failed.length) report.push({ level: "skipped", text: `${failed.length} audio file${failed.length === 1 ? "" : "s"} could not be decoded: ${failed.slice(0, 6).join(", ")}` });
      if (!mounted.current || transport.current !== player) return report;
      const combined = new Map(assets.current);
      for (const d of decoded.values()) combined.set(d.source.id, d.blob);
      const merged = mode === "open" ? null : mergeSession(current.current, built.session, player.cursor, newId, combined);
      if (!merged) {
        encodeManifest(built.session, built.session.sources.map((s) => combined.get(s.id)?.size ?? 0));
        stop();
      }
      for (const d of decoded.values()) {
        assets.current.set(d.source.id, d.blob);
        bank.current.set(d.source.id, d.buffer);
      }
      if (!merged) {
        player.seek(0, built.session);
        setCursor(0);
        change(built.session, "Import " + p.format, {});
        const first = built.session.tracks[0];
        select(first?.id ?? "", first?.clips[0] ? [first.clips[0].id] : []);
      } else {
        change(merged.session, "Import " + p.format);
        if (p.tempo && Math.abs(p.tempo - current.current.tempo) > 0.01)
          report.push({ level: "info", text: `This session keeps its tempo (${current.current.tempo} BPM); the project was at ${p.tempo} BPM.` });
      }
      const n = built.session.tracks.length;
      const clipCount = built.session.tracks.reduce((k, t) => k + t.clips.length, 0);
      report.unshift({ level: "ok", text: `Studio now has ${n} new track${n === 1 ? "" : "s"} with ${clipCount} clip${clipCount === 1 ? "" : "s"}.` });
      return report;
    } finally {
      releaseMedia();
      locked.current = false;
      if (mounted.current) setBusy("");
    }
  }
  function openRecent(recent: RecentProject) {
    void readTarget(recent.target)
      .then((f) => openFile(f.file, f.target))
      .catch((e) => {
        void forgetRecent(recent.id);
        setError(recent.name + " · " + message(e));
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
  function showView(target: View) {
    layout.reveal(target === "mix" ? "mixer" : target === "room" ? "room" : "arrangement", target);
  }
  function onKey(e: KeyboardEvent) {
    if (!ready || e.defaultPrevented) return;
    const el = e.target as HTMLElement | null;
    if (e.key === " " && el?.closest(".studio-room-gear, .studio-room-navigation, .studio-audio-setup, .daw-layout-options, .daw-dock-header, [data-studio-panel=history], [data-studio-panel=markers]") &&
      el.closest("button, summary")) return;
    if (el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))) {
      if (!(el instanceof HTMLInputElement && el.type === "range" && e.key === " ")) return;
    }
    if (el?.closest("[role=dialog], [role=menu]")) return;
    if (e.key === "Escape" && tool) {
      setTool(null);
      e.preventDefault();
      return;
    }
    const action = actionFor(resolveKeys(keyOverrides), comboOf(e));
    let handled = true;
    switch (action) {
      case "play":
        void playback();
        break;
      case "undo":
        undo();
        break;
      case "redo":
        undo(true);
        break;
      case "save":
        saveFile();
        break;
      case "saveAs":
        saveFile(true);
        break;
      case "open":
        void chooseProject((f, _n, t) => openFile(f, t), projectInput.current);
        break;
      case "record":
        void (recording ? stopRecording() : startRecording());
        break;
      case "metronome":
        setMetronome((m) => !m);
        break;
      case "start":
        // Restart points send the playhead back to the nearest one before it.
        seek(restartPoint(current.current, Math.max(0, (transport.current?.cursor ?? 0) - 0.05)));
        break;
      case "sliceMode":
      case "stampMode": {
        const next = action === "sliceMode" ? "slice" : "stamp";
        setTool((x) => (x === next ? null : next));
        break;
      }
      case "scrub":
        // Tab only scrubs while the pointer is over the lanes; elsewhere it moves focus as usual.
        if (!hoverAt.current && !scrubbing.current) handled = false;
        else if (!e.repeat) startScrub();
        break;
      case "shiftLeft":
      case "shiftRight":
      case "shiftTrackLeft":
      case "shiftTrackRight": {
        const s = current.current;
        const step = (snapStep || gridSeconds(s, "beat")) * (action.endsWith("Left") ? -1 : 1);
        const at = transport.current?.cursor ?? 0;
        const next = shiftFrom(s, at, step, action.includes("Track") ? [sel.current.track] : undefined);
        if (next !== s) change(next, "Shift after playhead");
        break;
      }
      case "group": {
        const s = current.current;
        const r = groupClips(s, expandToGroups(s, sel.current.clips), newId);
        if (r.group) change(r.session, "Group clips");
        break;
      }
      case "ungroup": {
        const s = current.current;
        const c = s.tracks.flatMap((t) => t.clips).find((x) => sel.current.clips.includes(x.id));
        const g = c && topGroup(s, c);
        if (g) change(ungroup(s, g), "Ungroup");
        break;
      }
      case "comment": {
        const text = window.prompt("Comment at the playhead");
        if (text?.trim()) change(addComment(current.current, { id: newId(), time: transport.current?.cursor ?? 0, author: account.state.user?.display_name || account.state.user?.username || "", text: text.trim().slice(0, 2000), at: Date.now() }), "Add comment");
        break;
      }
      case "end":
        seek(sessionLength(current.current));
        break;
      case "previous":
      case "next":
        command(action);
        break;
      case "zoomIn":
        zoomBy(1.5);
        break;
      case "zoomOut":
        zoomBy(1 / 1.5);
        break;
      case "viewArrange":
        showView("arrange");
        break;
      case "viewMix":
        showView("mix");
        break;
      case "viewRoom":
        showView("room");
        break;
      case undefined:
        handled = false;
        break;
      default:
        editCommand(action);
    }
    if (handled) e.preventDefault();
  }
  function palette(action: string) {
    if (!ready) return;
    if (action === "view:arrange" || action === "view:mix" || action === "view:room") showView(action.slice(5) as View);
    else if (action === "layoutUndo") layout.undo();
    else if (action.startsWith("layout:")) {
      const preset = STUDIO_PRESETS.find((item) => item.id === action.slice(7));
      const saved = layout.saved.find((item) => item.name === action.slice(13));
      if (preset) layout.apply(preset.view, preset.panels);
      else if (action.startsWith("layout:saved:") && saved) layout.load(saved);
    }
    else if (action === "record") void (recording ? stopRecording() : startRecording());
    else if (action === "addTrack") addTrack("audio");
    else if (action === "addBus") addTrack("bus");
    else if (action === "addMidi") addTrack("midi");
    else if (action === "importVideo") videoInput.current?.click();
    else if (action === "newProject") newProject();
    else if (action === "openProject") void chooseProject((f, _n, t) => openFile(f, t), projectInput.current);
    else if (action === "importProject") void chooseProject((f, n) => importProject(f, n), importInput.current);
    else if (action === "saveProject") saveFile();
    else if (action === "importDaw") setDawImport(true);
    else if (action === "saveAs") saveFile(true);
    else if (["duplicateLinked", "unlink", "reverse", "bounceTrack", "sampleClip", "insertBar", "removeRange"].includes(action)) editCommand(action);
    else if (action === "takes") {
      const t = current.current.tracks.find((x) => x.id === sel.current.track);
      if (t?.takes?.length) change(editTrack(current.current, t.id, { showTakes: !t.showTakes }), t.showTakes ? "Hide takes" : "Show takes");
    }
    else if (action === "undo") undo();
    else if (action === "redo") undo(true);
    else if (action === "bounce") {
      layout.reveal("export");
      setOpenPanel("export");
    } else {
      if (view !== "arrange") setView("arrange");
      editCommand(action);
    }
  }
  handlers.current = { keyUp: () => stopScrub(), blur: () => stopScrub(), command, roomDrag, key: onKey, palette, note: (e) => noteEvent(e), control: (e) => controlEvent(e), expression: (e) => expressionEvent(e) };
  gearActions.current = {
    edit: editRoomGear,
    select: setRoomStripId,
    console: () => setRoomConsole((id) => ROOM_CONSOLE_IDS[(ROOM_CONSOLE_IDS.indexOf(id) + 1) % ROOM_CONSOLE_IDS.length]),
    instrument: (step) => {
      const length = INSTRUMENT_PRESETS.length;
      const index = INSTRUMENT_PRESETS.findIndex((preset) => preset.name === roomVoice);
      roomInstrumentTrack(INSTRUMENT_PRESETS[(index + step + length) % length].name);
    },
    note: (pitch, on) => roomNote(pitch, on, "room-mesh"),
    record: recordRoomInstrument,
  };
  openRef.current = openFile;
  const editApi: EditApi = {
    session,
    track,
    clips: track?.clips.filter((c) => selection.clips.includes(c.id)) ?? [],
    cursor,
    busy: !!busy,
    rate: transport.current?.context.sampleRate ?? 48000,
    change,
    select,
    seek,
    newId,
    audio: channelsOf,
    addAudio,
    replaceAudio,
    freeze: (id) => void freezeTrack(id),
    pack: (s) => packProject(s, assets.current),
  };
  const voiceApi = {
    ...editApi,
    repair: async (steps: Parameters<typeof repairClips>[0], progress: Parameters<typeof repairClips>[1]) => ({ error: (await repairClips(steps, progress)).error }),
    openLibrary: (path: string, at?: number) => addLibrary(path, undefined, at),
  };
  const recordApi = {
    ...editApi,
    recorder: async () => {
      if (!transport.current) return null;
      try {
        return await ensureRecorder();
      } catch (e) {
        setError(message(e));
        return null;
      }
    },
    context: () => transport.current?.context ?? null,
    tapOutput: (node: AudioNode) => transport.current?.tap("master", node) ?? (() => {}),
    audition,
    author: account.state.user?.display_name || account.state.user?.username || "",
    accountProject: projectFile?.kind === "account" ? { id: projectFile.id, name: projectFile.name } : null,
    openBlob: (blob: Blob) => openFile(blob),
    addField,
  };
  useEffect(() => {
    if (!ready) return;
    // Projects the desktop app was asked to open (double-click, "Open with", command line).
    const drain = () => {
      const path = takeQueuedOpens().pop();
      if (!path) return;
      void readTarget({ kind: "path", path, name: path.split(/[\\/]/).pop() || path })
        .then((f) => openRef.current(f.file, f.target))
        .catch((e) => setError(message(e)));
    };
    drain();
    window.addEventListener(STUDIO_OPEN_EVENT, drain);
    return () => window.removeEventListener(STUDIO_OPEN_EVENT, drain);
  }, [ready]);
  function zoomBy(factor: number) {
    setPps((p) => clamp(p * factor, 4, 2000));
  }
  function zoomFit() {
    const width = document.querySelector(".daw-timeline")?.clientWidth ?? 900;
    setPps(clamp((width - 220) / Math.max(4, sessionLength(current.current) + 2), 4, 2000));
  }

  /* ---------------- Lifecycle ---------------- */

  useEffect(() => {
    if (!openPanel) return;
    const panel = document.querySelector(openPanel === "piano" ? ".daw-piano-roll" : ".daw-export");
    if (panel instanceof HTMLDetailsElement) panel.open = true;
    panel?.scrollIntoView({ block: "nearest" });
    setOpenPanel(null);
  }, [openPanel]);
  const deactivate = useEffectEvent(() => {
    if (take.current) stopRecording();
    else if (transport.current?.playing) stop();
    recorder.current?.close();
    recorder.current = null;
    setMonitoring(false);
    const time = transport.current?.context.currentTime ?? 0;
    held.current.forEach(({ voice }) => voice?.stop(time));
    held.current.clear();
  });
  useEffect(() => {
    if (!active) deactivate();
  }, [active]);
  useEffect(() => {
    if (!active || !ready) return;
    const run = () => takeStudioCommands().forEach((action) => handlers.current.palette(action));
    window.addEventListener(STUDIO_COMMAND_EVENT, run);
    run();
    return () => window.removeEventListener(STUDIO_COMMAND_EVENT, run);
  }, [active, ready]);
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => handlers.current.key(e);
    const up = (e: KeyboardEvent) => {
      if (e.key === "Tab") handlers.current.keyUp(e);
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", handlers.current.blur);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", handlers.current.blur);
    };
  }, [active]);
  useEffect(() => {
    if (transport.current) transport.current.metronome = metronome;
  }, [metronome]);
  useEffect(() => {
    recorder.current?.monitor(active && monitoring);
  }, [active, monitoring]);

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
        let decoded: AudioBank | undefined;
        const context = ctx;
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
          const read = await db.read(async (doc, blobs) => {
            decoded = await decodeProject(doc, blobs, context);
          });
          if (cancelled) return;
          saved = read.assets;
          if (read.session) {
            initial = read.session;
            note = read.warning ? "Recovered device autosave" : "Autosaved on this device";
            if (read.warning) setError(read.warning);
          }
        }
        if (cancelled) return;
        decoded ??= await decodeProject(initial, saved, context);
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
    const rests = controlRest.current;
    return () => {
      cancelled = true;
      mounted.current = false;
      for (const timer of rests.values()) window.clearTimeout(timer);
      recorder.current?.close();
      recorder.current = null;
      midiIn.current?.close();
      midiIn.current = null;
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

  // The 3D renderer follows its panel when it moves to a different dock.
  useEffect(() => {
    if (!active || !roomHost || !ready) return;
    let cancelled = false;
    setRoomError("");
    void import("../studio/room")
      .then(({ StudioRoom: Room }) => {
        if (cancelled) return;
        const instance = new Room(roomHost, {
          select: (id) => {
            const t = current.current.tracks.find((x) => x.id === id);
            select(id, t?.clips[0] ? [t.clips[0].id] : []);
          },
          drag: (id, patch, done) => handlers.current.roomDrag(id, patch, done),
          buffer: (id) => roomBuffer(current.current, id, sel.current.clips, bank.current),
          level: (id) => Math.max(...(transport.current?.level(id) ?? [0, 0])),
          command: (cmd) => handlers.current.command(cmd),
          immersive: setInVR,
          gear: {
            edit: (...args) => gearActions.current?.edit(...args),
            select: (...args) => gearActions.current?.select(...args),
            console: () => gearActions.current?.console(),
            instrument: (...args) => gearActions.current?.instrument(...args),
            note: (...args) => gearActions.current?.note(...args),
            record: () => gearActions.current?.record(),
          },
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
      setInVR(false);
      if (transport.current) poseListener(transport.current.context, listeningPosition);
    };
  }, [active, ready, roomHost]);
  useEffect(() => {
    room.current?.sync(roomProject(session, selection.clips), selection.track, playing, busy || error, files[fileIndex]?.name || libraryNote);
  }, [session, selection, playing, busy, error, files, fileIndex, libraryNote, roomReady]);
  useEffect(() => {
    room.current?.setTheme(activeTheme.id, activeTheme.tokens);
  }, [activeTheme, roomReady]);
  useEffect(() => {
    room.current?.setGearSkins(gearSkins);
  }, [gearSkins, roomReady]);
  useEffect(() => {
    room.current?.setGear({ console: roomConsole, selected: roomStripId, strips: roomMixStrips(session), instrument: roomVoice, recording });
  }, [roomReady, roomConsole, roomStripId, session, roomVoice, recording]);

  // Keep the clock running across edits and recording transitions. Each tick
  // reads the latest recording state without resetting the loop boundary.
  const playbackTick = useEffectEvent(() => {
    const player = transport.current;
    if (!player) return;
    const ended = player.tick();
    const at = player.cursor;
    if (at < lastTick.current - 0.02 && passes.current.size && player.playing) wrapPasses();
    lastTick.current = at;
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
      if (!recording) songEnd.current?.();
    }
  });
  useEffect(() => {
    if (!playing) return;
    lastTick.current = transport.current?.cursor ?? 0;
    const timer = setInterval(() => playbackTick(), 40);
    return () => clearInterval(timer);
  }, [playing]);

  const level = useCallback((id: string): [number, number] => transport.current?.level(id) ?? [0, 0], []);
  const tapMix = useCallback((source: StudioTapSource, target: AudioNode) => transport.current?.tap(source, target) ?? (() => undefined), []);
  const audioContext = ready ? transport.current?.context : undefined;
  const analyserApi = useMemo(() => ({ tap: tapMix, audioContext, listen: (m: ListenMode) => transport.current?.setListenMode(m) }), [tapMix, audioContext]);
  /** Adds a reference track for A/B listening; it is kept with the project but never mixed. */
  const addReference = (file: File) =>
    void task("Loading reference…", async (player) => {
      const buffer = await player.context.decodeAudioData(await file.arrayBuffer());
      const source: Source = { id: newId(), name: file.name, duration: buffer.duration };
      bank.current.set(source.id, buffer);
      assets.current.set(source.id, file);
      const s = current.current;
      change({ ...s, sources: [...s.sources, source], references: [...(s.references ?? []), source.id] }, "Add reference track");
    });
  /** Adds rendered audio (a printed mix, bus or track) on a new track. */
  const printAudio = (buffer: AudioBuffer, name: string, at: number) => {
    const chans = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    const source: Source = { id: newId(), name, duration: buffer.duration };
    placeSource(source, buffer, new Blob([encodeWav(chans, buffer.sampleRate, 24)], { type: "audio/wav" }), at);
  };
  /** Decodes a file as an impulse response, adds it as a source and sets it on the insert. */
  const loadIr = (stripId: string, effectId: string, file: File) =>
    void task("Loading impulse response…", async (player) => {
      const buffer = await player.context.decodeAudioData(await file.arrayBuffer());
      if (buffer.duration > 30) throw new Error("An impulse response can be at most 30 seconds long.");
      const source: Source = { id: newId(), name: file.name, duration: buffer.duration };
      bank.current.set(source.id, buffer);
      assets.current.set(source.id, file);
      const s = current.current;
      const inserts = (list: Effect[]) => list.map((e) => (e.id === effectId ? { ...e, ir: source.id } : e));
      const withIr = stripId === MASTER ? { ...s, master: { ...s.master, inserts: inserts(s.master.inserts) } } : mapTrack(s, stripId, (t) => ({ ...t, inserts: inserts(t.inserts) }));
      change({ ...withIr, sources: [...withIr.sources, source] }, "Load impulse response");
    });
  const bakeBlock = (blockId: string) =>
    void task("Baking block…", async (player) => {
      const s0 = current.current;
      const block = s0.blocks?.fx.find((b) => b.id === blockId);
      if (!block) return;
      const why = bakeBlocked(s0, block);
      if (why) throw new Error(why);
      const rate = player.context.sampleRate;
      const tracks: BlockBake["tracks"] = {};
      const sources: Source[] = [];
      for (const t of blockTracks(s0, block)) {
        const rendered = await renderBake(s0, block, t.id, (x, o) => renderSession(x, bank.current, { ...o, sampleRate: rate }), Math.max(2, releaseTail(s0)));
        if (!mounted.current) return;
        const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
        const source: Source = { id: newId(), name: `${block.name || EFFECTS[block.effect.type].label} on ${t.name} (baked)`, duration: rendered.duration };
        bank.current.set(source.id, rendered);
        assets.current.set(source.id, encodeWav(channels, rate, 24));
        sources.push(source);
        tracks[t.id] = { sourceId: source.id, start: block.start };
      }
      const s = current.current;
      const now = s.blocks?.fx.find((b) => b.id === blockId);
      if (!now || !s.blocks) return;
      const next: Session = { ...s, sources: [...s.sources, ...sources], blocks: { ...s.blocks, fx: s.blocks.fx.map((b) => (b.id === blockId ? { ...b, bake: { key: "", tracks } } : b)) } };
      // The key is taken from the session the bake lands in, so it is current there.
      const placed = next.blocks!.fx.find((b) => b.id === blockId)!;
      placed.bake!.key = bakeKey(next, placed);
      change(next, "Bake block");
    });
  const loadAmpModel = (stripId: string, effectId: string, file: File) =>
    void task("Loading amp model…", async () => {
      if (file.size > 64 * 1024 * 1024) throw new Error("That file is too large to be an amp model.");
      const s = current.current;
      if ((s.ampModels?.length ?? 0) >= MAX_AMP_MODELS) throw new Error(`A project can hold up to ${MAX_AMP_MODELS} amp models.`);
      const model = parseNamFile(await file.text(), newId(), file.name.replace(/\.nam$/i, ""));
      const now = current.current;
      const inserts = (list: Effect[]) => list.map((e) => (e.id === effectId ? { ...e, model: model.id } : e));
      const withModel = stripId === MASTER ? { ...now, master: { ...now.master, inserts: inserts(now.master.inserts) } } : mapTrack(now, stripId, (t) => ({ ...t, inserts: inserts(t.inserts) }));
      change({ ...withModel, ampModels: [...(now.ampModels ?? []), model] }, "Load amp model");
    });
  const recordingBlocked = recordingSupport();
  const loopOn = session.loop.enabled;

  /* ---------------- Render ---------------- */

  /** The Studio clock for sync and OSC out: playhead, tempo and position in quarter notes. */
  const readStudioClock = () => {
    const t = transport.current;
    const seconds = t?.cursor ?? 0;
    const sec = tempoSectionAt(session, seconds);
    return {
      playing: !!t?.playing, seconds, bpm: tempoAt(session, seconds),
      quarter: quartersAt(session, seconds),
      barQuarters: (sec.meter[0] * 4) / sec.meter[1],
    };
  };

  return (
    <section
      className="spatial-studio daw"
      aria-label={t("Studio")}
      aria-busy={!ready && !error}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        // A project dropped on the arrangement joins this session there; anywhere else it opens.
        const project = Array.from(e.dataTransfer.files).find((f) => projectName.test(f.name));
        if (!project || !ready) return;
        e.preventDefault();
        e.stopPropagation();
        const lanes = (e.target as HTMLElement).closest(".daw-lane-area") as HTMLElement | null;
        if (lanes) importProject(project, project.name, Math.max(0, (e.clientX - lanes.getBoundingClientRect().left) / pps));
        else openFile(project);
      }}
    >
      <div className="daw-header">
      <div className="studio-transport daw-transport">
        <Button variant="primary" disabled={!ready || (!duration && !recording)} onClick={() => void playback()} title={t("Play or pause (Space)")}>
          {recording ? t("Stop recording") : playing ? t("Pause mix") : t("Play mix")}
        </Button>
        <Button disabled={!ready} onClick={() => (playing ? (recording ? stopRecording() : stop()) : seek(0))} title={t("Return to start (Enter)")}>
          {t("Return to start")}
        </Button>
        <Button
          className={recording ? "daw-rec is-on" : "daw-rec"}
          disabled={!ready || (!!recordingBlocked && !session.tracks.some((t) => t.kind === "midi"))}
          aria-pressed={recording}
          onClick={() => void (recording ? stopRecording() : startRecording())}
          title={recordingBlocked && !session.tracks.some((t) => t.kind === "midi") ? recordingBlocked : t("Record onto the armed track (R)")}
        >
          {t("● Record")}
        </Button>
        <Button active={loopOn} aria-pressed={loopOn} disabled={!ready} onClick={() => editCommand("loop")} title={t("Loop playback (L). Shift-drag the ruler to set the range.")}>
          {t("Loop")}
        </Button>
        <Button active={metronome} aria-pressed={metronome} disabled={!ready} onClick={() => setMetronome((m) => !m)} title={t("Metronome (K)")}>
          {t("Click")}
        </Button>
        <div className="daw-counter" aria-live="off">
          <b>{formatBars(session, cursor)}</b>
          <span>{formatClock(cursor)}</span>
        </div>
        <label className="daw-field daw-tempo">
          <span>{t("Tempo")}</span>
          <input
            type="number"
            aria-label={t("Tempo")}
            min={20}
            max={300}
            step={0.1}
            key={"tempo" + session.tempo}
            defaultValue={session.tempo}
            onBlur={(e) => {
              const v = clamp(Number(e.target.value) || 120, 20, 300);
              if (v !== current.current.tempo) change({ ...current.current, tempo: v }, "Tempo");
              else e.target.value = String(v);
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </label>
        <label className="daw-field daw-meter-sig">
          <span>{t("Meter")}</span>
          <select
            aria-label={t("Time signature")}
            value={session.meter.join("/")}
            onChange={(e) => {
              const [a, b] = e.target.value.split("/").map(Number);
              change({ ...current.current, meter: [a, b] }, "Time signature");
            }}
          >
            {[...new Set(["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8", session.meter.join("/")])].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="studio-seek">
          <span>{t("Playhead")}</span>
          <input
            aria-label={t("Playhead")}
            type="range"
            min="0"
            max={Math.max(duration, cursor) || 1}
            step="0.01"
            value={cursor}
            disabled={!ready || !duration}
            onChange={(e) => seek(e.currentTarget.valueAsNumber)}
          />
        </label>
        <Button size="sm" disabled={!ready || !!busy || !duration} onClick={exportMix}>
          {t("Export stereo WAV")}
        </Button>
        {rendered?.session === session && (
          <a href={rendered.url} download={sessionFilename(session) + ".wav"}>
            {t("Download rendered WAV")}
          </a>
        )}
      </div>
      <div className="studio-project">
        <label className="studio-session-name">
          <span>{t("Project")}</span>
          <input
            aria-label={t("Project name")}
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
        <div className="studio-status" title={busy ? undefined : saveNote}>{busy ? <LoadingStatus>{busy}</LoadingStatus> : <span role="status">{saveNote}</span>}</div>
        <Button size="sm" disabled={!history.past.length} onClick={() => undo()} title={history.undoLabel ? "Undo " + history.undoLabel : t("Nothing to undo")}>
          {t("Undo")}
        </Button>
        <Button size="sm" disabled={!history.future.length} onClick={() => undo(true)} title={history.redoLabel ? "Redo " + history.redoLabel : t("Nothing to redo")}>
          {t("Redo")}
        </Button>
        <ProjectMenu
          api={{
            disabled: !ready || !!busy,
            file: projectFile?.name,
            newProject,
            open: () => void chooseProject((f, _n, t) => openFile(f, t), projectInput.current),
            importProject: () => void chooseProject((f, n) => importProject(f, n), importInput.current),
            save: () => saveFile(),
            saveAs: () => saveFile(true),
            openRecent,
            extra: [{ id: "daw", label: "Import from another DAW…", title: "DAWproject, AAF, OMF, REAPER, Ableton, Pro Tools and more, with a report of what came across", onSelect: () => setDawImport(true) }],
            account: accountLabel ? { label: accountLabel, save: saveToAccountFile, open: () => setAccountOpen(true) } : undefined,
          }}
        />
        {accountLabel && (
          <AccountProjectsDialog
            open={active && accountOpen}
            label={accountLabel}
            onClose={() => setAccountOpen(false)}
            onOpen={(p) => {
              setAccountOpen(false);
              openRecent({ id: "account:" + p.id, name: p.name, at: Date.now(), target: { kind: "account", id: p.id, name: p.name } });
            }}
          />
        )}
        <ImportDialog
          api={{
            open: active && dawImport,
            close: () => setDawImport(false),
            run: runDawImport,
            search: async (name) => (await browseSearch(name, "", 50)).entries.filter((e) => !e.is_dir).map((e) => ({ name: e.name, path: e.path })),
            importMidi: (file) => void importSources([{ name: file.name, read: async () => file }]),
          }}
        />
        <span className="studio-save-target" title={projectFile?.kind === "path" ? projectFile.path : projectFile?.name}>
          {projectFile ? (projectFile.kind === "account" ? "Account · " : "File · ") + projectFile.name : t("No save target")}
        </span>
        <Button size="sm" disabled={!ready || !!busy} onClick={() => saveFile()} title={projectFile ? "Save to " + projectFile.name + " (Ctrl+S)" : t("Save a portable .audiotheca file (Ctrl+S)")}>
          {t("Save")}
        </Button>
        <input
          className="studio-hidden"
          type="file"
          ref={projectInput}
          aria-label={t("Open portable project")}
          accept={PROJECT_EXTENSION}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) openFile(file);
          }}
        />
        <input
          className="studio-hidden"
          type="file"
          ref={importInput}
          aria-label={t("Import a project into this session")}
          accept={PROJECT_EXTENSION}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) importProject(file, file.name);
          }}
        />
      </div>
      </div>
      {error && (
        <p role="alert" className="studio-error">
          {error}
        </p>
      )}
      <div className="daw-viewbar">
        <div role="tablist" aria-label={t("Studio views")} className="daw-tabs">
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
        {layout.panels.some((panel) => panel.id === "arrangement" && !panel.hidden) && (
          <div className="daw-edit-tools">
            <label className="daw-field">
              <span>{t("Edit mode")}</span>
              <select aria-label={t("Edit mode")} value={editMode} onChange={(e) => setEditMode(e.target.value as EditMode)}>
                <option value="grid">{t("Grid (snap)")}</option>
                <option value="slip">{t("Slip (free)")}</option>
                <option value="shuffle">{t("Shuffle (close gaps)")}</option>
                <option value="magnet">{t("Magnetic (pull to grid and clips when close)")}</option>
              </select>
            </label>
            <label className="daw-field">
              <span>{t("Grid")}</span>
              <select aria-label={t("Grid size")} value={grid} onChange={(e) => setGrid(e.target.value as GridSize)}>
                {GRID_SIZES.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="daw-button" onClick={() => setRulerMode((m) => (m === "bars" ? "clock" : "bars"))} title={t("Ruler units")}>
              {rulerMode === "bars" ? t("Bars|Beats") : t("Min:Sec")}
            </button>
            <span className="daw-zoom">
              <button type="button" className="daw-button" aria-label={t("Zoom out")} onClick={() => zoomBy(1 / 1.5)}>
                −
              </button>
              <button type="button" className="daw-button" onClick={zoomFit} title={t("Fit the session")}>
                {t("Fit")}
              </button>
              <button type="button" className="daw-button" aria-label={t("Zoom in")} onClick={() => zoomBy(1.5)}>
                +
              </button>
            </span>
            <label className="daw-field">
              <span>{t("Track height")}</span>
              <select value={trackHeight} onChange={(event) => chooseTrackHeight(event.target.value as TrackHeight)}>
                <option value="fit">{t("Fit to window")}</option>
                <option value="compact">{t("Compact")}</option>
                <option value="standard">{t("Standard")}</option>
                <option value="large">{t("Large")}</option>
                <option value="expanded">{t("Expanded")}</option>
              </select>
            </label>
            <label className="daw-waveform-toggle">
              <input type="checkbox" checked={showWaveforms} onChange={(event) => setShowWaveforms(event.target.checked)} />
              {t("Show waveforms")}
            </label>
            <span className="daw-edit-buttons">
              <button type="button" className="daw-button" onClick={() => editCommand("split")} title={t("Split at playhead (S)")}>
                {t("Split")}
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("copy")} title={t("Copy (Ctrl+C)")}>
                {t("Copy")}
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("paste")} disabled={!clipboard.current} title={t("Paste at playhead (Ctrl+V)")}>
                {t("Paste")}
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("crossfade")} title={t("Crossfade touching clips (F)")}>
                {t("Crossfade")}
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("marker")} title={t("Add marker at playhead (M)")}>
                {t("Marker")}
              </button>
              <button type="button" className="daw-button" onClick={() => editCommand("loopSelection")} title={t("Loop the selected clips")}>
                {t("Loop selection")}
              </button>
            </span>
          </div>
        )}
        <LayoutOptions layout={layout} />
        {ready && transport.current && (
          <StudioAudioSetup player={transport.current} session={session} inputId={inputId} active={active} playing={playing}
            chooseInput={chooseInput} recording={recording} />
        )}
        {ready && transport.current && (
          <EidolariumSends heading={t("Send to Eidolarium")} storageKey="audiotheca.studio.eidolarium-sends.v1"
            options={studioTapOptions(session.tracks)}
            getContext={() => transport.current!.context}
            attach={(source, input) => {
              const tap = studioTapSource(source);
              return tap && transport.current ? transport.current.tap(tap, input) : () => undefined;
            }} />
        )}
        {ready && transport.current && (
          <SyncOutPanel heading={t("Sync out (MIDI clock and time code)")} storageKey="audiotheca.studio.sync-out.v1"
            markers={() => session.markers} read={readStudioClock} />
        )}
        {ready && transport.current && (
          <OscOutPanel storageKey="audiotheca.studio.osc-out.v1" markers={() => session.markers} read={readStudioClock} />
        )}
        {ready && transport.current && (
          <NetworkTempoPanel read={readStudioClock}
            setTempo={(bpm) => { const next = Math.min(300, Math.max(20, bpm)); if (Math.abs(current.current.tempo - next) > 0.001) change({ ...current.current, tempo: next }, "Follow network tempo"); }}
            start={(delay) => {
              // Transport.play starts 50 ms after it is called.
              window.setTimeout(() => { if (!transport.current?.playing) void playback(); }, Math.max(0, delay * 1000 - 50));
            }}
            stop={() => { if (transport.current?.playing) stop(); }} />
        )}
      </div>

      <input
        className="studio-hidden"
        ref={videoInput}
        type="file"
        aria-label={t("Import video file")}
        accept="video/*,.mp4,.m4v,.mov,.webm,.mkv"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void importSources([{ name: file.name, type: file.type, read: async () => file }]);
        }}
      />
      <input
        className="studio-hidden"
        ref={fileInput}
        type="file"
        aria-label={t("Import audio files")}
        accept={supportedFiles}
        multiple
        onChange={(e) => {
          const selectedFiles = Array.from(e.currentTarget.files || []);
          e.currentTarget.value = "";
          void importSources(selectedFiles.map((file) => ({ name: file.name, read: async () => file })));
        }}
      />

      <StudioDocks layout={layout} content={{
        arrangement: (
          <section className="studio-tracklist daw-arrangement" aria-label={t("Arrangement")}>
            <header>
              <div>
                <h3>{t("Arrangement")}</h3>
                <small>
                  {count(session.tracks.length, "track")} · {formatClock(duration)} · {session.tempo} BPM
                </small>
              </div>
              <div className="daw-track-actions">
                <Button size="sm" disabled={!ready} onClick={() => addTrack("audio")}>
                  {t("Add track")}
                </Button>
                <Button size="sm" disabled={!ready} onClick={() => addTrack("midi")}>
                  {t("Add MIDI track")}
                </Button>
                <Button size="sm" disabled={!ready} onClick={() => addTrack("bus")}>
                  {t("Add bus")}
                </Button>
                <Button size="sm" disabled={!ready || !!busy} onClick={() => fileInput.current?.click()} title={t("Audio files, or MIDI files (.mid)")}>
                  {t("Import audio")}
                </Button>
                <Button size="sm" disabled={!ready || !!busy} onClick={() => videoInput.current?.click()} title={t("A film to score; its sound lands on an audio track")}>
                  {t("Import video")}
                </Button>
              </div>
            </header>
            <div
              onDragOver={(e) => {
                const types = e.dataTransfer.types;
                if (types.includes("Files") || types.includes(CLIP_RANGE_MIME) || types.includes("application/x-audiotheca-path")) e.preventDefault();
              }}
              onDrop={(e) => {
                // A sound or a selected range dragged from the Library lands where it is dropped.
                const libraryDrop = readLibraryDrop(e.dataTransfer);
                if (libraryDrop && ready) {
                  e.preventDefault();
                  const row = (e.target as HTMLElement).closest("[data-track]") as HTMLElement | null;
                  const lanes = (e.target as HTMLElement).closest(".daw-lane-area") as HTMLElement | null;
                  const at = lanes ? Math.max(0, (e.clientX - lanes.getBoundingClientRect().left) / pps) : undefined;
                  addLibrary(libraryDrop.path, libraryDrop.trim, at, row?.dataset.track);
                  return;
                }
                const dropped = Array.from(e.dataTransfer.files).filter((f) => audioName.test(f.name) || midiName.test(f.name) || isVideoFile(f) || f.type.startsWith("audio/"));
                if (!dropped.length) return;
                e.preventDefault();
                const row = (e.target as HTMLElement).closest("[data-track]") as HTMLElement | null;
                const lanes = (e.target as HTMLElement).closest(".daw-lane-area") as HTMLElement | null;
                const at = lanes ? Math.max(0, (e.clientX - lanes.getBoundingClientRect().left) / pps) : undefined;
                void importSources(
                  dropped.map((file) => ({ name: file.name, type: file.type, read: async () => file })),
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
                    snapTime,
                    rulerMode,
                    rowHeight: TRACK_HEIGHTS[trackHeight],
                    showWaveforms,
                    select,
                    seek,
                    preview,
                    commit,
                    change,
                    zoomBy,
                    openClip,
                    menu: timelineContextMenu,
                    control,
                    writing,
                    tool,
                    applyTool,
                    hover: (time, depth) => {
                      hoverAt.current = time === null ? null : { time, depth };
                    },
                    expand: (ids) => expandToGroups(current.current, ids),
                    stretch: stretchTo,
                    original: originalOf,
                  }}
                />
              )}
              {!ready && !error && <LoadingStatus>{t("Opening your studio…")}</LoadingStatus>}
            </div>
            {layout.showTips && <p className="daw-hint">
              {t("Drag clips to move (Alt for no snap), edges to trim, top corners to fade, the bottom bar for clip gain. Shift-click selects several. Drop audio, MIDI or video files onto a track. Double-click a MIDI clip to edit its notes.")}
            </p>}
          </section>
        ),
        library: (<>
            <div className="studio-browse-link">
              <Link to={{ pathname: "/library", search: run ? new URLSearchParams({ run }).toString() : "" }}>{t("Browse library")}</Link>
            </div>
            <details className="studio-library" open={suppliedPath ? true : undefined}>
              <summary>{t("Add from library")}</summary>
              {suppliedPath && (
                <Button disabled={!ready || !!busy} onClick={() => addLibrary(suppliedPath)}>
                  {t("Add")}{" "}{suppliedPath.split(/[\\/]/).pop()}
                </Button>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void searchLibrary(query);
                }}
              >
                <input type="search" aria-label={t("Search library audio")} placeholder={t("Name or extension")} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
                <Button type="submit" disabled={!ready || query.trim().length < 2}>
                  {t("Search")}
                </Button>
              </form>
              <p role="status">{libraryNote}</p>
              {files.length > 0 && (
                <>
                  <select aria-label={t("Library audio results")} value={fileIndex} onChange={(e) => setFileIndex(Number(e.currentTarget.value))}>
                    {files.map((f, i) => (
                      <option key={f.path} value={i}>
                        {f.path}
                      </option>
                    ))}
                  </select>
                  <Button disabled={!ready || !!busy} onClick={() => addLibrary(files[fileIndex].path)}>
                    {t("Add selected audio")}
                  </Button>
                </>
              )}
            </details>
        </>),
        piano: ready && midiClip && track ? (
          <PianoRoll
            api={{
              session,
              track,
              clip: midiClip,
              snapStep,
              snapTime,
              gridStep: (time) => (editMode === "grid" ? gridSeconds(current.current, grid, time) : 0),
              cursor,
              preview,
              commit,
              change,
              audition: (pitch, velocity, on) => noteEvent({ on, pitch, velocity }, track.id, "piano-roll"),
              exportMidi,
            }}
          />
        ) : null,
        tempo: ready ? <TempoMap session={session} cursor={cursor} change={change} /> : null,
        steps: ready ? (
          <StepSequencer api={{
            session, cursor, change, select,
            track: track?.kind === "midi" ? track : undefined,
            clip: midiClip,
            audition: (pitch, velocity, on) => track && noteEvent({ on, pitch, velocity }, track.id, "steps"),
          }} />
        ) : null,
        setlist: ready ? (
          <SetlistPanel api={{
            current: projectFile,
            load: (song, play) => {
              void readTarget(song.target)
                .then((f) => openFile(f.file, f.target ?? song.target, play ? () => window.setTimeout(() => handlers.current.command("play"), 80) : undefined))
                .catch((e) => setError(song.name + " · " + message(e)));
            },
            onSongEnd: (handler) => { songEnd.current = handler; },
          }} />
        ) : null,
        launcher: ready ? (
          <Launcher api={{
            session, clip, track, change,
            launch: (id) => { const p = transport.current; if (!p) return; void p.context.resume(); p.launcher.launch(current.current, id); },
            launchScene: (row) => { const p = transport.current; if (!p) return; void p.context.resume(); p.launcher.launchScene(current.current, row); },
            record: async (on) => {
              const p = transport.current;
              if (!p) return;
              if (!on) { p.launcher.stopRecording(); return; }
              if (!p.playing) await playback();
              p.launcher.startRecording((takes) => {
                if (!mounted.current) return;
                const next = recordTakes(current.current, takes, newId);
                if (next !== current.current) change(next, "Record clip launcher");
              });
            },
            stopTrack: (id) => transport.current?.launcher.stopTrack(current.current, id),
            stopAll: () => transport.current?.launcher.stopAll(),
            state: () => transport.current?.launcher.state() ?? null,
          }} />
        ) : null,
        kits: ready ? (
          <KitMaker api={{ session, track, clip, buffer: (id) => bank.current.get(id), change, select, audition }} />
        ) : null,
        field: ready ? (
          <TextureField api={{
            session,
            rate: transport.current?.context.sampleRate ?? 48000,
            busy: !!busy,
            sample: (id) => bank.current.get(id),
            audition,
            place: placeAudio,
          }} />
        ) : null,
        generate: ready ? (
          <GeneratePanel api={{
            session,
            clip: clip && clip.sourceId ? clip : null,
            buffer: (id) => bank.current.get(id),
            decode: (data) => (transport.current?.context ?? new OfflineAudioContext(1, 1, 48000)).decodeAudioData(data),
            audition,
            place: placeAudio,
          }} />
        ) : null,
        score: ready ? <ScoreView api={{ session, track, clip: midiClip, cursor, seek }} /> : null,
        chords: ready ? (
          <ChordTrack api={{
            session, cursor, change, select, seek,
            track,
            clip: midiClip,
            audition: (pitches) => {
              const target = track?.kind === "midi" ? track.id : session.tracks.find((t) => t.kind === "midi")?.id;
              if (!target) return;
              for (const pitch of pitches) noteEvent({ on: true, pitch, velocity: 0.7 }, target, "chord-track");
              window.setTimeout(() => { for (const pitch of pitches) noteEvent({ on: false, pitch, velocity: 0 }, target, "chord-track"); }, 700);
            },
          }} />
        ) : null,
        video: ready && session.video && videoUrl
          ? <VideoPanel session={session} url={videoUrl} cursor={cursor} playing={playing} remove={removeVideo} />
          : null,
        inspector: ready ? (
          <section className="studio-inspector">
              <Inspector
                api={{
                  session,
                  bank: bank.current,
                  instrumentMonitor: () => transport.current,
                  active,
                  track,
                  clip,
                  preview,
                  commit,
                  change,
                  renameClip: (id, name) => {
                    const now = findClip(current.current, id);
                    if (mounted.current && now && now.clip.name !== name) change(editClip(current.current, id, { name }), "Rename clip");
                  },
                  command: (name) => editCommand(name),
                  stretch: stretchClip,
                  warp: warpClip,
                  script: scriptClip,
                  plugins: pluginClip,
                  instrument: renderInstrument,
                  bounceThrough: (chain) => bounceTrack(chain),
                  busy: !!busy,
                  keyClip: keyClip?.clipId,
                  setKeyClip: (clipId) => {
                    const owner = clipId ? findClip(current.current, clipId) : null;
                    const next = owner && clipId ? { trackId: owner.track.id, clipId } : null;
                    keyClipRef.current = next;
                    setKeyClip(next);
                  },
                }}
              />
          </section>
        ) : null,
        recording: (
            <details className="daw-record-panel" open={recording || undefined}>
              <summary>{t("Recording")}</summary>
              <div className="daw-midi-input">
                <Button size="sm" disabled={!ready || !!midiSupport()} onClick={() => void connectMidi()} title={midiSupport() ?? t("Play and record MIDI tracks from a keyboard")}>
                  {midiNote ? t("Reconnect MIDI keyboard") : t("Connect MIDI keyboard")}
                </Button>
                <small className="daw-hint" role="status">
                  {midiSupport() ?? (midiNote || t("Notes play on the armed MIDI track, or the selected one."))}
                </small>
              </div>
              {ready && <MidiLearn session={session} learning={learning} learn={learnControl} change={change} />}
              {ready && (
                <ControlSurfacePanel session={session} selected={selection.track} playing={playing} recording={recording} cursor={cursor}
                  host={{
                    control,
                    select: (id) => select(id, []),
                    toggle: (id, flag) => {
                      const t = current.current.tracks.find((x) => x.id === id);
                      if (t) change(editTrack(current.current, id, { [flag]: !t[flag] }), flag === "solo" ? "Solo" : "Arm track");
                    },
                    playPause: () => void playback(),
                    stop,
                    record: () => void (recording ? stopRecording() : startRecording()),
                    seekBy: (d) => seek((transport.current?.cursor ?? 0) + d),
                    undo: () => undo(),
                  }} />
              )}
              {recordingBlocked ? (
                <p className="daw-hint">{recordingBlocked}</p>
              ) : (
                <>
                  <label className="daw-field">
                    <span>{t("Input")}</span>
                    <select
                      aria-label={t("Recording input")}
                      value={inputId}
                      disabled={recording}
                      onChange={(e) => chooseInput(e.target.value)}
                      onFocus={() => void listInputs().then(setInputs)}
                    >
                      <option value="">{t("Default input")}</option>
                      {inputs.map((d, i) => (
                        <option key={d.deviceId || i} value={d.deviceId}>
                          {d.label || "Input " + (i + 1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="daw-check">
                    <input type="checkbox" checked={countIn} onChange={(e) => setCountIn(e.target.checked)} />
                    {t("One-bar count-in")}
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
                    {t("Monitor input (use headphones)")}
                  </label>
                  <div className="daw-input-meter" aria-hidden="true">
                    <i ref={inputMeter} />
                  </div>
                  <p className="daw-hint">{t("Arm a track with R in its header, then press Record. Audio lands on the first armed audio track and MIDI on the first armed MIDI track. Record with the loop on to capture one take per pass, then show the takes (T) and swipe across them to comp.")}</p>
                </>
              )}
            </details>
        ),
        mixer: ready ? (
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
            preview,
            commit,
            control,
            writing,
            level,
            menu: mixerContextMenu,
            tap: tapMix,
            audioContext: transport.current?.context,
            loadIr,
            loadAmpModel,
          }}
        />
        ) : null,
        room: (
        <section className="studio-room-panel" aria-label={t("Listening room")}>
          <div className="studio-room-top">
            <div>
              <h3>{t("Listening room")}</h3>
              <span>{session.tracks.filter((t) => t.kind === "audio").length}{" "}{t("sources · tracks set to 3D are placed here")}</span>
            </div>{" "}
            <Button
              variant="primary"
              disabled={!canEnter || !ready || inVR}
              onClick={() => {
                setError("");
                void room.current?.enter().catch((e) => setError(message(e)));
              }}
            >
              {inVR ? t("In headset") : t("Enter VR")}
            </Button>
          </div>
          <div className="studio-scene" ref={setRoomHost} style={roomHeight ? { height: roomHeight } : undefined}>
            {!roomReady && !roomError && (
              <div className="studio-scene-message">{error ? error : <LoadingStatus>{ready ? t("Preparing the 3D room…") : t("Opening your studio…")}</LoadingStatus>}</div>
            )}
            {roomError && <p className="studio-scene-message">{roomError}</p>}
          </div>
          <details className="studio-room-help">
            <summary>{t("Room controls")}</summary>
            <p>{t("Drag a source speaker to switch its track to 3D panning. Use the console and rack to mix, the playing surface to perform, and the shelf to add audio from the library. In VR, point and use the trigger to select gear or grab a source.")}</p>
            {!canEnter && <p>{t("Headset mode requires a WebXR browser on HTTPS or localhost.")}</p>}
          </details>
          {roomStrip && <RoomGearControls consoleId={roomConsole} changeConsole={setRoomConsole} finish={findGearSkin("console", gearSkins.console)?.name} strip={roomStrip} strips={roomStrips}
            select={setRoomStripId} edit={editRoomGear} instrument={roomInstrument ?? DEFAULT_ROOM_INSTRUMENT} selectInstrument={roomInstrumentTrack}
            instrumentMonitor={() => transport.current} active={active && ready}
            sample={usesSample(roomInstrument) ? roomInstrument?.sample ?? "" : undefined}
            samples={session.sources.filter((source) => source.kind !== "video")} setSample={changeRoomSample}
            note={(pitch, on) => roomNote(pitch, on, "room-panel")}
            midi={() => { roomInstrumentTrack(); void connectMidi("room"); }} midiNote={midiNote}
            recording={recording} record={recordRoomInstrument} />}
        </section>
        ),
        export: (
          <ExportPanel settings={bounceSettings} set={setBounceSettings} run={runBounce}
            busy={!!busy || !ready || !duration} last={lastBounce}
            hasLoop={session.loop.end > session.loop.start} save={saveBounce} saved={savedBounce}
            session={session} change={change} cover={cover} setCover={setCover} />
        ),
        keys: <KeyBindings overrides={keyOverrides} set={(next) => {
          setKeyOverrides(next);
          writeOverrides(next);
        }} />,
        markers: ready ? (
          <MarkersPanel markers={session.markers} sessionName={sessionName(session)} add={() => editCommand("marker")} seek={seek}
            rename={(id, name) => {
              const active = current.current;
              change({ ...active, markers: active.markers.map((marker) => marker.id === id ? { ...marker, name } : marker) }, "Rename marker");
            }}
            remove={(id) => {
              const active = current.current;
              change({ ...active, markers: active.markers.filter((marker) => marker.id !== id) }, "Delete marker");
            }} />
        ) : null,
        meters: ready ? <MetersPanel session={session} level={level} /> : null,
        history: <HistoryPanel history={history} undo={undo} />,
        restore: ready ? (() => {
          const audioClips = track?.clips.filter((c) => selection.clips.includes(c.id) && !isMidi(c)) ?? [];
          const restoreClip = audioClips[0] ?? null;
          const restoreSource = restoreClip ? session.sources.find((x) => x.id === restoreClip.sourceId) ?? null : null;
          const restoreRoot = restoreSource?.repair ? session.sources.find((x) => x.id === restoreSource.repair!.from) ?? restoreSource : restoreSource;
          return (
            <RestorePanel api={{
              session,
              clip: restoreRoot?.kind === "video" ? null : restoreClip,
              selected: audioClips.length,
              source: restoreSource,
              root: restoreRoot,
              audio: (id) => bank.current.get(id),
              busy: !!busy,
              apply: repairClips,
              audition,
              loop: session.loop.end > session.loop.start ? session.loop : null,
            }} />
          );
        })() : null,
        mastering: ready ? (
          <MasteringPanel api={{
            session,
            change,
            newId,
            render: (snap, o) => renderSession(snap, bank.current, { tail: releaseTail(snap), sampleRate: transport.current?.context.sampleRate, ...o }),
            audio: (id) => bank.current.get(id),
            addReference,
            reference: (buffer, gainDb, active) => transport.current?.setReference(buffer, gainDb, active),
            print: printAudio,
          }} />
        ) : null,
        analyser: <AnalyserPanel api={analyserApi} />,
        snapshots: (
          <SnapshotsPanel api={{
            session,
            track: selection.track,
            change,
            preview,
            commit,
            newId,
            select: (id) => select(id, []),
          }} />
        ),
        modulators: <ModulatorsPanel api={{ session, change, preview, commit, newId }} />,
        blocks: ready ? (
          <BlocksPanel api={{ session, cursor, change, newId, tap: tapMix, audioContext: transport.current?.context, bake: bakeBlock }} />
        ) : null,
        sounds: ready ? (
          <SoundDesigner api={{
            selected: (clip && !isMidi(clip) && session.sources.find((x) => x.id === clip.sourceId)?.sfx) || null,
            busy: !!busy,
            rate: transport.current?.context.sampleRate ?? 48000,
            place: placeSfx,
            audition,
          }} />
        ) : null,
        cliptools: ready ? <ClipToolsPanel api={editApi} /> : null,
        arrangetools: ready ? <ArrangeToolsPanel api={editApi} /> : null,
        speech: ready ? <SpeechPanel api={voiceApi} /> : null,
        pitch: ready ? <PitchPanel api={voiceApi} /> : null,
        capture: ready ? <CapturePanel api={recordApi} /> : null,
        post: ready ? <PostPanel api={recordApi} /> : null,
        collab: ready ? <CollabPanel api={recordApi} /> : null,
      }} />
      <ContextMenu menu={menu} close={() => setMenu(null)} />
      {namingTrack && (
        <NameDialog title={t("Rename track")} label={t("Track name")} action={t("Rename track")} initial={namingTrack.name} limit={100} required
          close={() => setNaming(null)}
          save={(name) => {
            if (name !== namingTrack.name) change(editTrack(current.current, namingTrack.id, { name }), "Rename track");
          }} />
      )}
      {namingClip && (
        <NameDialog title={t("Rename clip")} label={t("Clip name")} action={t("Rename clip")} initial={namingClip.name} limit={200} required
          close={() => setNaming(null)}
          save={(name) => {
            if (name !== namingClip.name) change(editClip(current.current, namingClip.id, { name }), "Rename clip");
          }} />
      )}
      {swappingClip && swappingPath && (
        <SwapSimilarDialog path={swappingPath} clipName={swappingClip.name || "Clip"} onClose={() => setSwapping(null)}
          onPick={(path) => {
            setSwapping(null);
            swapSound(swappingClip.id, path);
          }} />
      )}
    </section>
  );
}
export default SpatialStudio;
