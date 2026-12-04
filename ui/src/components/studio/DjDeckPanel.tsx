import { useState, type CSSProperties } from "react";
import { Button } from "../../ui";
import { formatClock, fromDb } from "../../studio/model";
import { type DeckId, type DjDeck, type EqBand } from "../../studio/dj/engine";
import { loopRange, MAX_RATE, MIN_RATE, syncRate, type Loop } from "../../studio/dj/math";

export type DeckTrack = { name: string; duration: number; peaks: Float32Array };
export type DeckState = {
  track: DeckTrack | null;
  loading: boolean;
  bpm: number | null;
  speed: number;
  cues: (number | null)[];
  loop: Loop | null;
};
export type DeckFrame = { position: number; playing: boolean };

export const newDeckState = (): DeckState => ({
  track: null, loading: false, bpm: null, speed: 1, cues: [null, null, null, null], loop: null,
});

const BANDS: EqBand[] = ["low", "mid", "high"];

export function DjDeckPanel({ id, state, frame, deck, otherBpm, load, play, refresh, update, report }: {
  id: DeckId;
  state: DeckState;
  frame: DeckFrame;
  deck: DjDeck | undefined;
  otherBpm: number | null;
  load: (file: File) => void;
  play: () => void;
  refresh: () => void;
  update: (patch: Partial<DeckState>) => void;
  report: (text: string) => void;
}) {
  const [beats, setBeats] = useState(4);
  const [eq, setEq] = useState({ low: 0, mid: 0, high: 0 });
  const [filter, setFilter] = useState(0);
  const [trim, setTrim] = useState(0);
  const name = `Deck ${id}`;
  const other = id === "A" ? "Deck B" : "Deck A";
  const { track, bpm, loading, speed, cues, loop } = state;
  const duration = track?.duration ?? 0;
  const position = Math.min(frame.position, duration);

  function seek(time: number) {
    deck?.seek(time);
    if (loop && (time < loop.start || time >= loop.end)) update({ loop: null });
    refresh();
  }

  function changeSpeed(value: number) {
    deck?.setRate(value);
    update({ speed: value });
    refresh();
  }

  function changeLoop(next: Loop | null) {
    deck?.setLoop(next);
    update({ loop: next });
    refresh();
  }
  function startLoop(length: number) {
    const next = loopRange(deck?.position ?? position, length, bpm ?? 0, duration);
    if (!next) {
      report("Seek earlier or choose a shorter loop.");
      return false;
    }
    changeLoop(next);
    return true;
  }
  function changeBpm(value: number | null) {
    if (value !== bpm && loop) changeLoop(null);
    update({ bpm: value });
  }

  return (
    <section className="dj-deck" data-deck={id} aria-label={name}>
      <header className="dj-deck-header">
        <div>
          <h3>{name}</h3>
          <p className="dj-track-name" title={track?.name}>{track?.name ?? "No track loaded"}</p>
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
      {loading && <p role="status" className="dj-muted">Loading audio…</p>}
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
        <Button variant="primary" size="sm" aria-label={`${frame.playing ? "Pause" : "Play"} ${name}`} disabled={!track} onClick={play}>
          {frame.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" disabled={!track} onClick={() => seek(0)} aria-label={`Return ${name} to start`}>Start</Button>
        <span className="dj-clock">{formatClock(position)} / {formatClock(duration)}</span>
        <output aria-label={`${name} effective BPM`} className="dj-tempo">{bpm ? `${(speed * bpm).toFixed(1)} BPM` : "– BPM"}</output>
      </div>
      <div className="dj-settings">
        <label className="dj-field">
          <span>Track BPM</span>
          <input key={bpm ?? "unset"} type="number" min={30} max={300} step={0.1} placeholder="–"
            aria-label={`${name} track BPM`} disabled={!track} defaultValue={bpm ?? ""}
            onBlur={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (event.currentTarget.value === "") changeBpm(null);
              else if (value >= 30 && value <= 300) changeBpm(value);
              else event.currentTarget.value = bpm?.toString() ?? "";
            }} onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }} />
        </label>
        <label className="dj-field">
          <span>Speed <output>{Math.round(speed * 1000) / 10}%</output></span>
          <input type="range" aria-label={`${name} speed`} min={MIN_RATE} max={MAX_RATE} step={0.001} value={speed}
            disabled={!track} onChange={(event) => changeSpeed(Number(event.target.value))} />
        </label>
        <Button size="sm" disabled={!bpm || !otherBpm} onClick={() => {
          const rate = syncRate(bpm ?? 0, otherBpm ?? 0);
          if (rate !== null) changeSpeed(rate);
          else report("The matching tempo is outside the deck's speed range.");
        }}>Sync to {other}</Button>
      </div>
      <div className="dj-settings">
        <label className="dj-field">
          <span>Loop length</span>
          <select value={beats} disabled={!track} aria-label={`${name} loop length`} onChange={(event) => {
            const next = Number(event.target.value);
            if (!loop || startLoop(next)) setBeats(next);
          }}>
            {[1, 2, 4, 8, 16].map((count) => <option key={count} value={count}>{count} {count === 1 ? "beat" : "beats"}</option>)}
          </select>
        </label>
        <Button size="sm" aria-pressed={!!loop} aria-label={`Loop ${name}`} disabled={!bpm}
          onClick={() => loop ? changeLoop(null) : startLoop(beats)}>
          {loop ? "Exit loop" : "Loop"}
        </Button>
        {loop && <output className="dj-clock">{formatClock(loop.start)} – {formatClock(loop.end)}</output>}
      </div>
      <fieldset className="dj-cues">
        <legend>Hot cues</legend>
        {cues.map((cue, index) => (
          <div key={index}>
            <Button size="sm" disabled={!track} aria-label={`${cue === null ? "Set" : "Jump to"} cue ${index + 1}`}
              className={cue === null ? undefined : "dj-cue-set"} title={cue === null ? undefined : formatClock(cue)}
              onClick={() => cue === null ? update({ cues: cues.map((value, slot) => slot === index ? deck?.position ?? position : value) }) : seek(cue)}>
              {index + 1}
            </Button>
            <button type="button" disabled={cue === null} aria-label={`Clear cue ${index + 1}`}
              onClick={() => update({ cues: cues.map((value, slot) => slot === index ? null : value) })}>×</button>
          </div>
        ))}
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
