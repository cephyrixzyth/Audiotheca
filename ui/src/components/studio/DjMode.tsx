import { useEffect, useRef, useState } from "react";
import { mediaStreamUrl } from "../../api/client";
import { Button } from "../../ui";
import { createDjControls, newDeckState, type DeckFrame, type DeckState, type DjControlDispatch } from "../../studio/dj/controls";
import { DECKS, DjEngine, type DeckId } from "../../studio/dj/engine";
import { estimateBpm } from "../../studio/dj/math";
import { toDb } from "../../studio/model";
import { waveformPeaks } from "../../studio/waveform";
import { DjDeckPanel } from "./DjDeckPanel";
import { DjLibrary } from "./DjLibrary";
import { DjMidiPanel } from "./DjMidiPanel";
import "./dj.css";

type RecordingState = "idle" | "starting" | "recording" | "finishing";
type Reading = { A: DeckFrame; B: DeckFrame; peak: number };
const STILL: DeckFrame = { playing: false, position: 0 };
const INITIAL: Reading = { A: STILL, B: STILL, peak: 0 };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

const SURFACES = [
  { id: "dual-decks", name: "Dual decks" },
  { id: "club-mixer", name: "Club mixer" },
  { id: "performance-pads", name: "Performance pads" },
] as const;
const SURFACE_KEY = "audiotheca.dj.surface.v1";
type Surface = typeof SURFACES[number]["id"];

function readSurface(): Surface {
  try {
    const saved = localStorage.getItem(SURFACE_KEY);
    return SURFACES.find(({ id }) => id === saved)?.id ?? "dual-decks";
  } catch {
    return "dual-decks";
  }
}

export default function DjMode({ active, onControls }: {
  active: boolean;
  onControls?: (dispatch: DjControlDispatch | null) => void;
}) {
  const engine = useRef<DjEngine | null>(null);
  const mounted = useRef(false);
  const activeNow = useRef(active);
  activeNow.current = active;
  const requests = useRef<Partial<Record<DeckId, AbortController>>>({});
  const [decks, setDecks] = useState<Record<DeckId, DeckState>>(() => ({ A: newDeckState(), B: newDeckState() }));
  const liveDecks = useRef(decks);
  const [reading, setReading] = useState(INITIAL);
  const [levels, setLevels] = useState({ crossfader: 0, master: 1 });
  const liveLevels = useRef(levels);
  const { crossfader, master } = levels;
  const [surface, setSurface] = useState(readSurface);
  const [error, setError] = useState("");
  const [recording, setRecording] = useState<RecordingState>("idle");
  const [mix, setMix] = useState<{ url: string; filename: string } | null>(null);
  const [downloaded, setDownloaded] = useState(false);

  const [controls] = useState(() => createDjControls({
    active: () => mounted.current && activeNow.current,
    engine: () => engine.current,
    deck: (id) => liveDecks.current[id],
    updateDeck,
    updateMixer: (kind, value) => {
      liveLevels.current = { ...liveLevels.current, [kind]: value };
      setLevels(liveLevels.current);
    },
    refresh,
    report: setError,
  }));

  function currentEngine() {
    if (!engine.current) {
      const player = new DjEngine();
      player.setCrossfader(liveLevels.current.crossfader, true);
      player.setMaster(liveLevels.current.master);
      engine.current = player;
    }
    return engine.current;
  }

  function updateDeck(id: DeckId, patch: Partial<DeckState>) {
    const current = liveDecks.current;
    liveDecks.current = { ...current, [id]: { ...current[id], ...patch } };
    setDecks(liveDecks.current);
  }

  function refresh() {
    const player = engine.current;
    if (!player) return;
    const a = player.decks.A;
    const b = player.decks.B;
    const next = {
      A: { position: a.position, playing: a.playing },
      B: { position: b.position, playing: b.playing },
      peak: player.peak(),
    };
    setReading((current) => (
      current.peak === next.peak && DECKS.every((id) =>
        current[id].playing === next[id].playing && current[id].position === next[id].position)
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
  useEffect(() => () => { if (mix) URL.revokeObjectURL(mix.url); }, [mix]);
  useEffect(() => {
    if (recording === "idle" && (!mix || downloaded)) return;
    const protectRecording = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protectRecording);
    return () => window.removeEventListener("beforeunload", protectRecording);
  }, [downloaded, mix, recording]);

  async function load(id: DeckId, name: string, read: (signal: AbortSignal) => Promise<ArrayBuffer>) {
    requests.current[id]?.abort();
    const request = new AbortController();
    requests.current[id] = request;
    updateDeck(id, { loading: true });
    setError("");
    try {
      const player = currentEngine();
      const bytes = await read(request.signal);
      if (request.signal.aborted) return;
      const audio = await player.context.decodeAudioData(bytes);
      if (request.signal.aborted || !mounted.current) return;
      const bpm = estimateBpm(audio.getChannelData(0), audio.sampleRate);
      player.decks[id].load(audio);
      updateDeck(id, {
        ...newDeckState(),
        loopBeats: liveDecks.current[id].loopBeats,
        track: { name, duration: audio.duration, peaks: waveformPeaks(audio, 110) },
        bpm,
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
          setMix({ url: URL.createObjectURL(result), filename: `Audiotheca DJ mix.${extension}` });
        }
      });
    } catch (err) {
      if (mounted.current) {
        setRecording("idle");
        setError(errorText(err));
      }
    }
  }

  const loaded = !!(decks.A.track || decks.B.track);
  return (
    <section className="dj-mode" aria-label="DJ mode">
      <div className="dj-toolbar">
        <label className="dj-field dj-surface-picker">
          <span>DJ surface</span>
          <select value={surface} onChange={(event) => {
            const next = SURFACES.find(({ id }) => id === event.target.value)?.id;
            if (!next) return;
            setSurface(next);
            try { localStorage.setItem(SURFACE_KEY, next); } catch { /* Optional preference. */ }
          }}>
            {SURFACES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <DjMidiPanel active={active} dispatch={controls.dispatch} unlockAudio={unlockAudio} />
      </div>
      <div className="dj-stage" data-surface={surface}>
        {DECKS.map((id) => {
          const other = decks[id === "A" ? "B" : "A"];
          return (
            <DjDeckPanel key={id} id={id} state={decks[id]} frame={reading[id]} deck={engine.current?.decks[id]}
              otherBpm={other.bpm ? other.bpm * other.speed : null}
              load={(file) => void load(id, file.name, () => file.arrayBuffer())}
              dispatch={controls.dispatch} />
          );
        })}
        <section className="dj-mixer" aria-label="DJ mixer">
          <label className="dj-field dj-crossfade">
            <span>Crossfader <output>{crossfader === 0 ? "Center" : `${crossfader < 0 ? "A" : "B"} ${Math.round(Math.abs(crossfader) * 100)}%`}</output></span>
            <div className="dj-crossfade-track">
              <span>A</span>
              <input aria-label="Crossfader" type="range" min={-1} max={1} step={0.01} value={crossfader}
                onChange={(event) => void controls.dispatch({ type: "crossfader", value: Number(event.target.value) })} />
              <span>B</span>
            </div>
          </label>
          <label className="dj-field">
            <span>Master <output>{Math.round(master * 100)}%</output></span>
            <input aria-label="Master level" type="range" min={0} max={1.5} step={0.01} value={master}
              onChange={(event) => void controls.dispatch({ type: "master", value: Number(event.target.value) })} />
          </label>
          <div className="dj-field dj-master-meter">
            <span>Output <output>{reading.peak > 0.001 ? `${toDb(reading.peak).toFixed(0)} dBFS` : "−∞"}</output></span>
            <meter aria-label="Master output level" min={0} max={1} value={Math.min(reading.peak, 1)} />
          </div>
          <div className="dj-mix-actions">
            {recording === "recording" ? (
              <Button size="sm" variant="danger" onClick={() => {
                setRecording("finishing");
                engine.current?.stopRecording();
              }}>Stop mix recording</Button>
            ) : (
              <Button size="sm" disabled={!loaded || recording !== "idle" || typeof MediaRecorder === "undefined"} onClick={() => void record()}>
                {recording === "finishing" ? "Finalizing mix…" : recording === "starting" ? "Starting recording…" : "Record mix"}
              </Button>
            )}
            {mix && <a href={mix.url} download={mix.filename} onClick={() => setDownloaded(true)}>Download mix</a>}
          </div>
        </section>
      </div>
      {error && <p className="dj-error" role="alert">{error}</p>}
      <DjLibrary load={(id, entry) => void load(id, entry.name, async (signal) => {
        const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include", signal });
        if (!response.ok) throw new Error(`Library returned HTTP ${response.status}.`);
        return response.arrayBuffer();
      })} />
    </section>
  );
}
