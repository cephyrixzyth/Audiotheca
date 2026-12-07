import { useRef, useState, type CSSProperties } from "react";
import { Button } from "../../ui";
import { formatClock, fromDb } from "../../studio/model";
import { type DeckId, type DjDeck, type EqBand } from "../../studio/dj/engine";
import { CUE_SLOTS, LOOP_LENGTHS, type DeckFrame, type DeckState, type DjControlDispatch, type LoopLength } from "../../studio/dj/controls";
import { MAX_RATE, MIN_RATE, tapTempo } from "../../studio/dj/math";

const BANDS: EqBand[] = ["low", "mid", "high"];

export function DjDeckPanel({ id, state, frame, deck, otherBpm, load, dispatch }: {
  id: DeckId;
  state: DeckState;
  frame: DeckFrame;
  deck: DjDeck | undefined;
  otherBpm: number | null;
  load: (file: File) => void;
  dispatch: DjControlDispatch;
}) {
  const [eq, setEq] = useState({ low: 0, mid: 0, high: 0 });
  const [filter, setFilter] = useState(0);
  const [trim, setTrim] = useState(0);
  const taps = useRef<{ track: DeckState["track"]; times: number[] }>({ track: null, times: [] });
  const name = `Deck ${id}`;
  const other = id === "A" ? "Deck B" : "Deck A";
  const { track, bpm, beatOrigin, loading, speed, cues, loop, loopBeats } = state;
  const duration = track?.duration ?? 0;
  const position = Math.min(frame.position, duration);

  const seek = (seconds: number) => void dispatch({ type: "seek", deck: id, seconds });
  function tap() {
    const now = performance.now() / 1000;
    if (taps.current.track !== track || now - (taps.current.times.at(-1) ?? -Infinity) > 2) {
      taps.current = { track, times: [] };
    }
    taps.current.times = [...taps.current.times.slice(-7), now];
    const measured = tapTempo(taps.current.times);
    if (measured !== null) {
      const tempo = Math.round(measured / speed * 10) / 10;
      void dispatch({ type: "track-bpm", deck: id, bpm: tempo });
    }
  }

  return (
    <section className="dj-deck" data-deck={id} aria-label={name}>
      <header className="dj-deck-header">
        <div>
          <h3>{name}</h3>
          <p className="dj-track-name" title={track?.name}>{track?.name ?? "No track loaded"}</p>
          {loading && <p role="status" className="dj-muted">Loading audio…</p>}
        </div>
        <label className="dj-file">
          <span>Load file</span>
          <input type="file" accept="audio/*,.aiff,.aif,.flac,.opus,.m4a" aria-label={`Load audio for ${name}`}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) load(file);
            }} />
        </label>
      </header>
      <div className="dj-wave">
        <div className="dj-wave-bars" aria-hidden="true">
          {track && Array.from(track.peaks, (peak, index) => (
            <i key={index} style={{ "--height": `${Math.max(5, peak * 100)}%` } as CSSProperties} />
          ))}
        </div>
        {duration > 0 && (
          <>
            {loop && <span className="dj-loop-area" aria-hidden="true" style={{ left: `${loop.start / duration * 100}%`, width: `${(loop.end - loop.start) / duration * 100}%` }} />}
            {cues.map((cue, index) => cue === null ? null
              : <i key={index} className="dj-cue-line" style={{ left: `${cue / duration * 100}%` }} aria-hidden="true" />)}
            <i className="dj-playhead" style={{ left: `${position / duration * 100}%` }} aria-hidden="true" />
          </>
        )}
        <input type="range" aria-label={`${name} position`} aria-valuetext={formatClock(position)} disabled={!track}
          min={0} max={duration || 1} step={0.01} value={position} onChange={(event) => seek(Number(event.target.value))} />
      </div>
      <div className="dj-transport">
        <Button variant="primary" size="sm" aria-label={`${frame.playing ? "Pause" : "Play"} ${name}`} disabled={!track} onClick={() => void dispatch({ type: "toggle-play", deck: id })}>
          {frame.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" disabled={!track} onClick={() => seek(0)} aria-label={`Return ${name} to start`}>Start</Button>
        <span className="dj-clock">{formatClock(position)} / {formatClock(duration)}</span>
        <output aria-label={`${name} effective BPM`} className="dj-tempo">{bpm ? `${(speed * bpm).toFixed(1)} BPM` : "– BPM"}</output>
      </div>
      <div className="dj-settings dj-tempo-settings">
        <label className="dj-field">
          <span>Track BPM</span>
          <input key={bpm ?? "unset"} type="number" min={30} max={300} step={0.1} placeholder="–"
            aria-label={`${name} track BPM`} disabled={!track} defaultValue={bpm ?? ""}
            onBlur={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (event.currentTarget.value === "") void dispatch({ type: "track-bpm", deck: id, bpm: null });
              else if (value >= 30 && value <= 300) void dispatch({ type: "track-bpm", deck: id, bpm: value });
              else event.currentTarget.value = bpm?.toString() ?? "";
            }} onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }} />
        </label>
        <label className="dj-field">
          <span>Speed <output>{Math.round(speed * 1000) / 10}%</output></span>
          <input type="range" aria-label={`${name} speed`} min={MIN_RATE} max={MAX_RATE} step={0.001} value={speed}
            disabled={!track} onChange={(event) => void dispatch({ type: "speed", deck: id, rate: Number(event.target.value) })} />
        </label>
        <Button size="sm" disabled={!bpm || !otherBpm}
          onClick={() => void dispatch({ type: "sync", deck: id, targetBpm: otherBpm ?? 0 })}>Sync to {other}</Button>
        <Button size="sm" disabled={!track} title="Tap at least four beats to set the tempo" onClick={tap}>Tap tempo</Button>
        <Button size="sm" disabled={!bpm} title="Place a beat at the playhead to align new cues and loops"
          onClick={() => void dispatch({ type: "align-beat", deck: id })}>Set beat at playhead</Button>
        {beatOrigin !== null && <span className="dj-muted" role="status">Beat grid aligned</span>}
      </div>
      <div className="dj-settings dj-loop-settings">
        <label className="dj-field">
          <span>Loop length</span>
          <select value={loopBeats} disabled={!track} aria-label={`${name} loop length`}
            onChange={(event) => void dispatch({ type: "loop-length", deck: id, beats: Number(event.target.value) as LoopLength })}>
            {LOOP_LENGTHS.map((count) => <option key={count} value={count}>{count} {count === 1 ? "beat" : "beats"}</option>)}
          </select>
        </label>
        <Button size="sm" aria-pressed={!!loop} aria-label={`Loop ${name}`} disabled={!bpm}
          onClick={() => void dispatch({ type: "toggle-loop", deck: id })}>
          {loop ? "Exit loop" : "Loop"}
        </Button>
        {loop && <output className="dj-clock">{formatClock(loop.start)} – {formatClock(loop.end)}</output>}
        <Button size="sm" disabled={!loop} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: -1 })}>Loop back</Button>
        <Button size="sm" disabled={!loop} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: 1 })}>Loop forward</Button>
      </div>
      <fieldset className="dj-cues">
        <legend>Hot cues</legend>
        {CUE_SLOTS.map((slot) => {
          const cue = cues[slot - 1];
          return (
            <div key={slot}>
              <Button size="sm" disabled={!track} aria-label={`${cue === null ? "Set" : "Jump to"} cue ${slot}`}
                className={cue === null ? undefined : "dj-cue-set"} title={cue === null ? undefined : formatClock(cue)}
                onClick={() => void dispatch({ type: "hot-cue", deck: id, slot })}>
                {slot}
              </Button>
              <button type="button" disabled={cue === null} aria-label={`Clear cue ${slot}`}
                onClick={() => void dispatch({ type: "clear-cue", deck: id, slot })}>×</button>
            </div>
          );
        })}
      </fieldset>
      <div className="dj-controls">
        {BANDS.map((band) => (
          <label key={band} className="dj-field">
            <span>{band === "mid" ? "Mid" : band === "low" ? "Low" : "High"} <output>{eq[band]} dB</output></span>
            <input type="range" min={-24} max={9} value={eq[band]} disabled={!track} aria-label={`${name} ${band} EQ`}
              onChange={(event) => {
                const gain = Number(event.target.value);
                setEq((current) => ({ ...current, [band]: gain }));
                deck?.setEq(band, gain);
              }} />
          </label>
        ))}
        <label className="dj-field">
          <span>Filter <output>{filter === 0 ? "Off" : filter < 0 ? "Low pass" : "High pass"}</output></span>
          <input type="range" min={-1} max={1} step={0.01} value={filter} disabled={!track} aria-label={`${name} filter`}
            onChange={(event) => {
              const value = Number(event.target.value);
              setFilter(value);
              deck?.setFilter(value);
            }} />
        </label>
        <label className="dj-field">
          <span>Trim <output>{trim} dB</output></span>
          <input type="range" min={-24} max={9} value={trim} disabled={!track} aria-label={`${name} trim`}
            onChange={(event) => {
              const gain = Number(event.target.value);
              setTrim(gain);
              deck?.setTrim(fromDb(gain));
            }} />
        </label>
      </div>
    </section>
  );
}
