import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { fetchDjTrackMarkers, fetchExistingStems, mediaStreamUrl, type BrowseEntry } from "../../api/client";
import { DjCollection, libraryKey, type DjSet, type SetEntry } from "../../studio/dj/collection";
import { cueSheet, mixOffsets, PlayTracker, tracklistText, type OnAir } from "../../studio/dj/history";
import { detectPhrases, energyLevel } from "../../studio/dj/energy";
import { AutomixRunner, DEFAULT_AUTOMIX, type AutomixOptions, type AutomixStatus, type QueueItem } from "../../studio/dj/automix";
import { suggest } from "../../studio/dj/suggest";
import { camelotName } from "../../studio/dj/key";
import { crossfaderGain } from "../../studio/dj/decks";
import { CUE_SLOTS } from "../../studio/dj/controls";
import { DjHistory } from "./DjHistory";
import { DjSuggestions } from "./DjSuggestions";
import { DjAutomix } from "./DjAutomix";
import { DjSampler } from "./DjSampler";
import { DjTimecode } from "./DjTimecode";
import { DjVisuals, type VisualDeck } from "./DjVisuals";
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
import { download } from "./studioPrefs";
import "./dj.css";

import { t } from "../../i18n";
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

export type MixMarker = { time: number; name: string };

export default function DjMode({ active, onControls, onAddMix, mixImportPending }: {
  active: boolean;
  onControls?: (dispatch: DjControlDispatch | null) => void;
  /** Adds the recorded mix to the Workstation, with a marker at each track. */
  onAddMix: (file: File, markers?: MixMarker[]) => void;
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
  const sharpCrossfadeNow = useRef(sharpCrossfade);
  sharpCrossfadeNow.current = sharpCrossfade;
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
  const [mix, setMix] = useState<{ url: string; file: File; started: number; ended: number } | null>(null);
  const recordingStarted = useRef(0);
  const [collection, setCollection] = useState<DjCollection | null>(null);
  const liveCollection = useRef<DjCollection | null>(null);
  const [collectionVersion, setCollectionVersion] = useState(0);
  const tracker = useRef(new PlayTracker());
  const currentSet = useRef<DjSet | null>(null);
  const [currentSetId, setCurrentSetId] = useState<string | null>(null);
  const [queue, setQueueState] = useState<QueueItem[]>([]);
  const liveQueue = useRef<QueueItem[]>([]);
  const [automixOptions, setAutomixOptions] = useState<AutomixOptions>(DEFAULT_AUTOMIX);
  const [automixStatus, setAutomixStatus] = useState<AutomixStatus>({ phase: "off" });
  const [quantize, setQuantize] = useState(true);
  const liveQuantize = useRef(true);
  liveQuantize.current = quantize;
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
    clock: () => leadingClock(),
    quantize: () => liveQuantize.current,
    updateMix: () => setMixVersion((n) => n + 1),
  }));
  const [, setMixVersion] = useState(0);

  function leadingClock() {
    const id = leadingDeck();
    const deck = id ? engine.current?.decks[id] : undefined;
    const state = id ? liveDecks.current[id] : null;
    return deck && state?.track ? { position: deck.position, bpm: state.bpm, origin: state.beatOrigin, speed: state.speed } : null;
  }

  /** The deck heard most: playing, by its channel and crossfader level. */
  function leadingDeck(): DeckId | null {
    const player = engine.current;
    let best: DeckId | null = null;
    let loudest = -1;
    for (const id of decksFor(liveSetup.current.decks)) {
      const state = liveDecks.current[id];
      if (!state.track) continue;
      const gain = (player?.decks[id]?.playing ? 1 : 0.001) * audibleGain(id);
      if (gain > loudest) {
        loudest = gain;
        best = id;
      }
    }
    return best;
  }
  function audibleGain(id: DeckId) {
    const fader = liveSetup.current.faders[id];
    return liveDecks.current[id].volume * crossfaderGain(liveSetup.current.sides[id], liveLevels.current.crossfaders[fader] ?? 0, sharpCrossfadeNow.current[fader]);
  }

  function setQueue(next: QueueItem[]) {
    liveQueue.current = next;
    setQueueState(next);
  }
  function queueEntry(entry: BrowseEntry) {
    setQueue([...liveQueue.current, { key: libraryKey(entry.path), name: entry.name, path: entry.path }]);
  }

  /** Adds a play to the set (starting one if needed) and to the track's play count. */
  function logPlay(entry: SetEntry) {
    const store = liveCollection.current;
    let set = currentSet.current;
    if (!set) {
      set = { id: `set-${entry.at}`, started: entry.at, ended: null, entries: [] };
      currentSet.current = set;
      setCurrentSetId(set.id);
    }
    set.entries = [...set.entries, entry];
    if (store) {
      void store.saveSet({ ...set });
      const known = store.track(entry.trackKey);
      void store.updateTracks([{ key: entry.trackKey, name: entry.name, ...(entry.path ? { path: entry.path } : {}), plays: (known?.plays ?? 0) + 1, lastPlayed: entry.at }]);
    } else setCollectionVersion((n) => n + 1);
  }
  function newSet() {
    const set = currentSet.current;
    if (set) void liveCollection.current?.saveSet({ ...set, ended: Date.now() });
    currentSet.current = null;
    setCurrentSetId(null);
    tracker.current.reset();
  }
  function trackPlays() {
    const player = engine.current;
    if (!player) return;
    const master = liveLevels.current.master;
    const decks: OnAir[] = [];
    for (const id of decksFor(liveSetup.current.decks)) {
      const state = liveDecks.current[id];
      const deck = player.decks[id];
      if (!state.track || !deck) continue;
      decks.push({
        deck: id, trackKey: state.track.key, name: state.track.name, gain: audibleGain(id) * master, playing: deck.playing,
        bpm: state.bpm ? state.bpm * state.speed : null, key: state.key ? camelotName(heardKey(state)!) : null,
        ...(state.track.key.startsWith("lib:") ? { path: state.track.key.slice(4) } : {}), duration: state.track.duration,
      });
    }
    for (const entry of tracker.current.tick(Date.now(), decks)) logPlay(entry);
  }

  const [automix] = useState(() => new AutomixRunner({
    pair: () => {
      const pair = phasePair(decksFor(liveSetup.current.decks), liveSetup.current.sides, liveSetup.current.faders);
      if (!pair || liveSetup.current.sides[pair[0]] !== "left" || liveSetup.current.sides[pair[1]] !== "right") return null;
      return { left: pair[0], right: pair[1], crossfader: liveSetup.current.faders[pair[0]] };
    },
    deck: (id) => liveDecks.current[id],
    frame: (id) => ({ position: engine.current?.decks[id]?.position ?? 0, playing: !!engine.current?.decks[id]?.playing }),
    load: async (id, item) => {
      await loadLibraryTrack(id, { name: item.name, path: item.path, is_dir: false, size: null });
      return liveDecks.current[id]?.track?.key === item.key;
    },
    dispatch: (command) => controls.dispatch(command),
    next: () => {
      const [first, ...rest] = liveQueue.current;
      if (first) {
        setQueue(rest);
        return first;
      }
      if (!automix.options.smartFill) return null;
      const store = liveCollection.current;
      const lead = leadingDeck();
      const state = lead ? liveDecks.current[lead] : null;
      if (!store || !state?.track) return null;
      const played = new Set([...(currentSet.current?.entries ?? []).map((entry) => entry.trackKey),
        ...decksFor(liveSetup.current.decks).map((id) => liveDecks.current[id].track?.key ?? "")]);
      const [best] = suggest({ bpm: state.bpm ? state.bpm * state.speed : null, musicalKey: heardKey(state), energy: state.energy },
        [...store.tracks.values()].filter((track) => track.path), { exclude: played, limit: 1 });
      return best ? { key: best.track.key, name: best.track.name, path: best.track.path! } : null;
    },
    report: setError,
    changed: () => setAutomixStatus(automix.status),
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
    let next = { ...current[id], ...patch };
    const regrid = !patch.track && ("bpm" in patch || "beatOrigin" in patch);
    if (regrid && next.track?.bands) next = { ...next, phrases: detectPhrases(next.track.bands, next.track.duration, next.bpm, next.beatOrigin) };
    liveDecks.current = { ...current, [id]: next };
    setDecks(liveDecks.current);
    if ("bpm" in patch) engine.current?.decks[id]?.setTempo(next.bpm);
    if (!patch.track && next.track && (patch.cues || regrid)) {
      rememberTrack(next.track.key, next.cues, next.bpm ? { bpm: next.bpm, firstBeat: next.beatOrigin ?? 0 } : undefined);
      void liveCollection.current?.updateTracks([{ key: next.track.key, name: next.track.name, cues: next.cues,
        bpm: next.bpm, firstBeat: next.beatOrigin, phrases: next.phrases }]);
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
    let unsubscribe = () => undefined as void;
    let cancelled = false;
    void DjCollection.open().catch(() => DjCollection.memory()).then((store) => {
      if (cancelled) return;
      liveCollection.current = store;
      setCollection(store);
      unsubscribe = store.subscribe(() => setCollectionVersion((n) => n + 1));
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      trackPlays();
      if (automix.running && engine.current) void automix.tick(engine.current.context.currentTime);
    }, 100);
    return () => window.clearInterval(timer);
    // trackPlays and the runner read live refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, automix]);
  useEffect(() => {
    if (!active && automix.running) void automix.stop();
  }, [active, automix]);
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
      const saved = recallTrack(key, audio.duration);
      const stored = liveCollection.current?.track(key);
      // A key brought in from DJ software wins over the estimate, as its grid and cues do.
      const importedKey = stored?.source && stored.source !== "analysed" ? stored.musicalKey : null;
      const musicalKey = importedKey ? { ...importedKey, confidence: 1 } : detectKey(channels, audio.sampleRate);
      const inRange = (value: unknown): value is number => typeof value === "number" && value >= 0 && value < audio.duration;
      const storedCues = CUE_SLOTS.map((_, index) => inRange(stored?.cues?.[index]) ? stored!.cues![index] as number : null);
      const cues = saved.cues.some((cue) => cue !== null) ? saved.cues : storedCues;
      const storedGrid = stored?.bpm && stored.bpm >= 30 && stored.bpm <= 300 && stored.source && stored.source !== "analysed"
        ? { bpm: stored.bpm, firstBeat: inRange(stored.firstBeat) ? stored.firstBeat : 0 } : undefined;
      const bands = bandPeaks(channels, audio.sampleRate);
      const trackBpm = saved.grid?.bpm ?? storedGrid?.bpm ?? bpm;
      const origin = saved.grid?.firstBeat ?? storedGrid?.firstBeat ?? grid?.firstBeat ?? null;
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
          bands },
        bpm: trackBpm,
        beatOrigin: origin,
        cues,
        cueNames: CUE_SLOTS.map((_, index) => stored?.cueNames?.[index] ?? null),
        energy: energyLevel(bands),
        phrases: detectPhrases(bands, audio.duration, trackBpm, origin),
        ...(stored?.cuePoint !== undefined && stored.cuePoint !== null && inRange(stored.cuePoint) ? { cuePoint: stored.cuePoint } : {}),
      });
      const loadedState = liveDecks.current[id];
      void liveCollection.current?.updateTracks([{
        key, name, ...(key.startsWith("lib:") ? { path: key.slice(4) } : {}), duration: audio.duration,
        bpm: loadedState.bpm, firstBeat: loadedState.beatOrigin, energy: loadedState.energy, phrases: loadedState.phrases,
        musicalKey: musicalKey ? { tonic: musicalKey.tonic, mode: musicalKey.mode } : null, analysedAt: Date.now(),
        ...(stored?.source ? {} : { source: "analysed" as const }),
      }]);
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
      recordingStarted.current = Date.now();
      player.startRecording((result) => {
        if (!mounted.current) return;
        setRecording("idle");
        if (result instanceof Error) setError(result.message);
        else if (!result.size) setError("The browser did not capture audio.");
        else {
          const extension = result.type.includes("ogg") ? "ogg" : result.type.includes("mp4") ? "m4a" : "webm";
          setDownloaded(false);
          const file = new File([result], `Audiotheca DJ mix.${extension}`, { type: result.type });
          setMix({ url: URL.createObjectURL(file), file, started: recordingStarted.current, ended: Date.now() });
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
    return load(id, key, entry.name, async (signal) => {
      const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include", signal });
      if (!response.ok) throw new Error("Library returned HTTP " + response.status + ".");
      return response.blob();
    }).then(async () => {
      if (liveDecks.current[id]?.track?.key !== key) return;
      if (!liveDecks.current[id].cues.some((cue) => cue !== null)) void readSeratoMarkers(id, key, entry.path);
      try {
        const found = await fetchExistingStems(entry.path);
        if (mounted.current && liveDecks.current[id]?.track?.key === key) updateStems(id, { files: found.stems });
      } catch {
        // Stems are optional; the deck plays the full track either way.
      }
    });
  }
  /** Analyses library tracks in the background for suggestions and automix: tempo, grid, key, energy and phrases. */
  async function analyseTracks(entries: BrowseEntry[], progress: (done: number, total: number) => void, signal: AbortSignal) {
    const store = liveCollection.current;
    if (!store) return 0;
    const todo = entries.filter((entry) => !entry.is_dir && !store.track(libraryKey(entry.path))?.analysedAt);
    const player = currentEngine();
    let done = 0;
    let failed = 0;
    for (const entry of todo) {
      if (signal.aborted || !mounted.current) break;
      progress(done, todo.length);
      try {
        const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include", signal });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const blob = await response.blob();
        // Long files (DJ mixes, podcasts) are left out: they are not next-track material.
        if (blob.size > 200 * 1024 * 1024) throw new Error("too large");
        const audio = await player.context.decodeAudioData(await blob.arrayBuffer());
        if (signal.aborted) break;
        const channels = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, index) => audio.getChannelData(index));
        const grid = detectBeatgrid(channels, audio.sampleRate);
        const tempo = grid?.bpm ?? estimateBpm(channels[0], audio.sampleRate);
        const found = detectKey(channels, audio.sampleRate);
        const bands = bandPeaks(channels, audio.sampleRate);
        const key = libraryKey(entry.path);
        const known = store.track(key);
        const keepGrid = known?.source && known.source !== "analysed" && known.bpm;
        await store.updateTracks([{
          key, name: entry.name, path: entry.path, duration: audio.duration,
          bpm: keepGrid ? known.bpm : tempo, firstBeat: keepGrid ? known.firstBeat : grid?.firstBeat ?? null,
          musicalKey: known?.musicalKey ?? (found ? { tonic: found.tonic, mode: found.mode } : null),
          energy: energyLevel(bands), phrases: detectPhrases(bands, audio.duration, keepGrid ? known.bpm! : tempo, keepGrid ? known.firstBeat ?? 0 : grid?.firstBeat ?? null),
          analysedAt: Date.now(), ...(known?.source ? {} : { source: "analysed" as const }),
        }]);
      } catch {
        if (signal.aborted) break;
        failed++;
      }
      done++;
      // Let the decks breathe between tracks.
      await new Promise((resolve) => window.setTimeout(resolve, 30));
    }
    progress(done, todo.length);
    return failed;
  }

  /** Hot cues and a grid Serato saved in the file's tags, for a track with no cues here yet. */
  async function readSeratoMarkers(id: DeckId, key: string, path: string) {
    try {
      const markers = await fetchDjTrackMarkers(path);
      const state = liveDecks.current[id];
      if (!mounted.current || state?.track?.key !== key || !markers.source) return;
      const duration = state.track.duration;
      const cues = state.cues.slice();
      const cueNames = state.cueNames.slice();
      for (const cue of markers.cues) {
        if (cue.index < cues.length && cue.position < duration && cues[cue.index] === null) {
          cues[cue.index] = cue.position;
          cueNames[cue.index] = cue.name || null;
        }
      }
      const grid = markers.grid && markers.grid.bpm >= 30 && markers.grid.bpm <= 300 ? markers.grid : null;
      updateDeck(id, { cues, cueNames, ...(grid ? { bpm: grid.bpm, beatOrigin: grid.first_beat } : {}) });
      void liveCollection.current?.updateTracks([{ key, name: state.track.name, cueNames, source: "serato" }]);
    } catch {
      // Markers are optional; the analysed grid stays.
    }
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
  /** The set's tracks timed against the latest recording. */
  const mixTracklist = () => mix ? mixOffsets(currentSet.current?.entries ?? [], mix.started, mix.ended) : [];
  const recorderControls = (
    <div className="dj-recording">
      <p className="dj-muted" aria-live="polite">
        {recording === "recording"
          ? t("Recording the master mix.")
          : recording === "finishing" || recording === "starting"
            ? ""
            : mix
              ? t("The recording is ready to add to the Workstation as an editable audio clip.")
              : loaded
                ? t("Record the master mix to add it to the Workstation timeline or download it.")
                : t("Load a deck or connect a line input to record a mix.")}
      </p>
      <div className="dj-mix-actions">
        {recording === "recording" ? (
          <Button size="sm" variant="danger" onClick={toggleRecording}>{t("Stop mix recording")}</Button>
        ) : (
          <Button size="sm" disabled={!loaded || recording !== "idle" || typeof MediaRecorder === "undefined"} onClick={toggleRecording}>
            {recording === "finishing" ? t("Finalizing mix…") : recording === "starting" ? t("Starting recording…") : t("Record mix")}
          </Button>
        )}
        {mix && <>
          <Button size="sm" disabled={mixImportPending || recording !== "idle"} onClick={() => onAddMix(mix.file, mixTracklist().map(({ entry, offset }) => ({ time: offset, name: entry.name.replace(/\.[^.]+$/, "") })))}>
            {mixImportPending ? t("Adding mix…") : t("Add mix to Workstation timeline")}
          </Button>
          <a href={mix.url} download={mix.file.name} onClick={() => setDownloaded(true)}>{t("Download mix")}</a>
          {!!mixTracklist().length && <>
            <Button size="sm" variant="ghost" title={t("One line per track with its start time in the recording, as mix sites take it")}
              onClick={() => download(new Blob([tracklistText(mixTracklist(), "Audiotheca DJ mix")], { type: "text/plain" }), mix.file.name.replace(/\.[^.]+$/, "") + " tracklist.txt")}>
              {t("Download tracklist")}
            </Button>
            <Button size="sm" variant="ghost" title={t("A CUE sheet that splits the recording into its tracks")}
              onClick={() => download(new Blob([cueSheet(mixTracklist(), mix.file.name, "Audiotheca DJ mix")], { type: "application/x-cue" }), mix.file.name.replace(/\.[^.]+$/, "") + ".cue")}>
              {t("Download CUE sheet")}
            </Button>
          </>}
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
        dispatch={controls.dispatch} stems={stemControl(id)}
        sampler={engine.current ? { names: engine.current.sampler.slots.map((slot) => slot.buffer ? slot.name : null), playing: (slot) => !!engine.current?.sampler.isPlaying(slot) } : undefined} />
    );
  }

  return (
    <section className="dj-mode" aria-label={t("DJ mode")} data-surface={surface}>
      <div className="dj-toolbar">
        <label className="dj-field dj-surface-picker">
          <span>{t("DJ surface")}</span>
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
          <span>{t("Decks")}</span>
          <select aria-label={t("Number of decks")} value={setup.decks} onChange={(event) => changeSetup(withDeckCount(liveSetup.current, Number(event.target.value)))}>
            {Array.from({ length: MAX_DECKS }, (_, n) => n + 1).map((count) => <option key={count} value={count}>{count}</option>)}
          </select>
        </label>
        {maxCrossfaders(setup.decks) > 1 && (
          <label className="dj-field" title={t("A crossfader for each pair of decks: A and B on the first, C and D on the second")}>
            <span>{t("Crossfaders")}</span>
            <select aria-label={t("Number of crossfaders")} value={setup.crossfaders} onChange={(event) => setCrossfaderCount(Number(event.target.value))}>
              {Array.from({ length: maxCrossfaders(setup.decks) }, (_, n) => n + 1).map((count) => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
        )}
        <label className="dj-field">
          <span>{t("Layout")}</span>
          <select aria-label={t("DJ layout")} value={layoutChoice} onChange={(event) => chooseLayout(event.target.value)}>
            {!layoutChoice && <option value="">{t("Custom")}</option>}
            <optgroup label={t("Built in")}>
              {DJ_ARRANGEMENTS.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
            </optgroup>
            {!!setup.saved.length && (
              <optgroup label={t("Saved")}>
                {setup.saved.map((saved) => <option key={saved.name} value={saved.name}>{saved.name} ({saved.decks} {saved.decks === 1 ? "deck" : "decks"})</option>)}
              </optgroup>
            )}
          </select>
        </label>
        <Button size="sm" aria-pressed={arranging} onClick={() => setArranging(!arranging)}
          title={t("Move decks, channels, the master section and the crossfader, and group them")}>
          {arranging ? t("Done arranging") : t("Arrange")}
        </Button>
        {arranging && <Button size="sm" onClick={() => setNaming(true)}>{t("Save layout…")}</Button>}
        {arranging && setup.saved.some((saved) => saved.name === layoutChoice) && (
          <Button size="sm" variant="ghost" onClick={() => changeSetup({ ...liveSetup.current, saved: liveSetup.current.saved.filter((saved) => saved.name !== layoutChoice) })}>
            {t("Delete saved layout")}
          </Button>
        )}
        <label className="dj-field dj-auto-level" title={t("Set each deck's trim from the track's loudness when it loads")}>
          <input type="checkbox" checked={autoLevel} onChange={(event) => {
            const enabled = event.target.checked;
            setAutoLevel(enabled);
            try { localStorage.setItem(AUTO_LEVEL_KEY, enabled ? "on" : "off"); } catch { /* Optional preference. */ }
          }} />
          <span>{t("Auto-level tracks")}</span>
        </label>
        <details className="dj-keys">
          <summary>
            {t("Keyboard")}
            {visible.length > 2 && <span className="dj-keys-pair" aria-live="polite"> · {keyDecks.length > 1 ? t("Decks") : t("Deck")} {keyDecks.join(" and ")}</span>}
          </summary>
          <table>
            <thead><tr><th scope="col">{t("Action")}</th>{keyDecks.map((id) => <th key={id} scope="col">{t("Deck")}{" "}{id}</th>)}</tr></thead>
            <tbody>
              <tr><th scope="row">{t("Play or pause")}</th><td><kbd>Q</kbd></td>{keyDecks.length > 1 && <td><kbd>P</kbd></td>}</tr>
              <tr><th scope="row">{t("Cue")}</th><td><kbd>W</kbd></td>{keyDecks.length > 1 && <td><kbd>O</kbd></td>}</tr>
              <tr><th scope="row">{t("Loop")}</th><td><kbd>E</kbd></td>{keyDecks.length > 1 && <td><kbd>I</kbd></td>}</tr>
              <tr><th scope="row">{t("Hot cues 1–4")}</th><td><kbd>1</kbd>–<kbd>4</kbd></td>{keyDecks.length > 1 && <td><kbd>7</kbd>–<kbd>0</kbd></td>}</tr>
              <tr><th scope="row">{t("Hot cues 5–8")}</th><td><kbd>{t("Shift")}</kbd>+<kbd>1</kbd>–<kbd>4</kbd></td>{keyDecks.length > 1 && <td><kbd>{t("Shift")}</kbd>+<kbd>7</kbd>–<kbd>0</kbd></td>}</tr>
              {visible.length > 2 && Array.from({ length: keyPairs(visible.length) }, (_, pair) => (
                <tr key={pair} data-current={pair === shownKeyPair || undefined}>
                  <th scope="row">{t("Keys play")}{" "}{keyPairDecks(pair, visible.length).join(" and ")}</th>
                  <td colSpan={2}><kbd>{DJ_PAIR_KEYS[pair].toUpperCase()}</kbd>{pair === shownKeyPair && t(" (now)")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
        <DjMidiPanel active={active} dispatch={controls.dispatch} unlockAudio={unlockAudio} decks={visible} crossfaders={setup.crossfaders} />
        <Button size="sm" aria-expanded={showBooth} onClick={() => setShowBooth(!showBooth)}>
          {showBooth ? t("Close 3D DJ booth") : t("Open 3D DJ booth")}
        </Button>
      </div>
      <DjAudioDevices active={active} getPlayer={currentEngine} onInput={setExternalInput} onCue={setHeadphones} onBooth={setBoothOn} decks={visible} />
      <EidolariumSends heading={t("Send to Eidolarium")} storageKey="audiotheca.dj.eidolarium-sends.v1" options={djTapOptions(visible)}
        getContext={() => currentEngine().context} rewire={visible.join("")}
        attach={(source, input) => {
          const tap = djTapSource(source);
          // A send left pointing at a deck that is no longer shown must not bring the deck back.
          if (!tap || (typeof tap === "object" && !decksFor(liveSetup.current.decks).includes(tap.deck))) return () => undefined;
          return currentEngine().tap(tap, input);
        }} />
      <SyncOutPanel heading={t("Sync out (MIDI clock and time code)")} storageKey="audiotheca.dj.sync-out.v1"
        read={readDjClock} controls={readDjControls}>
        <label>
          <span>{t("Follow deck")}</span>
          <select defaultValue={syncFollow.current} onChange={(e) => {
            syncFollow.current = e.target.value as "auto" | DeckId;
            try { localStorage.setItem("audiotheca.dj.sync-follow", syncFollow.current); } catch { /* Optional preference. */ }
          }}>
            <option value="auto">{t("Playing deck (crossfader side when several play)")}</option>
            {visible.map((id) => <option key={id} value={id}>{t("Deck")}{" "}{id}</option>)}
          </select>
        </label>
      </SyncOutPanel>
      <OscOutPanel storageKey="audiotheca.dj.osc-out.v1" read={readDjClock} controls={readDjControls} />
      <ArrangeSurface className="dj-stage" layout={setup.layout} editing={arranging} label={t("DJ stage")}
        itemLabel={itemName} itemClass={itemClass} renderItem={renderItem}
        onChange={(layout) => changeSetup({ ...liveSetup.current, layout })} />
      {naming && <NameDialog title={t("Save DJ layout")} label={t("DJ layout name")} action={t("Save")} limit={40} required
        initial={layoutChoice && !DJ_ARRANGEMENTS.some((preset) => preset.id === layoutChoice) ? layoutChoice : ""}
        close={() => setNaming(false)}
        save={(name) => { changeSetup(saveDjLayout(liveSetup.current, name)); setNaming(false); }} />}
      {active && showBooth && <Suspense fallback={<p role="status">{t("Opening DJ booth…")}</p>}>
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
      <div className="dj-tools">
        <DjAutomix queue={queue} setQueue={setQueue} options={automixOptions} status={automixStatus} running={automix.running}
          setOptions={(next) => { automix.options = next; setAutomixOptions(next); }}
          start={() => { unlockAudio(); automix.start(); setAutomixStatus(automix.status); }}
          stop={() => void automix.stop()} mixNow={() => automix.mixNow()}
          position={(deck) => reading.frames[deck as DeckId]?.position ?? 0} />
        <DjSuggestions collection={collection} version={collectionVersion} decks={decks} visible={visible} leading={leadingDeck()}
          played={new Set((currentSet.current?.entries ?? []).map((entry) => entry.trackKey))}
          load={(deck, entry) => void loadLibraryTrack(deck, entry)} queue={queueEntry} />
        <DjHistory collection={collection} currentSet={currentSetId} onNewSet={newSet} />
        <DjSampler engine={currentEngine} dispatch={controls.dispatch} library={libraryTracks} quantize={quantize} setQuantize={setQuantize}
          report={setError} version={reading.peak}
          decks={visible.map((id) => ({ id, loaded: !!decks[id].track, position: reading.frames[id].position, bpm: decks[id].bpm, origin: decks[id].beatOrigin }))} />
        <DjVisuals active={active} engine={currentEngine} clock={leadingClock}
          nowPlaying={() => { const id = leadingDeck(); return id ? liveDecks.current[id].track?.name.replace(/\.[^.]+$/, "") ?? "" : ""; }}
          decks={(): VisualDeck[] => decksFor(liveSetup.current.decks).map((id) => ({
            id, name: liveDecks.current[id].track?.name ?? "", position: engine.current?.decks[id]?.position ?? 0,
            playing: !!engine.current?.decks[id]?.playing, speed: liveDecks.current[id].speed, gain: audibleGain(id),
          }))} />
        <DjTimecode active={active} decks={visible} engine={currentEngine} dispatch={controls.dispatch}
          hasTrack={(id) => !!liveDecks.current[id].track} playing={(id) => !!engine.current?.decks[id]?.playing} />
      </div>
      <DjLibrary load={(deck, entry) => void loadLibraryTrack(deck, entry)} decks={visible} collection={collection} version={collectionVersion}
        played={new Set((currentSet.current?.entries ?? []).map((entry) => entry.trackKey))} queue={queueEntry} analyse={analyseTracks}
        share={(tracks) => {
        setLibraryTracks(tracks);
        setLibraryIndex((index) => Math.min(index, Math.max(0, tracks.length - 1)));
      }} />
    </section>
  );
}
