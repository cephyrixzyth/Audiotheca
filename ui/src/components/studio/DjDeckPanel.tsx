import { useMemo, useRef, useState, type CSSProperties } from "react";
import { Button } from "../../ui";
import { formatClock, fromDb } from "../../studio/model";
import { ECHO_BEATS, type DeckId, type DjDeck, type EqBand } from "../../studio/dj/engine";
import { CUE_SLOTS, heardKey, LOOP_LENGTHS, loopLengthLabel, type DeckFrame, type DeckState, type DjControlDispatch, type LoopLength } from "../../studio/dj/controls";
import { camelotName, harmonicMatch, keyName, type MusicalKey } from "../../studio/dj/key";
import { MAX_RATE, MIN_RATE, tapTempo } from "../../studio/dj/math";

const BANDS: EqBand[] = ["low", "mid", "high"];
const KILL_DB = -60;
const PITCH_RANGES = [
  { id: "8", label: "±8%", min: 0.92, max: 1.08 },
  { id: "16", label: "±16%", min: 0.84, max: 1.16 },
  { id: "50", label: "±50%", min: MIN_RATE, max: 1.5 },
  { id: "wide", label: "½× to 2×", min: MIN_RATE, max: MAX_RATE },
] as const;
const echoLabel = (beats: number) => beats === 0.25 ? "1/4 beat" : beats === 0.5 ? "1/2 beat" : beats === 0.75 ? "3/4 beat" : "1 beat";

export function DjDeckPanel({ id, state, frame, deck, otherBpm, otherKey, keyLockAvailable, load, dispatch }: {
  id: DeckId;
  state: DeckState;
  frame: DeckFrame;
  deck: DjDeck | undefined;
  otherBpm: number | null;
  otherKey: MusicalKey | null;
  keyLockAvailable: boolean;
  load: (file: File) => void;
  dispatch: DjControlDispatch;
}) {
  const [eq, setEq] = useState({ low: 0, mid: 0, high: 0 });
  const [kills, setKills] = useState({ low: false, mid: false, high: false });
  const [range, setRange] = useState<typeof PITCH_RANGES[number]["id"]>("wide");
  const [filter, setFilter] = useState(0);
  const [trim, setTrim] = useState(0);
  const [zoom, setZoom] = useState(1);
  const taps = useRef<{ track: DeckState["track"]; times: number[] }>({ track: null, times: [] });
  const name = `Deck ${id}`;
  const other = id === "A" ? "Deck B" : "Deck A";
  const { track, bpm, beatOrigin, loading, speed, cues, loop, loopBeats, keyLock, volume, echo } = state;
  const pitch = PITCH_RANGES.find((option) => option.id === range) ?? PITCH_RANGES[3];
  const key = heardKey(state);
  const matches = key && otherKey ? harmonicMatch(key, otherKey) : null;
  const duration = track?.duration ?? 0;
  const position = Math.min(frame.position, duration);
  const span = duration / zoom;
  const start = Math.max(0, Math.min(duration - span, position - span / 2));
  const end = start + span;
  const percent = (time: number) => (time - start) / span * 100;
  const bars = useMemo(() => {
    if (!track || !duration) return [];
    const first = Math.floor(start / duration * track.peaks.length);
    const count = Math.max(1, Math.ceil(span / duration * track.peaks.length));
    return Array.from({ length: 110 }, (_, i) => {
      const lo = first + Math.floor(i * count / 110);
      const hi = Math.min(track.peaks.length, first + Math.ceil((i + 1) * count / 110));
      let peak = 0;
      for (let index = lo; index < hi; index++) peak = Math.max(peak, track.peaks[index]);
      return peak;
    });
  }, [track, duration, span, start]);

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
          {bars.map((peak, index) => (
            <i key={index} style={{ "--height": `${Math.max(5, peak * 100)}%` } as CSSProperties} />
          ))}
        </div>
        {duration > 0 && (
          <>
            {loop && loop.end > start && loop.start < end && <span className="dj-loop-area" aria-hidden="true"
              style={{ left: `${percent(Math.max(start, loop.start))}%`, width: `${percent(Math.min(end, loop.end)) - percent(Math.max(start, loop.start))}%` }} />}
            {cues.map((cue, index) => cue === null || cue < start || cue > end ? null
              : <i key={index} className="dj-cue-line" style={{ left: `${percent(cue)}%` }} aria-hidden="true" />)}
            <i className="dj-playhead" style={{ left: `${percent(position)}%` }} aria-hidden="true" />
          </>
        )}
        <input type="range" aria-label={`${name} position`} aria-valuetext={formatClock(position)} disabled={!track}
          min={start} max={end || 1} step={0.01} value={position} onChange={(event) => seek(Number(event.target.value))} />
      </div>
      <div className="dj-transport">
        <Button variant="primary" size="sm" aria-label={`${frame.playing ? "Pause" : "Play"} ${name}`} disabled={!track} onClick={() => void dispatch({ type: "toggle-play", deck: id })}>
          {frame.playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" disabled={!track} onClick={() => seek(0)} aria-label={`Return ${name} to start`}>Start</Button>
        <Button size="sm" disabled={!track} onClick={() => void dispatch({ type: "transport-cue", deck: id })}>Cue transport</Button>
        <label className="dj-field">
          <span>Waveform zoom</span>
          <select value={zoom} disabled={!track} onChange={(event) => setZoom(Number(event.target.value))}>
            {[1, 2, 4, 8].map((value) => <option key={value} value={value}>{value === 1 ? "Full track" : `${value}×`}</option>)}
          </select>
        </label>
        <span className="dj-clock">{formatClock(position)} / {formatClock(duration)}</span>
        <output aria-label={`${name} effective BPM`} className="dj-tempo">{bpm ? `${(speed * bpm).toFixed(1)} BPM` : "– BPM"}</output>
        <output aria-label={`${name} key`} className="dj-key" data-match={matches === null ? undefined : String(matches)}
          title={key ? (matches === null ? "Detected key" : matches ? "Mixes harmonically with the other deck" : "Clashes with the other deck's key") : "No clear key found"}>
          {key ? `${camelotName(key)} · ${keyName(key)}` : "– key"}
        </output>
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
          <input type="range" aria-label={`${name} speed`} min={Math.min(pitch.min, speed)} max={Math.max(pitch.max, speed)}
            step={range === "8" ? 0.0005 : 0.001} value={speed}
            disabled={!track} onChange={(event) => void dispatch({ type: "speed", deck: id, rate: Number(event.target.value) })} />
        </label>
        <label className="dj-field">
          <span>Speed range</span>
          <select value={range} aria-label={`${name} speed range`} onChange={(event) => {
            const next = PITCH_RANGES.find((option) => option.id === event.target.value);
            if (next) setRange(next.id);
          }}>
            {PITCH_RANGES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={!track || speed === 1} onClick={() => void dispatch({ type: "speed", deck: id, rate: 1 })}>Reset speed</Button>
        <Button size="sm" aria-pressed={keyLock} disabled={!track || !keyLockAvailable}
          title={keyLockAvailable ? "Keep the original pitch when the speed changes" : "Key lock needs audio worklet support"}
          onClick={() => void dispatch({ type: "key-lock", deck: id })}>
          {keyLock ? "Key lock on" : "Key lock"}
        </Button>
        <Button size="sm" disabled={!bpm || !otherBpm}
          onClick={() => void dispatch({ type: "sync", deck: id, targetBpm: otherBpm ?? 0 })}>Sync to {other}</Button>
        <Button size="sm" disabled={!track} title="Tap at least four beats to set the tempo" onClick={tap}>Tap tempo</Button>
        <Button size="sm" disabled={!bpm} title="Place a beat at the playhead to align new cues and loops"
          onClick={() => void dispatch({ type: "align-beat", deck: id })}>Set beat at playhead</Button>
        {beatOrigin !== null && <span className="dj-muted" role="status">Beat grid aligned</span>}
        <Button size="sm" disabled={!bpm || bpm < 60} onClick={() => void dispatch({ type: "track-bpm", deck: id, bpm: (bpm ?? 0) / 2 })}>Half BPM</Button>
        <Button size="sm" disabled={!bpm || bpm > 150} onClick={() => void dispatch({ type: "track-bpm", deck: id, bpm: (bpm ?? 0) * 2 })}>Double BPM</Button>
        {([-1, 1] as const).map((direction) => {
          const bend = () => deck?.setRate(speed * (1 + direction * 0.04));
          const release = () => deck?.setRate(speed);
          return <Button key={direction} size="sm" disabled={!frame.playing}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              bend();
            }}
            onLostPointerCapture={release} onBlur={release}
            onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") bend(); }}
            onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") release(); }}>
            {direction < 0 ? "Pitch bend −" : "Pitch bend +"}
          </Button>;
        })}
      </div>
      <div className="dj-settings dj-loop-settings">
        <label className="dj-field">
          <span>Loop length</span>
          <select value={loopBeats} disabled={!track} aria-label={`${name} loop length`}
            onChange={(event) => void dispatch({ type: "loop-length", deck: id, beats: Number(event.target.value) as LoopLength })}>
            {LOOP_LENGTHS.map((count) => <option key={count} value={count}>{loopLengthLabel(count)}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={!track || loopBeats === LOOP_LENGTHS[0]} aria-label={`Halve ${name} loop`}
          onClick={() => void dispatch({ type: "loop-halve", deck: id })}>½</Button>
        <Button size="sm" disabled={!track || loopBeats === LOOP_LENGTHS[LOOP_LENGTHS.length - 1]} aria-label={`Double ${name} loop`}
          onClick={() => void dispatch({ type: "loop-double", deck: id })}>2×</Button>
        <Button size="sm" aria-pressed={!!loop} aria-label={`Loop ${name}`} disabled={!bpm}
          onClick={() => void dispatch({ type: "toggle-loop", deck: id })}>
          {loop ? "Exit loop" : "Loop"}
        </Button>
        {loop && <output className="dj-clock">{formatClock(loop.start)} – {formatClock(loop.end)}</output>}
        <Button size="sm" disabled={!loop} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: -1 })}>Loop back</Button>
        <Button size="sm" disabled={!loop} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: 1 })}>Loop forward</Button>
        <Button size="sm" disabled={!bpm} onClick={() => void dispatch({ type: "beat-jump", deck: id, direction: -1 })}>Back 4 beats</Button>
        <Button size="sm" disabled={!bpm} onClick={() => void dispatch({ type: "beat-jump", deck: id, direction: 1 })}>Forward 4 beats</Button>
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
        {BANDS.map((band) => {
          const label = band === "mid" ? "Mid" : band === "low" ? "Low" : "High";
          return (
            <div key={band} className="dj-eq-band">
              <label className="dj-field">
                <span>{label} <output>{kills[band] ? "Kill" : `${eq[band]} dB`}</output></span>
                <input type="range" min={-24} max={9} value={eq[band]} disabled={!track} aria-label={`${name} ${band} EQ`}
                  onChange={(event) => {
                    const gain = Number(event.target.value);
                    setEq((current) => ({ ...current, [band]: gain }));
                    if (!kills[band]) deck?.setEq(band, gain);
                  }} />
              </label>
              <button type="button" className="dj-kill" aria-pressed={kills[band]} disabled={!track}
                aria-label={`Kill ${name} ${band}`} onClick={() => {
                  const kill = !kills[band];
                  setKills((current) => ({ ...current, [band]: kill }));
                  deck?.setEq(band, kill ? KILL_DB : eq[band]);
                }}>Kill</button>
            </div>
          );
        })}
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
          <span>Echo <output>{echo.amount ? `${Math.round(echo.amount * 100)}%` : "Off"}</output></span>
          <input type="range" min={0} max={1} step={0.01} value={echo.amount} disabled={!track} aria-label={`${name} echo amount`}
            onChange={(event) => void dispatch({ type: "echo", deck: id, amount: Number(event.target.value) })} />
        </label>
        <label className="dj-field">
          <span>Echo time</span>
          <select value={echo.beats} disabled={!track} aria-label={`${name} echo time`}
            title={bpm ? "Follows the deck's tempo" : "Set the track BPM to time the echo in beats"}
            onChange={(event) => void dispatch({ type: "echo", deck: id, beats: Number(event.target.value) })}>
            {ECHO_BEATS.map((beats) => <option key={beats} value={beats}>{echoLabel(beats)}</option>)}
          </select>
        </label>
        <label className="dj-field">
          <span>Volume <output>{Math.round(volume * 100)}%</output></span>
          <input type="range" min={0} max={1} step={0.01} value={volume} disabled={!track} aria-label={`${name} volume`}
            onChange={(event) => void dispatch({ type: "volume", deck: id, value: Number(event.target.value) })} />
        </label>
        <div className="dj-field dj-deck-meter">
          <span>Level</span>
          <meter aria-label={`${name} level`} min={0} max={1} low={0.7} high={0.9} optimum={0.5} value={Math.min(frame.level, 1)} />
        </div>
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
