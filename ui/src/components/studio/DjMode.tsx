import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { fetchExistingStems, mediaStreamUrl, type BrowseEntry } from "../../api/client";
import { Button } from "../../ui";
import { autoTrim } from "../../studio/dj/level";
import { carriedSettings, createDjControls, heardKey, newDeckState, type DeckFrame, type DeckState, type DjControlDispatch } from "../../studio/dj/controls";
import { recallTrack, rememberTrack } from "../../studio/dj/trackMemory";
import { DjEngine, type DeckId } from "../../studio/dj/engine";
import { crossfaderIndex, DECK_SLOTS, decksFor, MAX_CROSSFADERS, MAX_DECKS, maxCrossfaders, perDeck, phasePair, syncPartner, type CrossfaderSide } from "../../studio/dj/decks";
import { arrangement, crossfaderDecks, DJ_ARRANGEMENTS, DJ_SETUP_KEY, djItems, readDjSetup, saveDjLayout, withCrossfaders, withDeckCount, type DjSetup } from "../../studio/dj/djLayout";
import { normalizeLayout } from "../../studio/surfaceLayout";
import { ArrangeSurface } from "./ArrangeSurface";
import { NameDialog } from "./NameDialog";
import { estimateBpm } from "../../studio/dj/math";
import { detectBeatgrid } from "../../studio/dj/beatgrid";
import { detectKey } from "../../studio/dj/key";
import { fromDb } from "../../studio/model";
import { bandPeaks } from "../../studio/dj/bands";
import { waveformPeaks } from "../../studio/waveform";
import { DjDeckPanel, type DeckStemsControl } from "./DjDeckPanel";
import { DjLibrary } from "./DjLibrary";
import { DjMidiPanel } from "./DjMidiPanel";
import { DjAudioDevices, type HeadphoneCue } from "./DjAudioDevices";
import { EidolariumSends } from "./EidolariumSends";
import { SyncOutPanel } from "./SyncOutPanel";
import { OscOutPanel } from "./OscOutPanel";
import { deckReading, djControls, followedDeck } from "../../studio/syncOut";
import { djTapOptions, djTapSource } from "../../studio/eidolariumTaps";
import { clampKeyPair, DJ_PAIR_KEYS, keyPairDecks, keyPairs, phaseOffset, shortcutFor } from "../../studio/dj/phase";
import { DjChannelStrip, DjCrossfader, DjMasterSection } from "./DjMixer";
import "./dj.css";

type DeckStems = { files: { name: string; path: string }[]; playing: { name: string; level: number }[]; busy: boolean };
const NO_STEMS: DeckStems = { files: [], playing: [], busy: false };

const DjBoothPanel = lazy(() => import("./DjBoothPanel"));

type RecordingState = "idle" | "starting" | "recording" | "finishing";
type Reading = { frames: Record<DeckId, DeckFrame>; peak: number };
const STILL: DeckFrame = { playing: false, position: 0, level: 0 };
// Decoded audio is held as 32-bit floats. Larger tracks risk exhausting the tab's memory.
const MAX_DECODED_BYTES = 1024 ** 3;

/** Reads the duration from the file's headers without decoding it, or null when the browser cannot tell. */
function probeDuration(blob: Blob): Promise<number | null> {
  if (typeof Audio === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const element = new Audio();
    const finish = (value: number | null) => {
      window.clearTimeout(timer);
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    element.preload = "metadata";
    element.onloadedmetadata = () => finish(Number.isFinite(element.duration) ? element.duration : null);
    element.onerror = () => finish(null);
    element.src = url;
  });
}
const INITIAL: Reading = { frames: perDeck(() => STILL), peak: 0 };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const SURFACES = [
  { id: "dual-decks", name: "Dual decks" },
  { id: "club-mixer", name: "Club mixer" },
  { id: "performance-pads", name: "Performance pads" },
] as const;
const SURFACE_KEY = "audiotheca.dj.surface.v1";
const AUTO_LEVEL_KEY = "audiotheca.dj.autoLevel.v1";

function readAutoLevel() {
  try {
    return localStorage.getItem(AUTO_LEVEL_KEY) !== "off";
  } catch {
    return true;
  }
}
type Surface = typeof SURFACES[number]["id"];

function readSetup(surface: string): DjSetup {
  try {
    return readDjSetup(localStorage.getItem(DJ_SETUP_KEY), surface);
  } catch {
    return readDjSetup(null, surface);
  }
}
const itemName = (item: string) => item === "master" ? "Master" : item === "crossfader" ? "Crossfader"
  : crossfaderIndex(item) > 0 ? `Crossfader ${crossfaderIndex(item) + 1}`
  : item.startsWith("deck:") ? `Deck ${item.slice(5)}` : `Channel ${item.slice(6)}`;
const itemClass = (item: string) => "dj-item-" + (item.startsWith("deck:") ? "deck" : item.startsWith("strip:") ? "strip"
  : crossfaderIndex(item) >= 0 ? "crossfader" : item);
const CENTRED = Array.from({ length: MAX_CROSSFADERS }, () => 0);

function readSurface(): Surface {
  try {
    const saved = localStorage.getItem(SURFACE_KEY);
    return SURFACES.find(({ id }) => id === saved)?.id ?? "dual-decks";
  } catch {
    return "dual-decks";
  }
}

export default function DjMode({ active, onControls, onAddMix, mixImportPending }: {
  active: boolean;
  onControls?: (dispatch: DjControlDispatch | null) => void;
  onAddMix: (file: File) => void;
  mixImportPending: boolean;
}) {
  const engine = useRef<DjEngine | null>(null);
  const mounted = useRef(false);
  const activeNow = useRef(active);
  activeNow.current = active;
  const requests = useRef<Partial<Record<DeckId, AbortController>>>({});
  const [decks, setDecks] = useState<Record<DeckId, DeckState>>(() => perDeck(() => newDeckState()));
  const [stems, setStems] = useState<Record<DeckId, DeckStems>>(() => perDeck(() => NO_STEMS));
  const updateStems = (id: DeckId, patch: Partial<DeckStems>) => setStems((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const liveDecks = useRef(decks);
  const [reading, setReading] = useState(INITIAL);
  /** `crossfader` is the first crossfader; `crossfaders` holds every one. */
  const [levels, setLevels] = useState({ crossfader: 0, master: 1, booth: 1, crossfaders: CENTRED });
  const [boothOn, setBoothOn] = useState(false);
  const liveLevels = useRef(levels);
  const syncFollow = useRef<"auto" | DeckId>((() => {
    try {
      const saved = localStorage.getItem("audiotheca.dj.sync-follow");
      return DECK_SLOTS.find((id) => id === saved) ?? "auto";
    } catch {
      return "auto";
    }
  })());
  const { master, booth, crossfaders } = levels;
  const [sharpCrossfade, setSharpCrossfade] = useState(() => CENTRED.map(() => false));
  const [surface, setSurface] = useState(readSurface);
  const [setup, setSetup] = useState(() => readSetup(readSurface()));
  const liveSetup = useRef(setup);
  liveSetup.current = setup;
  const visible = useMemo(() => decksFor(setup.decks), [setup.decks]);
  const [keyPair, setKeyPair] = useState(0);
  const liveKeyPair = useRef(0);
  const shownKeyPair = clampKeyPair(keyPair, visible.length);
  const keyDecks = keyPairDecks(shownKeyPair, visible.length);
  const [arranging, setArranging] = useState(false);
  const [naming, setNaming] = useState(false);
  const [showBooth, setShowBooth] = useState(false);
  const [autoLevel, setAutoLevel] = useState(readAutoLevel);
  const autoLevelNow = useRef(autoLevel);
  autoLevelNow.current = autoLevel;
  const [externalInput, setExternalInput] = useState(false);
  const [libraryTracks, setLibraryTracks] = useState<BrowseEntry[]>([]);
  const [libraryIndex, setLibraryIndex] = useState(0);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState<RecordingState>("idle");
  const [mix, setMix] = useState<{ url: string; file: File } | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [keyLockAvailable, setKeyLockAvailable] = useState(false);
  const [headphones, setHeadphones] = useState<HeadphoneCue | null>(null);

  const [controls] = useState(() => createDjControls({
    active: () => mounted.current && activeNow.current,
    engine: () => engine.current,
    deck: (id) => liveDecks.current[id],
    updateDeck,
    updateMixer: (kind, value, index = 0) => {
      if (kind === "crossfader") {
        const all = liveLevels.current.crossfaders.map((position, n) => n === index ? value : position);
        liveLevels.current = { ...liveLevels.current, crossfaders: all, crossfader: all[0] };
      } else liveLevels.current = { ...liveLevels.current, [kind]: value };
      setLevels(liveLevels.current);
    },
    refresh,
    report: setError,
    partner: (id) => syncPartner(id, decksFor(liveSetup.current.decks), liveDecks.current,
      (other) => !!engine.current?.decks[other]?.playing, liveSetup.current.sides),
  }));

  function changeSetup(next: DjSetup) {
    const previous = liveSetup.current;
    liveSetup.current = next;
    setSetup(next);
    try { localStorage.setItem(DJ_SETUP_KEY, JSON.stringify(next)); } catch { /* Optional preference. */ }
    if (next.decks < previous.decks) {
      for (const id of decksFor(previous.decks).slice(next.decks)) {
        requests.current[id]?.abort();
        engine.current?.removeDeck(id);
        updateDeck(id, newDeckState());
        updateStems(id, NO_STEMS);
      }
      if (!decksFor(next.decks).includes(syncFollow.current as DeckId)) syncFollow.current = "auto";
    } else if (engine.current) {
      for (const id of decksFor(next.decks)) engine.current.deck(id);
    }
    if (next.faders !== previous.faders) for (const id of DECK_SLOTS) engine.current?.setSide(id, next.sides[id], next.faders[id]);
  }
  function setSide(id: DeckId, side: CrossfaderSide) {
    engine.current?.setSide(id, side);
    changeSetup({ ...liveSetup.current, sides: { ...liveSetup.current.sides, [id]: side } });
  }
  function setFader(id: DeckId, fader: number) {
    engine.current?.setSide(id, liveSetup.current.sides[id], fader);
    changeSetup({ ...liveSetup.current, faders: { ...liveSetup.current.faders, [id]: fader } });
  }
  /** Changes the crossfader count; the decks pair up again on the new set. */
  function setCrossfaderCount(count: number) {
    const next = withCrossfaders(liveSetup.current, count);
    for (const id of DECK_SLOTS) engine.current?.setSide(id, next.sides[id], next.faders[id]);
    changeSetup(next);
  }

  function currentEngine() {
    if (!engine.current) {
      const player = new DjEngine();
      for (const id of DECK_SLOTS) player.setSide(id, liveSetup.current.sides[id], liveSetup.current.faders[id]);
      for (const id of decksFor(liveSetup.current.decks)) player.deck(id);
      liveLevels.current.crossfaders.forEach((position, index) => player.setCrossfader(position, true, sharpCrossfade[index], index));
      player.setMaster(liveLevels.current.master);
      player.setBooth(liveLevels.current.booth);
      engine.current = player;
      void player.keyLockReady.then((ready) => {
        if (mounted.current && engine.current === player) setKeyLockAvailable(ready);
      });
    }
    return engine.current;
  }

  function updateDeck(id: DeckId, patch: Partial<DeckState>) {
    const current = liveDecks.current;
    const next = { ...current[id], ...patch };
    liveDecks.current = { ...current, [id]: next };
    setDecks(liveDecks.current);
    if ("bpm" in patch) engine.current?.decks[id]?.setTempo(next.bpm);
    if (!patch.track && next.track && (patch.cues || "bpm" in patch || "beatOrigin" in patch)) {
      rememberTrack(next.track.key, next.cues, next.bpm ? { bpm: next.bpm, firstBeat: next.beatOrigin ?? 0 } : undefined);
    }
  }

  function refresh() {
    const player = engine.current;
    if (!player) return;
    const shown = decksFor(liveSetup.current.decks);
    const frames = perDeck((id) => {
      const deck = shown.includes(id) ? player.decks[id] : undefined;
      return deck ? { position: deck.position, playing: deck.playing, level: deck.level() } : STILL;
    });
    const next = { frames, peak: player.peak() };
    setReading((current) => (
      current.peak === next.peak && DECK_SLOTS.every((id) =>
        current.frames[id].playing === next.frames[id].playing && current.frames[id].position === next.frames[id].position
        && current.frames[id].level === next.frames[id].level)
    ) ? current : next);
  }

  useEffect(() => {
    mounted.current = true;
    const pending = requests.current;
    return () => {
      mounted.current = false;
      controls.cancelPending();
      Object.values(pending).forEach((request) => request.abort());
      engine.current?.dispose();
      engine.current = null;
    };
  }, [controls]);
  useEffect(() => {
    if (!active || !onControls) return;
    onControls(controls.dispatch);
    return () => onControls(null);
  }, [active, controls, onControls]);
  useEffect(() => {
    if (active) {
      const timer = window.setInterval(refresh, 50);
      return () => window.clearInterval(timer);
    }
    controls.cancelPending();
    engine.current?.pause();
    engine.current?.stopRecording();
    setRecording((state) => state === "recording" ? "finishing" : state === "starting" ? "idle" : state);
    refresh();
  }, [active, controls]);
  useEffect(() => {
    if (!active) return;
    const press = (event: KeyboardEvent) => {
      const command = shortcutFor(event, liveKeyPair.current, liveSetup.current.decks);
      if (!command) return;
      if (command.type === "key-pair") {
        event.preventDefault();
        liveKeyPair.current = command.pair;
        setKeyPair(command.pair);
        return;
      }
      if (!liveDecks.current[(command as { deck: DeckId }).deck]?.track) return;
      event.preventDefault();
      void controls.dispatch(command);
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [active, controls]);
  useEffect(() => () => { if (mix) URL.revokeObjectURL(mix.url); }, [mix]);
  useEffect(() => {
    if (recording === "idle" && (!mix || downloaded)) return;
    const protectRecording = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protectRecording);
    return () => window.removeEventListener("beforeunload", protectRecording);
  }, [downloaded, mix, recording]);

  async function load(id: DeckId, key: string, name: string, read: (signal: AbortSignal) => Promise<Blob>) {
    requests.current[id]?.abort();
    const request = new AbortController();
    requests.current[id] = request;
    updateDeck(id, { loading: true });
    setError("");
    try {
      const player = currentEngine();
      const blob = await read(request.signal);
      if (request.signal.aborted) return;
      const limit = MAX_DECODED_BYTES / (player.context.sampleRate * 2 * 4);
      const seconds = await probeDuration(blob);
      if (request.signal.aborted) return;
      // Without a duration, assume no better than 4:1 compression of 16-bit stereo audio.
      const estimate = seconds ?? blob.size * 4 / (player.context.sampleRate * 2 * 2);
      if (estimate > limit) {
        throw new Error(`Decks hold up to ${Math.floor(limit / 60)} minutes of audio. Trim this file or add it to the Workstation instead.`);
      }
      const audio = await player.context.decodeAudioData(await blob.arrayBuffer());
      if (request.signal.aborted || !mounted.current) return;
      const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, index) => audio.getChannelData(index));
      const grid = detectBeatgrid(channels, audio.sampleRate);
      const bpm = grid?.bpm ?? estimateBpm(channels[0], audio.sampleRate);
      const musicalKey = detectKey(channels, audio.sampleRate);
      const saved = recallTrack(key, audio.duration);
      const trim = autoLevelNow.current ? autoTrim(channels) : 0;
      if (!decksFor(liveSetup.current.decks).includes(id)) return;
      player.deck(id).load(audio);
      // Only now are the old track's stems gone; a load that fails leaves them playing, with their controls.
      updateStems(id, NO_STEMS);
      player.deck(id).setTrim(fromDb(trim));
      updateDeck(id, {
        ...newDeckState(),
        ...carriedSettings(liveDecks.current[id]),
        trim,
        key: musicalKey,
        track: { key, name, duration: audio.duration, peaks: waveformPeaks(audio, Math.max(110, Math.min(24000, Math.ceil(audio.duration * 30)))),
          bands: bandPeaks(channels, audio.sampleRate) },
        bpm: saved.grid?.bpm ?? bpm,
        beatOrigin: saved.grid?.firstBeat ?? grid?.firstBeat ?? null,
        cues: saved.cues,
      });
      refresh();
    } catch (err) {
      if (!request.signal.aborted && mounted.current) setError(`Deck ${id} could not load ${name}. ${errorText(err)}`);
    } finally {
      if (!request.signal.aborted && mounted.current) updateDeck(id, { loading: false });
      if (requests.current[id] === request) delete requests.current[id];
    }
  }

  function unlockAudio() {
    try {
      const player = currentEngine();
      void player.context.resume().catch((problem) => {
        if (mounted.current && activeNow.current && engine.current === player) setError(errorText(problem));
      });
    } catch (problem) {
      setError(errorText(problem));
    }
  }

  async function record() {
    const player = engine.current;
    if (!player) return;
    setError("");
    setRecording("starting");
    try {
      await player.context.resume();
      if (!mounted.current || !activeNow.current || engine.current !== player) return;
      setRecording("recording");
      player.startRecording((result) => {
        if (!mounted.current) return;
        setRecording("idle");
        if (result instanceof Error) setError(result.message);
        else if (!result.size) setError("The browser did not capture audio.");
        else {
          const extension = result.type.includes("ogg") ? "ogg" : result.type.includes("mp4") ? "m4a" : "webm";
          setDownloaded(false);
          const file = new File([result], `Audiotheca DJ mix.${extension}`, { type: result.type });
          setMix({ url: URL.createObjectURL(file), file });
        }
      });
    } catch (err) {
      if (mounted.current) {
        setRecording("idle");
        setError(errorText(err));
      }
    }
  }

  const loaded = visible.some((id) => decks[id].track) || externalInput;
  function toggleRecording() {
    if (recording === "recording") {
      setRecording("finishing");
      engine.current?.stopRecording();
    } else if (loaded && recording === "idle" && typeof MediaRecorder !== "undefined") void record();
  }
  function loadLibraryTrack(id: DeckId, entry: BrowseEntry) {
    const key = "lib:" + entry.path;
    void load(id, key, entry.name, async (signal) => {
      const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include", signal });
      if (!response.ok) throw new Error("Library returned HTTP " + response.status + ".");
      return response.blob();
    }).then(async () => {
      if (liveDecks.current[id]?.track?.key !== key) return;
      try {
        const found = await fetchExistingStems(entry.path);
        if (mounted.current && liveDecks.current[id]?.track?.key === key) updateStems(id, { files: found.stems });
      } catch {
        // Stems are optional; the deck plays the full track either way.
      }
    });
  }
  async function playStems(id: DeckId) {
    const key = liveDecks.current[id]?.track?.key;
    const files = stems[id].files;
    if (!key || !files.length) return;
    updateStems(id, { busy: true });
    setError("");
    try {
      const player = currentEngine();
      const buffers = await Promise.all(files.map(async (file) => {
        const response = await fetch(await mediaStreamUrl(file.path), { credentials: "include" });
        if (!response.ok) throw new Error("Library returned HTTP " + response.status + ".");
        return { name: file.name, buffer: await player.context.decodeAudioData(await (await response.blob()).arrayBuffer()) };
      }));
      if (!mounted.current || liveDecks.current[id]?.track?.key !== key) return;
      player.deck(id).loadStems(buffers);
      updateStems(id, { playing: buffers.map(({ name }) => ({ name, level: 1 })) });
    } catch (err) {
      if (mounted.current) setError(`Deck ${id} could not load its stems. ${errorText(err)}`);
    } finally {
      if (mounted.current) updateStems(id, { busy: false });
    }
  }
  function stemControl(id: DeckId): DeckStemsControl {
    const state = stems[id];
    return {
      available: state.files.length,
      playing: state.playing,
      busy: state.busy,
      load: () => void playStems(id),
      clear: () => {
        engine.current?.decks[id]?.clearStems();
        updateStems(id, { playing: [] });
      },
      setLevel: (name, level) => {
        engine.current?.decks[id]?.setStemLevel(name, level);
        updateStems(id, { playing: state.playing.map((stem) => (stem.name === name ? { ...stem, level } : stem)) });
      },
    };
  }
  const boothTrack = libraryTracks[libraryIndex];
  /** The followed deck's clock, for MIDI sync and OSC out. */
  const readDjClock = () => {
    const player = engine.current;
    const clock = (id: DeckId) => {
      const d = liveDecks.current[id];
      return { playing: !!player?.decks[id]?.playing, position: player?.decks[id]?.position ?? 0, bpm: d.bpm, speed: d.speed, beatOrigin: d.beatOrigin };
    };
    const shown = decksFor(liveSetup.current.decks);
    const decks = Object.fromEntries(shown.map((id) => [id, clock(id)])) as Partial<Record<DeckId, ReturnType<typeof clock>>>;
    return deckReading(clock(followedDeck(decks, syncFollow.current,
      (id) => liveLevels.current.crossfaders[liveSetup.current.faders[id]] ?? 0, liveSetup.current.sides)));
  };
  const readDjControls = () => {
    const deck = (id: DeckId) => ({ ...liveDecks.current[id], playing: !!engine.current?.decks[id]?.playing });
    return djControls({ ...liveLevels.current, crossfaders: liveLevels.current.crossfaders.slice(0, liveSetup.current.crossfaders), decks: Object.fromEntries(decksFor(liveSetup.current.decks).map((id) => [id, deck(id)])) });
  };
  const recorderControls = (
    <div className="dj-recording">
      <p className="dj-muted" aria-live="polite">
        {recording === "recording"
          ? "Recording the master mix."
          : recording === "finishing" || recording === "starting"
            ? ""
            : mix
              ? "The recording is ready to add to the Workstation as an editable audio clip."
              : loaded
                ? "Record the master mix to add it to the Workstation timeline or download it."
                : "Load a deck or connect a line input to record a mix."}
      </p>
      <div className="dj-mix-actions">
        {recording === "recording" ? (
          <Button size="sm" variant="danger" onClick={toggleRecording}>Stop mix recording</Button>
        ) : (
          <Button size="sm" disabled={!loaded || recording !== "idle" || typeof MediaRecorder === "undefined"} onClick={toggleRecording}>
            {recording === "finishing" ? "Finalizing mix…" : recording === "starting" ? "Starting recording…" : "Record mix"}
          </Button>
        )}
        {mix && <>
          <Button size="sm" disabled={mixImportPending || recording !== "idle"} onClick={() => onAddMix(mix.file)}>
            {mixImportPending ? "Adding mix…" : "Add mix to Workstation timeline"}
          </Button>
          <a href={mix.url} download={mix.file.name} onClick={() => setDownloaded(true)}>Download mix</a>
        </>}
      </div>
    </div>
  );
  const stripIds = (layout: DjSetup["layout"]) => layout.rows.map((row) => row.groups.map((group) => [group.name ?? "", group.items]));
  const pair = phasePair(visible, setup.sides, setup.faders);
  const layoutChoice = DJ_ARRANGEMENTS.find((preset) => JSON.stringify(stripIds(preset.build(visible, setup.sides, setup.crossfaders))) === JSON.stringify(stripIds(setup.layout)))?.id
    ?? setup.saved.find((saved) => saved.decks === setup.decks && saved.crossfaders === setup.crossfaders
      && JSON.stringify(stripIds(saved.layout)) === JSON.stringify(stripIds(setup.layout)))?.name
    ?? "";
  function chooseLayout(value: string) {
    const preset = DJ_ARRANGEMENTS.find((entry) => entry.id === value);
    if (preset) return changeSetup({ ...liveSetup.current, layout: preset.build(visible, liveSetup.current.sides, liveSetup.current.crossfaders) });
    const saved = setup.saved.find((entry) => entry.name === value);
    if (!saved) return;
    const resized = withCrossfaders(withDeckCount(liveSetup.current, saved.decks), saved.crossfaders);
    changeSetup({ ...resized, layout: normalizeLayout(saved.layout, djItems(decksFor(saved.decks), resized.crossfaders)) });
  }
  function renderItem(item: string) {
    if (item === "master") {
      return <DjMasterSection peak={reading.peak} master={master} booth={booth} boothOn={boothOn} dispatch={controls.dispatch} recorder={recorderControls} pair={pair}
        phase={pair ? phaseOffset(
          { position: reading.frames[pair[0]].position, bpm: decks[pair[0]].bpm, origin: decks[pair[0]].beatOrigin },
          { position: reading.frames[pair[1]].position, bpm: decks[pair[1]].bpm, origin: decks[pair[1]].beatOrigin }) : null} />;
    }
    const xf = crossfaderIndex(item);
    if (xf >= 0) {
      return <DjCrossfader crossfader={crossfaders[xf]} sharpCrossfade={sharpCrossfade[xf]} dispatch={controls.dispatch}
        index={xf} count={setup.crossfaders}
        left={crossfaderDecks(setup, visible, xf, "left")} right={crossfaderDecks(setup, visible, xf, "right")}
        onCurve={(sharp) => {
          setSharpCrossfade((all) => all.map((value, n) => n === xf ? sharp : value));
          engine.current?.setCrossfader(liveLevels.current.crossfaders[xf], false, sharp, xf);
        }} />;
    }
    const id = item.slice(item.indexOf(":") + 1) as DeckId;
    if (item.startsWith("strip:")) {
      return <DjChannelStrip id={id} state={decks[id]} level={reading.frames[id].level} dispatch={controls.dispatch} headphones={headphones}
        side={setup.sides[id]} onSide={visible.length > 1 || setup.sides[id] !== "left" ? (side) => setSide(id, side) : undefined}
        fader={setup.faders[id]} crossfaders={setup.crossfaders} onFader={(fader) => setFader(id, fader)} />;
    }
    const partner = syncPartner(id, visible, decks, (other) => reading.frames[other].playing, setup.sides);
    const other = partner ? decks[partner] : null;
    return (
      <DjDeckPanel id={id} state={decks[id]} frame={reading.frames[id]} partner={partner}
        otherBpm={other?.bpm ? other.bpm * other.speed : null}
        otherKey={other?.track ? heardKey(other) : null} keyLockAvailable={keyLockAvailable}
        load={(file) => void load(id, `file:${file.name}:${file.size}`, file.name, async () => file)}
        dispatch={controls.dispatch} stems={stemControl(id)} />
    );
  }

  return (
    <section className="dj-mode" aria-label="DJ mode" data-surface={surface}>
      <div className="dj-toolbar">
        <label className="dj-field dj-surface-picker">
          <span>DJ surface</span>
          <select value={surface} onChange={(event) => {
            const next = SURFACES.find(({ id }) => id === event.target.value)?.id;
            if (!next) return;
            setSurface(next);
            try { localStorage.setItem(SURFACE_KEY, next); } catch { /* Optional preference. */ }
            changeSetup({ ...liveSetup.current, layout: arrangement(next).build(visible, liveSetup.current.sides, liveSetup.current.crossfaders) });
          }}>
            {SURFACES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="dj-field">
          <span>Decks</span>
          <select aria-label="Number of decks" value={setup.decks} onChange={(event) => changeSetup(withDeckCount(liveSetup.current, Number(event.target.value)))}>
            {Array.from({ length: MAX_DECKS }, (_, n) => n + 1).map((count) => <option key={count} value={count}>{count}</option>)}
          </select>
        </label>
        {maxCrossfaders(setup.decks) > 1 && (
          <label className="dj-field" title="A crossfader for each pair of decks: A and B on the first, C and D on the second">
            <span>Crossfaders</span>
            <select aria-label="Number of crossfaders" value={setup.crossfaders} onChange={(event) => setCrossfaderCount(Number(event.target.value))}>
              {Array.from({ length: maxCrossfaders(setup.decks) }, (_, n) => n + 1).map((count) => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
        )}
        <label className="dj-field">
          <span>Layout</span>
          <select aria-label="DJ layout" value={layoutChoice} onChange={(event) => chooseLayout(event.target.value)}>
            {!layoutChoice && <option value="">Custom</option>}
            <optgroup label="Built in">
              {DJ_ARRANGEMENTS.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
            </optgroup>
            {!!setup.saved.length && (
              <optgroup label="Saved">
                {setup.saved.map((saved) => <option key={saved.name} value={saved.name}>{saved.name} ({saved.decks} {saved.decks === 1 ? "deck" : "decks"})</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <Button size="sm" aria-pressed={arranging} onClick={() => setArranging(!arranging)}
          title="Move decks, channels, the master section and the crossfader, and group them">
          {arranging ? "Done arranging" : "Arrange"}
        </Button>
        {arranging && <Button size="sm" onClick={() => setNaming(true)}>Save layout…</Button>}
        {arranging && setup.saved.some((saved) => saved.name === layoutChoice) && (
          <Button size="sm" variant="ghost" onClick={() => changeSetup({ ...liveSetup.current, saved: liveSetup.current.saved.filter((saved) => saved.name !== layoutChoice) })}>
            Delete saved layout
          </Button>
        )}
        <label className="dj-field dj-auto-level" title="Set each deck's trim from the track's loudness when it loads">
          <input type="checkbox" checked={autoLevel} onChange={(event) => {
            const enabled = event.target.checked;
            setAutoLevel(enabled);
            try { localStorage.setItem(AUTO_LEVEL_KEY, enabled ? "on" : "off"); } catch { /* Optional preference. */ }
          }} />
          <span>Auto-level tracks</span>
        </label>
        <details className="dj-keys">
          <summary>
            Keyboard
            {visible.length > 2 && <span className="dj-keys-pair" aria-live="polite"> · {keyDecks.length > 1 ? "Decks" : "Deck"} {keyDecks.join(" and ")}</span>}
          </summary>
          <table>
            <thead><tr><th scope="col">Action</th>{keyDecks.map((id) => <th key={id} scope="col">Deck {id}</th>)}</tr></thead>
            <tbody>
              <tr><th scope="row">Play or pause</th><td><kbd>Q</kbd></td>{keyDecks.length > 1 && <td><kbd>P</kbd></td>}</tr>
              <tr><th scope="row">Cue</th><td><kbd>W</kbd></td>{keyDecks.length > 1 && <td><kbd>O</kbd></td>}</tr>
              <tr><th scope="row">Loop</th><td><kbd>E</kbd></td>{keyDecks.length > 1 && <td><kbd>I</kbd></td>}</tr>
              <tr><th scope="row">Hot cues 1–4</th><td><kbd>1</kbd>–<kbd>4</kbd></td>{keyDecks.length > 1 && <td><kbd>7</kbd>–<kbd>0</kbd></td>}</tr>
              {visible.length > 2 && Array.from({ length: keyPairs(visible.length) }, (_, pair) => (
                <tr key={pair} data-current={pair === shownKeyPair || undefined}>
                  <th scope="row">Keys play {keyPairDecks(pair, visible.length).join(" and ")}</th>
                  <td colSpan={2}><kbd>{DJ_PAIR_KEYS[pair].toUpperCase()}</kbd>{pair === shownKeyPair && " (now)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
        <DjMidiPanel active={active} dispatch={controls.dispatch} unlockAudio={unlockAudio} decks={visible} crossfaders={setup.crossfaders} />
        <Button size="sm" aria-expanded={showBooth} onClick={() => setShowBooth(!showBooth)}>
          {showBooth ? "Close 3D DJ booth" : "Open 3D DJ booth"}
        </Button>
      </div>
      <DjAudioDevices active={active} getPlayer={currentEngine} onInput={setExternalInput} onCue={setHeadphones} onBooth={setBoothOn} decks={visible} />
      <EidolariumSends heading="Send to Eidolarium" storageKey="audiotheca.dj.eidolarium-sends.v1" options={djTapOptions(visible)}
        getContext={() => currentEngine().context} rewire={visible.join("")}
        attach={(source, input) => {
          const tap = djTapSource(source);
          // A send left pointing at a deck that is no longer shown must not bring the deck back.
          if (!tap || (typeof tap === "object" && !decksFor(liveSetup.current.decks).includes(tap.deck))) return () => undefined;
          return currentEngine().tap(tap, input);
        }} />
      <SyncOutPanel heading="Sync out (MIDI clock and time code)" storageKey="audiotheca.dj.sync-out.v1"
        read={readDjClock} controls={readDjControls}>
        <label>
          <span>Follow deck</span>
          <select defaultValue={syncFollow.current} onChange={(e) => {
            syncFollow.current = e.target.value as "auto" | DeckId;
            try { localStorage.setItem("audiotheca.dj.sync-follow", syncFollow.current); } catch { /* Optional preference. */ }
          }}>
            <option value="auto">Playing deck (crossfader side when several play)</option>
            {visible.map((id) => <option key={id} value={id}>Deck {id}</option>)}
          </select>
        </label>
      </SyncOutPanel>
      <OscOutPanel storageKey="audiotheca.dj.osc-out.v1" read={readDjClock} controls={readDjControls} />
      <ArrangeSurface className="dj-stage" layout={setup.layout} editing={arranging} label="DJ stage"
        itemLabel={itemName} itemClass={itemClass} renderItem={renderItem}
        onChange={(layout) => changeSetup({ ...liveSetup.current, layout })} />
      {naming && <NameDialog title="Save DJ layout" label="DJ layout name" action="Save" limit={40} required
        initial={layoutChoice && !DJ_ARRANGEMENTS.some((preset) => preset.id === layoutChoice) ? layoutChoice : ""}
        close={() => setNaming(false)}
        save={(name) => { changeSetup(saveDjLayout(liveSetup.current, name)); setNaming(false); }} />}
      {active && showBooth && <Suspense fallback={<p role="status">Opening DJ booth…</p>}>
        <DjBoothPanel state={{ surface, recording: recording === "recording",
          decks: visible.map((id) => ({ id, track: decks[id].track?.name ?? "", playing: reading.frames[id].playing })),
          crossfaders: crossfaders.slice(0, setup.crossfaders).map((value, xf) => ({ value,
            left: crossfaderDecks(setup, visible, xf, "left"), right: crossfaderDecks(setup, visible, xf, "right") })),
          librarySelection: boothTrack?.name ?? "" }}
          actions={{
            dispatch: controls.dispatch, record: toggleRecording,
            libraryStep: (step) => {
              if (libraryTracks.length) setLibraryIndex((index) => (index + step + libraryTracks.length) % libraryTracks.length);
            },
            libraryLoad: (deck) => { if (boothTrack) loadLibraryTrack(deck, boothTrack); },
          }} />
      </Suspense>}
      {error && <p className="dj-error" role="alert">{error}</p>}
      <DjLibrary load={loadLibraryTrack} decks={visible} share={(tracks) => {
        setLibraryTracks(tracks);
        setLibraryIndex((index) => Math.min(index, Math.max(0, tracks.length - 1)));
      }} />
    </section>
  );
}
