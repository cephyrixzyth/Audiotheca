import { useEffect, useRef, useState } from "react";
import type { CSSProperties, DragEvent, ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { browseSearch, mediaStreamUrl } from "../../api/client";
import type { BrowseEntry } from "../../api/client";
import { Button } from "../../ui";
import { LoadingStatus } from "../../ui/LoadingStatus";
import { beatLength, detectBeatgrid, peaks, tapTempo } from "../../studio/dj/analysis";
import type { Beatgrid } from "../../studio/dj/analysis";
import { DjEngine, recallTrack, rememberTrack } from "../../studio/dj/engine";
import type { Deck, DeckId, LoadedTrack } from "../../studio/dj/engine";
import { encodeWav } from "../../studio/encode";
import { sendToStudio } from "../../studio/handoff";
import "./dj.css";

const AUDIO = /\.(wav|wave|mp3|flac|ogg|oga|opus|aif|aiff|m4a|aac|webm)$/i;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clock = (t: number) => {
  const s = Math.max(0, t);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};
const DETAIL_RATE = 150; // detail waveform bins per second
const DETAIL_SPAN = 6; // seconds shown in the detail view

type Shape = { overview: Float32Array; detail: Float32Array };

/** DJ mode: two decks, a mixer with crossfader, a library browser and mix recording. */
export default function DjMode() {
  const [engine, setEngine] = useState<DjEngine | null>(null);
  useEffect(() => {
    const created = new DjEngine();
    setEngine(created);
    return () => created.dispose();
  }, []);
  return engine ? <DjConsole engine={engine} /> : <LoadingStatus>Opening DJ mode…</LoadingStatus>;
}

function DjConsole({ engine }: { engine: DjEngine }) {
  const [, setTick] = useState(0);
  const shapes = useRef<Record<DeckId, Shape | null>>({ A: null, B: null });
  const [loading, setLoading] = useState<Record<DeckId, string>>({ A: "", B: "" });
  const [note, setNote] = useState("");
  const [recording, setRecording] = useState(false);
  const [mix, setMix] = useState<File | null>(null);
  const navigate = useNavigate();
  const rerender = () => setTick((n) => n + 1);

  // Redraw labels about 12 times a second; canvases redraw every frame on their own.
  useEffect(() => {
    let last = 0,
      raf = 0;
    const loop = (now: number) => {
      if (now - last > 80) {
        last = now;
        setTick((n) => n + 1);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  async function load(id: DeckId, key: string, name: string, read: () => Promise<Blob>) {
    setLoading((l) => ({ ...l, [id]: "Loading " + name + "…" }));
    setNote("");
    try {
      const bytes = await (await read()).arrayBuffer();
      const buffer = await engine.ctx.decodeAudioData(bytes);
      setLoading((l) => ({ ...l, [id]: "Finding the beat…" }));
      await new Promise((r) => setTimeout(r, 0));
      const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) => buffer.getChannelData(c));
      const memory = recallTrack(key);
      const grid: Beatgrid | null = memory?.grid ?? detectBeatgrid(channels, buffer.sampleRate);
      shapes.current[id] = { overview: peaks(channels, 900), detail: peaks(channels, Math.ceil(buffer.duration * DETAIL_RATE)) };
      const track: LoadedTrack = { key, name, buffer, grid };
      engine.decks[id].load(track, memory?.cues ?? []);
      if (!grid) setNote(`No steady beat found in ${name}. Tap the tempo to set one.`);
    } catch (e) {
      setNote(`Could not load ${name}: ${message(e)}`);
    } finally {
      setLoading((l) => ({ ...l, [id]: "" }));
    }
  }
  const loadFile = (id: DeckId, file: File) => load(id, "file:" + file.name + ":" + file.size, file.name, async () => file);
  const loadLibrary = (id: DeckId, entry: BrowseEntry) =>
    load(id, "lib:" + entry.path, entry.name, async () => {
      const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include" });
      if (!response.ok) throw new Error("the library returned HTTP " + response.status);
      return response.blob();
    });

  async function toggleRecording() {
    if (recording) {
      const taken = engine.stopRecording();
      setRecording(false);
      if (!taken) return setNote("Nothing was recorded.");
      const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
      setMix(new File([encodeWav(taken.channels, taken.sampleRate, 24)], `DJ mix ${stamp}.wav`, { type: "audio/wav" }));
      return;
    }
    try {
      setMix(null);
      await engine.startRecording();
      setRecording(true);
    } catch (e) {
      setNote("Recording is not available in this browser: " + message(e));
    }
  }

  const level = engine.level();
  return (
    <section className="dj" aria-label="DJ mode">
      <header className="dj-top">
        <div>
          <h2>DJ mode</h2>
          <small>Two decks, sync and a crossfader. Record the mix and send it to Studio.</small>
        </div>
        <div className="dj-top-actions">
          <Button variant={recording ? "danger" : "secondary"} aria-pressed={recording} onClick={() => void toggleRecording()} title="Record everything you hear">
            {recording ? `■ Stop recording ${clock(engine.recordedSeconds)}` : "● Record mix"}
          </Button>
          {mix && (
            <>
              <Button
                onClick={() => {
                  const url = URL.createObjectURL(mix);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = mix.name;
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(url), 10000);
                }}
              >
                Download WAV
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  sendToStudio([mix]);
                  navigate({ pathname: "/studio", search: "" });
                }}
              >
                Send mix to Studio
              </Button>
            </>
          )}
          <Link className="dj-back" to={{ pathname: "/studio", search: "" }}>
            Back to Studio
          </Link>
        </div>
      </header>
      {note && (
        <p className="dj-note" role="status">
          {note}
        </p>
      )}
      <div className="dj-console">
        <DeckView deck={engine.decks.A} other={engine.decks.B} shape={shapes.current.A} loading={loading.A} onFile={(f) => void loadFile("A", f)} changed={rerender} setNote={setNote} />
        <MixerView engine={engine} level={level} changed={rerender} />
        <DeckView deck={engine.decks.B} other={engine.decks.A} shape={shapes.current.B} loading={loading.B} onFile={(f) => void loadFile("B", f)} changed={rerender} setNote={setNote} />
      </div>
      <Crate load={(id, e) => void loadLibrary(id, e)} loadFile={(id, f) => void loadFile(id, f)} />
    </section>
  );
}

/* ---------------- Deck ---------------- */

function Waveform({ deck, shape, mode }: { deck: Deck; shape: Shape | null; mode: "overview" | "detail" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const el = canvas.current;
      if (!el) return;
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
      }
      const g = el.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const style = getComputedStyle(el);
      const wave = style.getPropertyValue("--dj-wave").trim() || "#e8945a";
      const dim = style.getPropertyValue("--dj-dim").trim() || "#555";
      const accent = style.getPropertyValue("--dj-head").trim() || "#fff";
      const duration = deck.duration;
      if (!shape || !duration) return;
      const pos = deck.position();
      const grid = deck.track?.grid;
      if (mode === "overview") {
        const bins = shape.overview;
        const played = (pos / duration) * w;
        for (let x = 0; x < w; x++) {
          const v = bins[Math.floor((x / w) * bins.length)] ?? 0;
          g.fillStyle = x < played ? dim : wave;
          g.fillRect(x, h / 2 - (v * h) / 2, 1, Math.max(1, v * h));
        }
        if (deck.loop) {
          g.fillStyle = "rgba(120, 200, 140, 0.25)";
          g.fillRect((deck.loop.start / duration) * w, 0, Math.max(2, ((deck.loop.end - deck.loop.start) / duration) * w), h);
        }
        deck.cues.forEach((c, i) => {
          if (c === null) return;
          g.fillStyle = CUE_COLORS[i];
          g.fillRect((c / duration) * w - 1, 0, 2, h);
        });
        g.fillStyle = accent;
        g.fillRect(played - 1, 0, 2, h);
        return;
      }
      const pxPerSec = w / DETAIL_SPAN;
      const start = pos - DETAIL_SPAN / 2;
      if (grid) {
        const len = beatLength(grid.bpm);
        const first = Math.ceil((start - grid.firstBeat) / len);
        for (let k = first; grid.firstBeat + k * len < start + DETAIL_SPAN; k++) {
          const x = (grid.firstBeat + k * len - start) * pxPerSec;
          g.fillStyle = k % 4 === 0 ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.12)";
          g.fillRect(Math.round(x), 0, k % 4 === 0 ? 2 : 1, h);
        }
      }
      if (deck.loop) {
        g.fillStyle = "rgba(120, 200, 140, 0.2)";
        g.fillRect((deck.loop.start - start) * pxPerSec, 0, (deck.loop.end - deck.loop.start) * pxPerSec, h);
      }
      const bins = shape.detail;
      g.fillStyle = wave;
      for (let x = 0; x < w; x += 2) {
        const t = start + x / pxPerSec;
        if (t < 0 || t > duration) continue;
        const v = bins[Math.floor(t * DETAIL_RATE)] ?? 0;
        g.fillRect(x, h / 2 - (v * h) / 2, 1.5, Math.max(1, v * h));
      }
      deck.cues.forEach((c, i) => {
        if (c === null) return;
        g.fillStyle = CUE_COLORS[i];
        g.fillRect((c - start) * pxPerSec - 1, 0, 3, h);
      });
      g.fillStyle = accent;
      g.fillRect(w / 2 - 1, 0, 2, h);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [deck, shape, mode]);
  return (
    <canvas
      ref={canvas}
      className={"dj-wave dj-wave-" + mode}
      role="slider"
      tabIndex={-1}
      aria-label={`Deck ${deck.id} ${mode === "overview" ? "track position" : "waveform"}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(deck.duration)}
      aria-valuenow={Math.round(deck.position())}
      onPointerDown={(e) => {
        if (!deck.duration) return;
        const r = e.currentTarget.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width;
        deck.seek(mode === "overview" ? x * deck.duration : deck.position() + (x - 0.5) * DETAIL_SPAN);
      }}
    />
  );
}

const CUE_COLORS = ["#e0574f", "#4fa3e0", "#5fc27a", "#e0b84f"];

function Hold({ children, on, off, label, disabled }: { children: ReactNode; on: () => void; off: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="dj-btn"
      aria-label={label}
      title={label}
      disabled={disabled}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        on();
      }}
      onPointerUp={off}
      onPointerCancel={off}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && on()}
      onKeyUp={(e) => (e.key === " " || e.key === "Enter") && off()}
    >
      {children}
    </button>
  );
}

function DeckView({
  deck,
  other,
  shape,
  loading,
  onFile,
  changed,
  setNote,
}: {
  deck: Deck;
  other: Deck;
  shape: Shape | null;
  loading: string;
  onFile: (f: File) => void;
  changed: () => void;
  setNote: (s: string) => void;
}) {
  const [over, setOver] = useState(false);
  const taps = useRef<number[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const t = deck.track;
  const grid = t?.grid ?? null;
  const pos = deck.position();
  const act = (f: () => void) => () => {
    f();
    changed();
  };
  const saveCues = () => t && rememberTrack(t.key, { cues: deck.cues });
  const setGrid = (g: Beatgrid | null) => {
    if (!t) return;
    t.grid = g;
    if (g) rememberTrack(t.key, { grid: g });
    changed();
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes("Files")) {
        e.preventDefault();
        setOver(true);
      }
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      setOver(false);
      const f = Array.from(e.dataTransfer.files).find((x) => AUDIO.test(x.name) || x.type.startsWith("audio/"));
      if (!f) return;
      e.preventDefault();
      onFile(f);
    },
  };
  const pitch = (deck.rate - 1) * 100;
  return (
    <section className={`dj-deck dj-deck-${deck.id.toLowerCase()}` + (over ? " is-drop" : "") + (deck.playing ? " is-playing" : "")} aria-label={`Deck ${deck.id}`} {...drop}>
      <header className="dj-deck-head">
        <b className="dj-deck-letter">{deck.id}</b>
        <div className="dj-deck-title">
          <span title={t?.name}>{loading || t?.name || "Drop a track here or load one from the crate"}</span>
          <small>{t ? `${clock(pos)} / −${clock(deck.duration - pos)}` : ""}</small>
        </div>
        <div className="dj-bpm" aria-label={`Deck ${deck.id} tempo`}>
          <b>{deck.bpm ? deck.bpm.toFixed(1) : "—"}</b>
          <small>{grid ? `BPM · ${pitch >= 0 ? "+" : ""}${pitch.toFixed(1)}%` : "BPM"}</small>
        </div>
      </header>
      {loading && <LoadingStatus>{loading}</LoadingStatus>}
      <Waveform deck={deck} shape={shape} mode="detail" />
      <Waveform deck={deck} shape={shape} mode="overview" />
      <div className="dj-row">
        <button type="button" className="dj-btn dj-cue" disabled={!t} onClick={act(() => deck.cue())} title="Cue: stopped, set or play from the cue point; playing, return to it">
          CUE
        </button>
        <button type="button" className={"dj-btn dj-play" + (deck.playing ? " is-on" : "")} disabled={!t} aria-pressed={deck.playing} onClick={act(() => deck.toggle())} aria-label={`${deck.playing ? "Pause" : "Play"} deck ${deck.id}`}>
          {deck.playing ? "❚❚" : "▶"}
        </button>
        <button
          type="button"
          className="dj-btn"
          disabled={!t}
          onClick={act(() => {
            const problem = deck.syncTo(other);
            setNote(problem ?? "");
          })}
          title={`Match deck ${other.id}'s tempo and beat`}
        >
          SYNC
        </button>
        <Hold disabled={!t} label={`Slow deck ${deck.id} down briefly`} on={() => deck.nudge(-0.04)} off={() => deck.nudge(0)}>
          ◀◀
        </Hold>
        <Hold disabled={!t} label={`Speed deck ${deck.id} up briefly`} on={() => deck.nudge(0.04)} off={() => deck.nudge(0)}>
          ▶▶
        </Hold>
        <button type="button" className="dj-btn" disabled={!grid} onClick={act(() => deck.beatJump(-4))} title="Jump back 4 beats">
          −4
        </button>
        <button type="button" className="dj-btn" disabled={!grid} onClick={act(() => deck.beatJump(4))} title="Jump forward 4 beats">
          +4
        </button>
      </div>
      <div className="dj-row dj-hotcues" role="group" aria-label={`Deck ${deck.id} hot cues`}>
        {deck.cues.map((c, i) => (
          <button
            key={i}
            type="button"
            className={"dj-btn dj-hotcue" + (c !== null ? " is-set" : "")}
            style={{ "--cue": CUE_COLORS[i] } as CSSProperties}
            disabled={!t}
            onClick={(e) => {
              if (e.shiftKey) deck.cues[i] = null;
              else if (c === null) deck.setHotCue(i);
              else deck.jumpHotCue(i);
              saveCues();
              changed();
            }}
            title={c === null ? `Set hot cue ${i + 1} here` : `Play from hot cue ${i + 1} (${clock(c)}). Shift-click clears it.`}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <div className="dj-row dj-loops" role="group" aria-label={`Deck ${deck.id} loops`}>
        {[1, 2, 4, 8, 16].map((n) => (
          <button key={n} type="button" className={"dj-btn" + (deck.loop?.beats === n ? " is-on" : "")} disabled={!t} aria-pressed={deck.loop?.beats === n} onClick={act(() => deck.setLoop(deck.loop?.beats === n ? null : n))} title={`Loop ${n} beat${n > 1 ? "s" : ""}`}>
            {n}
          </button>
        ))}
        <button type="button" className="dj-btn" disabled={!deck.loop} onClick={act(() => deck.shiftLoop(-1))} title="Move the loop back">
          ◁
        </button>
        <button type="button" className="dj-btn" disabled={!deck.loop} onClick={act(() => deck.shiftLoop(1))} title="Move the loop forward">
          ▷
        </button>
        <button type="button" className="dj-btn" disabled={!deck.loop} onClick={act(() => deck.setLoop(null))} title="Leave the loop">
          Exit
        </button>
      </div>
      <div className="dj-tempo">
        <label>
          <span>Tempo</span>
          <input
            type="range"
            aria-label={`Deck ${deck.id} tempo fader`}
            min={-deck.range}
            max={deck.range}
            step={0.0005}
            value={deck.rate - 1}
            disabled={!t}
            onChange={(e) => {
              deck.setRate(1 + Number(e.currentTarget.value));
              changed();
            }}
            onDoubleClick={act(() => deck.setRate(1))}
          />
        </label>
        <select aria-label={`Deck ${deck.id} tempo range`} value={deck.range} onChange={(e) => ((deck.range = Number(e.currentTarget.value)), deck.setRate(Math.min(1 + deck.range, Math.max(1 - deck.range, deck.rate))), changed())}>
          <option value={0.08}>±8%</option>
          <option value={0.16}>±16%</option>
          <option value={0.5}>±50%</option>
        </select>
        <button type="button" className="dj-btn" disabled={!t} onClick={act(() => deck.setRate(1))} title="Back to the original tempo">
          0%
        </button>
      </div>
      <div className="dj-row dj-grid">
        <button
          type="button"
          className="dj-btn"
          disabled={!t}
          onClick={() => {
            const now = performance.now() / 1000;
            if (taps.current.length && now - taps.current[taps.current.length - 1] > 2) taps.current = [];
            taps.current.push(now);
            const bpm = tapTempo(taps.current);
            // Tapped along to the deck as you hear it, so take out the tempo fader.
            const trackBpm = bpm ? Math.round((bpm / deck.rate) * 100) / 100 : 0;
            if (bpm) setGrid({ bpm: trackBpm, firstBeat: deck.position() % (60 / trackBpm) });
          }}
          title="Tap along to the beat to set the tempo"
        >
          TAP
        </button>
        <button type="button" className="dj-btn" disabled={!grid} onClick={() => grid && setGrid({ ...grid, bpm: grid.bpm / 2 })} title="Halve the detected tempo">
          ÷2
        </button>
        <button type="button" className="dj-btn" disabled={!grid} onClick={() => grid && setGrid({ ...grid, bpm: grid.bpm * 2 })} title="Double the detected tempo">
          ×2
        </button>
        <button type="button" className="dj-btn" disabled={!grid} onClick={() => grid && setGrid({ ...grid, firstBeat: deck.position() % beatLength(grid.bpm) })} title="Put a beat on the playhead (shifts the beat grid)">
          Grid here
        </button>
        <button type="button" className="dj-btn" onClick={() => fileInput.current?.click()} title="Load an audio file from this device">
          Open file…
        </button>
        <input
          ref={fileInput}
          type="file"
          className="studio-hidden"
          accept="audio/*,.flac,.aif,.aiff,.opus"
          aria-label={`Load a file on deck ${deck.id}`}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) onFile(f);
          }}
        />
      </div>
    </section>
  );
}

/* ---------------- Mixer ---------------- */

function Knob({ label, short, value, min, max, step = 0.5, onChange, format }: { label: string; short: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format: (v: number) => string }) {
  return (
    <label className="dj-knob" title="Double-click to reset">
      <span aria-hidden="true">{short}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.currentTarget.value))} onDoubleClick={() => onChange(0)} />
      <small>{format(value)}</small>
    </label>
  );
}

function Meter({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, ((20 * Math.log10(Math.max(1e-5, value)) + 48) / 48) * 100));
  return (
    <div className={"dj-meter" + (value >= 0.99 ? " is-clip" : "")} aria-hidden="true">
      <i style={{ height: pct + "%" }} />
    </div>
  );
}

function MixerView({ engine, level, changed }: { engine: DjEngine; level: number; changed: () => void }) {
  const dB = (v: number) => (v <= -25.9 ? "kill" : (v > 0 ? "+" : "") + v.toFixed(0) + " dB");
  const strip = (d: Deck) => (
    <div className="dj-strip" aria-label={`Deck ${d.id} channel`} role="group">
      <b>{d.id}</b>
      <Knob label={`Deck ${d.id} trim`} short="Trim" value={d.trim} min={-12} max={12} onChange={(v) => (d.setTrim(v), changed())} format={(v) => (v > 0 ? "+" : "") + v.toFixed(1) + " dB"} />
      {(["high", "mid", "low"] as const).map((band) => (
        <Knob key={band} label={`Deck ${d.id} ${band}`} short={band === "mid" ? "Mid" : band === "high" ? "Hi" : "Low"} value={d.eq[band]} min={-26} max={6} onChange={(v) => (d.setEq(band, v), changed())} format={dB} />
      ))}
      <Knob
        label={`Deck ${d.id} filter`}
        short="Filter"
        value={d.filter}
        min={-1}
        max={1}
        step={0.01}
        onChange={(v) => (d.setFilter(Math.abs(v) < 0.03 ? 0 : v), changed())}
        format={(v) => (Math.abs(v) < 0.03 ? "off" : v < 0 ? "low-pass" : "high-pass")}
      />
      <div className="dj-fader">
        <Meter value={d.level()} />
        <input type="range" className="dj-vertical" aria-label={`Deck ${d.id} volume`} min={0} max={1} step={0.01} value={d.volume} onChange={(e) => (d.setVolume(Number(e.currentTarget.value)), changed())} />
      </div>
    </div>
  );
  return (
    <section className="dj-mixer" aria-label="Mixer">
      <div className="dj-strips">
        {strip(engine.decks.A)}
        <div className="dj-master">
          <b>Master</b>
          <Meter value={level} />
          <input type="range" className="dj-vertical" aria-label="Master volume" min={0} max={1.2} step={0.01} defaultValue={1} onChange={(e) => engine.setMaster(Number(e.currentTarget.value))} />
        </div>
        {strip(engine.decks.B)}
      </div>
      <label className="dj-crossfader">
        <span>A</span>
        <input type="range" aria-label="Crossfader" min={0} max={1} step={0.005} value={engine.crossfader} onChange={(e) => (engine.setCrossfader(Number(e.currentTarget.value)), changed())} onDoubleClick={() => (engine.setCrossfader(0.5), changed())} />
        <span>B</span>
      </label>
      <label className="dj-curve">
        <input type="checkbox" checked={engine.sharp} onChange={(e) => (engine.setCrossfader(engine.crossfader, e.currentTarget.checked), changed())} />
        Sharp crossfader curve (for cuts and scratching)
      </label>
    </section>
  );
}

/* ---------------- Crate (library browser) ---------------- */

function Crate({ load, loadFile }: { load: (id: DeckId, e: BrowseEntry) => void; loadFile: (id: DeckId, f: File) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<BrowseEntry[]>([]);
  const [status, setStatus] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const seq = useRef(0);
  async function search(q: string) {
    const n = ++seq.current;
    setStatus("Searching…");
    try {
      const page = await browseSearch(q.trim(), "", 200);
      if (n !== seq.current) return;
      const audio = page.entries.filter((e) => !e.is_dir && AUDIO.test(e.name));
      setResults(audio);
      setStatus(audio.length ? `${audio.length} track${audio.length === 1 ? "" : "s"}${page.truncated ? " (first results)" : ""}` : "No audio matches.");
    } catch (e) {
      if (n === seq.current) setStatus("The library is not reachable: " + message(e));
    }
  }
  return (
    <section className="dj-crate" aria-label="Crate">
      <header>
        <h3>Crate</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim().length >= 2) void search(query);
          }}
        >
          <input type="search" aria-label="Search the library" placeholder="Search your library: artist, title, genre, file name" value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
          <Button type="submit" disabled={query.trim().length < 2}>
            Search
          </Button>
        </form>
        <label className="dj-btn dj-files">
          Add files…
          <input
            type="file"
            multiple
            accept="audio/*,.flac,.aif,.aiff,.opus"
            className="studio-hidden"
            onChange={(e) => {
              const picked = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              setFiles((f) => [...f, ...picked]);
            }}
          />
        </label>
      </header>
      {status && (
        <p className="dj-note" role="status">
          {status}
        </p>
      )}
      <ul className="dj-tracks">
        {files.map((f, i) => (
          <li key={"f" + i}>
            <span title={f.name}>{f.name}</span>
            <small>This device</small>
            <button type="button" className="dj-btn" onClick={() => loadFile("A", f)} aria-label={`Load ${f.name} on deck A`}>
              Load A
            </button>
            <button type="button" className="dj-btn" onClick={() => loadFile("B", f)} aria-label={`Load ${f.name} on deck B`}>
              Load B
            </button>
          </li>
        ))}
        {results.map((e) => (
          <li key={e.path}>
            <span title={e.path}>{e.name}</span>
            <small title={e.path}>{e.path.split(/[\\/]/).slice(-3, -1).join(" / ")}</small>
            <button type="button" className="dj-btn" onClick={() => load("A", e)} aria-label={`Load ${e.name} on deck A`}>
              Load A
            </button>
            <button type="button" className="dj-btn" onClick={() => load("B", e)} aria-label={`Load ${e.name} on deck B`}>
              Load B
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
