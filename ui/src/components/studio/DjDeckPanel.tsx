import { useEffect, useRef, useState } from "react";
import { formatClock } from "../../studio/model";
import type { DeckId } from "../../studio/dj/engine";
import {
  CUE_SLOTS, heardKey, JUMP_BEATS, LOOP_LENGTHS, loopLengthLabel, ROLL_BEATS, SPEED_RANGES, speedRange,
  type DeckFrame, type DeckState, type DjControlDispatch, type LoopLength, type SpeedRange,
} from "../../studio/dj/controls";
import { BEAT_FX, divisionLabel } from "../../studio/dj/beatFx";
import { PHRASE_LABELS, phraseAt } from "../../studio/dj/energy";
import { DjFxUnit } from "./DjSampler";
import { camelotName, harmonicMatch, keyName, type MusicalKey } from "../../studio/dj/key";
import { tapTempo } from "../../studio/dj/math";
import { barBeat } from "../../studio/dj/phase";
import { DjDetailWave, DjOverviewWave } from "./DjWaveform";
import { hotCueMarkers, markerFileName, markersCsv } from "../../studio/markerExport";
import { download } from "./studioPrefs";

import { t } from "../../i18n";
/** Seconds of audio across the detail waveform at each zoom step. */
export const WAVE_SPANS = [32, 16, 8, 4, 2] as const;
const DEFAULT_SPAN = 8;
const shortLoop = (beats: number) => beats === 0.25 ? "¼" : beats === 0.5 ? "½" : String(beats);

export const PAD_MODES = [
  { id: "hot", label: "Hot cues" },
  { id: "roll", label: "Loop roll" },
  { id: "jump", label: "Beat jump" },
  { id: "fx", label: "Beat FX" },
  { id: "sampler", label: "Sampler" },
] as const;
export type PadMode = typeof PAD_MODES[number]["id"];
const PAD_KEY = "audiotheca.dj.padMode.v1.";
function readPadMode(id: DeckId): PadMode {
  try {
    const saved = localStorage.getItem(PAD_KEY + id);
    return PAD_MODES.find((mode) => mode.id === saved)?.id ?? "hot";
  } catch {
    return "hot";
  }
}

/** The sampler as the deck's pads see it. */
export type DeckSamplerPads = { names: (string | null)[]; playing: (slot: number) => boolean };

/** m:ss.s, compact enough for the deck header. */
export function deckClock(seconds: number) {
  const t = Math.max(0, seconds);
  const minutes = Math.floor(t / 60);
  return `${minutes}:${(t - minutes * 60).toFixed(1).padStart(4, "0")}`;
}
export const pitchLabel = (speed: number) => {
  const percent = (speed - 1) * 100;
  return `${percent > 0.0049 ? "+" : percent < -0.0049 ? "−" : "±"}${Math.abs(percent).toFixed(2)}%`;
};

/** Stems for the loaded track, when it has been separated. */
export type DeckStemsControl = {
  /** How many separated stems exist for the loaded track. */
  available: number;
  playing: { name: string; level: number }[];
  busy: boolean;
  load: () => void;
  clear: () => void;
  setLevel: (name: string, level: number) => void;
};

export function DjDeckPanel({ id, state, frame, otherBpm, otherKey, keyLockAvailable, load, dispatch, stems, partner, sampler }: {
  id: DeckId;
  /** The deck Sync matches; without it, decks A and B pair up. */
  partner?: DeckId | null;
  state: DeckState;
  frame: DeckFrame;
  otherBpm: number | null;
  otherKey: MusicalKey | null;
  keyLockAvailable: boolean;
  load: (file: File) => void;
  dispatch: DjControlDispatch;
  stems?: DeckStemsControl;
  sampler?: DeckSamplerPads;
}) {
  const [zoom, setZoom] = useState(DEFAULT_SPAN);
  const [padMode, setPadModeState] = useState<PadMode>(() => readPadMode(id));
  const setPadMode = (mode: PadMode) => {
    setPadModeState(mode);
    try { localStorage.setItem(PAD_KEY + id, mode); } catch { /* Optional preference. */ }
  };
  const taps = useRef<{ track: DeckState["track"]; times: number[] }>({ track: null, times: [] });
  const name = `Deck ${id}`;
  const other = partner === undefined ? (id === "A" ? "Deck B" : "Deck A") : partner ? `Deck ${partner}` : "another deck";
  const { track, bpm, beatOrigin, loading, speed, cues, loop, loopBeats, keyLock } = state;
  const range = state.speedRange;
  const pitch = speedRange(range);
  const key = heardKey(state);
  const matches = key && otherKey ? harmonicMatch(key, otherKey) : null;
  const duration = track?.duration ?? 0;
  const position = Math.min(frame.position, duration);
  const remaining = Math.max(0, duration - position);
  const effective = bpm ? speed * bpm : null;
  const synced = !!(effective && otherBpm && Math.abs(effective - otherBpm) < 0.05);
  const ending = !!track && frame.playing && remaining < 30;
  const marks = { track, frame, speed, bpm, beatOrigin, cues, loop };
  const counter = track && bpm && beatOrigin !== null ? barBeat(position, bpm, beatOrigin) : null;
  const phrase = phraseAt(state.phrases, position);
  /** A pad that acts while held: press and release map to `active`. */
  const holdPad = (act: (active: boolean) => void) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      act(true);
    },
    onPointerUp: () => act(false),
    onPointerCancel: () => act(false),
    onKeyDown: (event: React.KeyboardEvent) => {
      if ((event.key === " " || event.key === "Enter") && !event.repeat) {
        event.preventDefault();
        act(true);
      }
    },
    onKeyUp: (event: React.KeyboardEvent) => { if (event.key === " " || event.key === "Enter") act(false); },
  });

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
  const bending = useRef(false);
  const releaseBend = () => {
    if (!bending.current) return;
    bending.current = false;
    void dispatch({ type: "nudge", deck: id, direction: 0 });
  };
  const releaseBendNow = useRef(releaseBend);
  releaseBendNow.current = releaseBend;
  // The bend buttons turn off when the deck stops, and a disabled button may never report its release.
  useEffect(() => {
    if (!frame.playing) releaseBendNow.current();
  }, [frame.playing]);
  const bendButton = (direction: -1 | 1) => {
    const bend = () => {
      bending.current = true;
      void dispatch({ type: "nudge", deck: id, direction });
    };
    const release = releaseBend;
    return <button type="button" key={direction} className="dj-btn dj-btn-small" disabled={!frame.playing}
      aria-label={direction < 0 ? t("Pitch bend −") : t("Pitch bend +")} title={direction < 0 ? t("Hold to slow down briefly") : t("Hold to speed up briefly")}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        bend();
      }}
      onLostPointerCapture={release} onBlur={release}
      onKeyDown={(event) => { if (event.key === " " || event.key === "Enter") bend(); }}
      onKeyUp={(event) => { if (event.key === " " || event.key === "Enter") release(); }}>
      {direction < 0 ? "◀" : "▶"}
    </button>;
  };

  return (
    <section className="dj-deck" data-deck={id} data-loaded={!!track || undefined} data-playing={frame.playing || undefined} aria-label={name}>
      <header className="dj-deck-header">
        <span className="dj-deck-badge" aria-hidden="true">{id}</span>
        <div className="dj-deck-title">
          <h3 className="dj-visually-hidden">{name}</h3>
          <p className="dj-track-name" title={track?.name}>{loading ? t("Loading audio…") : track?.name ?? t("No track loaded")}</p>
          {loading && <span role="status" className="dj-visually-hidden">{t("Loading audio…")}</span>}
          <p className="dj-deck-meta">
            <output aria-label={`${name} key`} className="dj-key" data-match={matches === null ? undefined : String(matches)}
              title={key ? (matches === null ? t("Detected key") : matches ? t("Mixes harmonically with the other deck") : t("Clashes with the other deck's key")) : t("No clear key found")}>
              {key ? `${camelotName(key)} · ${keyName(key)}` : t("– key")}
            </output>
            {beatOrigin !== null && <span className="dj-grid-chip" role="status" title={t("Cues, loops and beat jumps snap to this grid")}>{t("Beat grid aligned")}</span>}
            {state.energy !== null && <span className="dj-energy-chip" aria-label={`${name} energy ${state.energy} of 10`} title={t("Energy, 1 (ambient) to 10 (peak time)")} data-energy={state.energy}>E{state.energy}</span>}
            {phrase && <span className="dj-phrase-chip" data-phrase={phrase.label} title={`${PHRASE_LABELS[phrase.label]}, ${phrase.bars} bars, energy ${phrase.energy}`}>{PHRASE_LABELS[phrase.label]}</span>}
            {counter && <span className="dj-beat-counter" title={`Bar ${counter.bar}, beat ${counter.beat}`}>
              <span aria-hidden="true">{[1, 2, 3, 4].map((beat) => <i key={beat} data-on={beat === counter.beat || undefined} />)}</span>
              <b>{counter.bar}.{counter.beat}</b>
            </span>}
          </p>
        </div>
        <div className="dj-deck-readout">
          <output aria-label={`${name} effective BPM`} className="dj-tempo" data-synced={synced || undefined}>
            {effective ? `${effective.toFixed(1)} BPM` : t("– BPM")}
          </output>
          <span className="dj-pitch-readout">{pitchLabel(speed)}</span>
        </div>
        <div className="dj-deck-time">
          <span className="dj-clock" aria-label={`${name} elapsed`}>{deckClock(position)}</span>
          <span className="dj-clock dj-remaining" data-ending={ending || undefined} aria-label={`${name} remaining`}>−{deckClock(remaining)}</span>
        </div>
        <label className="dj-btn dj-file">
          <span>{t("Load")}</span>
          <input type="file" accept="audio/*,.aiff,.aif,.flac,.opus,.m4a" aria-label={`Load audio for ${name}`}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) load(file);
            }} />
        </label>
      </header>

      <div className="dj-overview">
        <DjOverviewWave marks={marks} />
        {!!state.phrases.length && duration > 0 && (
          <div className="dj-phrases" aria-label={`${name} phrases`} role="list">
            {state.phrases.map((part) => (
              <span key={part.start} role="listitem" className="dj-phrase" data-phrase={part.label}
                style={{ left: `${part.start / duration * 100}%`, width: `${(part.end - part.start) / duration * 100}%` }}
                title={`${PHRASE_LABELS[part.label]} at ${formatClock(part.start)}, ${part.bars} bars, energy ${part.energy}`}>
                {PHRASE_LABELS[part.label]}
              </span>
            ))}
          </div>
        )}
        <input type="range" aria-label={`${name} position`} aria-valuetext={formatClock(position)} disabled={!track}
          min={0} max={duration || 1} step={0.01} value={position} onChange={(event) => seek(Number(event.target.value))} />
      </div>
      <div className="dj-detail">
        <DjDetailWave marks={marks} seconds={zoom} label={`${name} waveform, ${zoom} seconds across`} onSeek={seek} />
        {!track && <p className="dj-wave-empty">{loading ? t("Analysing…") : t("Load a file or pick a track from the library")}</p>}
        <div className="dj-zoom" role="group" aria-label={`${name} waveform zoom`}>
          <button type="button" className="dj-btn dj-btn-icon" aria-label={t("Zoom out waveform")} disabled={zoom >= WAVE_SPANS[0]}
            onClick={() => setZoom(WAVE_SPANS[Math.max(0, WAVE_SPANS.indexOf(zoom as typeof WAVE_SPANS[number]) - 1)])}>−</button>
          <button type="button" className="dj-btn dj-btn-icon" aria-label={t("Zoom in waveform")} disabled={zoom <= WAVE_SPANS[WAVE_SPANS.length - 1]}
            onClick={() => setZoom(WAVE_SPANS[Math.min(WAVE_SPANS.length - 1, WAVE_SPANS.indexOf(zoom as typeof WAVE_SPANS[number]) + 1)])}>+</button>
        </div>
      </div>

      <div className="dj-deck-body">
        <div className="dj-deck-main">
          <div className="dj-transport">
            <button type="button" className="dj-btn dj-round dj-cue-button" disabled={!track} aria-label={t("Cue transport")}
              onClick={() => void dispatch({ type: "transport-cue", deck: id })}
              title={t("Stopped: set the cue here (it never starts playback). Playing: return to the cue and stop.")}>CUE</button>
            <button type="button" className="dj-btn dj-round dj-play-button" data-playing={frame.playing || undefined} disabled={!track}
              aria-label={`${frame.playing ? "Pause" : "Play"} ${name}`} onClick={() => void dispatch({ type: "toggle-play", deck: id })}>
              <span aria-hidden="true">{frame.playing ? "❚❚" : "▶"}</span>
            </button>
            <div className="dj-transport-side">
              <button type="button" className="dj-btn" data-lit={synced || undefined} disabled={!bpm || !otherBpm}
                aria-label={`Sync to ${other}`} title={`Match ${other}'s tempo, and its beat phase when both decks have a beat grid`}
                onClick={() => void dispatch({ type: "sync", deck: id, targetBpm: otherBpm ?? 0 })}>{t("Sync")}</button>
              <button type="button" className="dj-btn" aria-pressed={keyLock} disabled={!track || !keyLockAvailable}
                title={keyLockAvailable ? t("Keep the original pitch when the speed changes") : t("Key lock needs audio worklet support")}
                onClick={() => void dispatch({ type: "key-lock", deck: id })}>
                {keyLock ? t("Key lock on") : t("Key lock")}
              </button>
              <button type="button" className="dj-btn dj-btn-small" disabled={!track} onClick={() => seek(0)} aria-label={`Return ${name} to start`}>{t("⏮ Start")}</button>
            </div>
          </div>

          <fieldset className="dj-cues" data-pad-mode={padMode}>
            <legend className="dj-pad-legend">
              <span className="dj-visually-hidden">{t("Pads:")}{" "}</span>
              <select aria-label={`${name} pad mode`} value={padMode} onChange={(event) => setPadMode(event.target.value as PadMode)}>
                {PAD_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
              </select>
            </legend>
            {padMode === "fx" && (
              <DjFxUnit label={`${name} beat FX`} state={state.fx} disabled={!track}
                set={(patch) => void dispatch({ type: "beat-fx", deck: id, ...patch })} />
            )}
            {padMode === "roll" && ROLL_BEATS.map((beats) => (
              <div key={beats} className="dj-pad" data-set={state.roll === beats || undefined}>
                <button type="button" disabled={!bpm} aria-label={`Roll ${divisionLabel(beats)} beat on ${name}`}
                  title={t("Hold to repeat; on release the track carries on where it would have been")}
                  {...holdPad((active) => void dispatch({ type: "loop-roll", deck: id, beats, active }))}>
                  <b>{divisionLabel(beats)}</b><small>{t("Roll")}</small>
                </button>
              </div>
            ))}
            {padMode === "jump" && JUMP_BEATS.map((beats) => (
              <div key={beats} className="dj-pad">
                <button type="button" disabled={!bpm} aria-label={`Jump ${beats > 0 ? "forward" : "back"} ${Math.abs(beats)} beats on ${name}`}
                  onClick={() => void dispatch({ type: "beat-jump", deck: id, direction: beats > 0 ? 1 : -1, beats: Math.abs(beats) })}>
                  <b>{beats > 0 ? "+" : "−"}{divisionLabel(Math.abs(beats))}</b><small>beats</small>
                </button>
              </div>
            ))}
            {padMode === "fx" && BEAT_FX.map((fx) => (
              <div key={fx.id} className="dj-pad" data-set={(state.fx.on && state.fx.effect === fx.id) || undefined}>
                <button type="button" disabled={!track} aria-label={`Hold ${fx.label} on ${name}`} title={`${fx.hint}. Hold to apply.`}
                  {...holdPad((active) => void dispatch({ type: "beat-fx", deck: id, effect: fx.id, on: active }))}>
                  <b>{fx.label}</b><small>{divisionLabel(state.fx.division)}</small>
                </button>
              </div>
            ))}
            {padMode === "sampler" && CUE_SLOTS.map((slot) => {
              const sample = sampler?.names[slot - 1] ?? null;
              return (
                <div key={slot} className="dj-pad" data-set={sampler?.playing(slot - 1) || undefined}>
                  <button type="button" disabled={!sample} aria-label={`Sampler pad ${slot}${sample ? `, ${sample}` : ""}`}
                    {...holdPad((active) => void dispatch({ type: "sampler", slot: slot - 1, active }))}>
                    <b>{slot}</b><small>{sample ?? t("Empty")}</small>
                  </button>
                </div>
              );
            })}
            {padMode === "hot" && CUE_SLOTS.map((slot) => {
              const cue = cues[slot - 1];
              return (
                <div key={slot} className="dj-pad" data-set={cue !== null || undefined}>
                  <button type="button" disabled={!track} aria-label={`${cue === null ? "Set" : "Jump to"} cue ${slot}`}
                    title={cue === null ? t("Set a cue at the playhead") : `${state.cueNames[slot - 1] ? state.cueNames[slot - 1] + ": " : ""}Jump to ${formatClock(cue)}`}
                    onClick={() => void dispatch({ type: "hot-cue", deck: id, slot })}>
                    <b>{slot}</b>
                    <small>{cue === null ? t("Set") : deckClock(cue)}</small>
                  </button>
                  <button type="button" className="dj-pad-clear" disabled={cue === null} aria-label={`Clear cue ${slot}`}
                    onClick={() => void dispatch({ type: "clear-cue", deck: id, slot })}>×</button>
                </div>
              );
            })}
            {padMode === "hot" && track && cues.some((cue) => cue !== null) && (
              <button type="button" className="dj-cues-save" aria-label={`Save ${name} hot cues for Eidolarium`}
                title={t("Save the hot cues as a CSV file. Eidolarium's Import markers makes a cue for each one.")}
                onClick={() => download(new Blob([markersCsv(hotCueMarkers(cues))], { type: "text/csv" }), markerFileName(track.name.replace(/\.[^.]+$/, ""), "csv"))}>
                {t("Save cues for Eidolarium")}
              </button>
            )}
          </fieldset>

          <div className="dj-loops" role="group" aria-label={`${name} loops`}>
            <div className="dj-loop-size">
              <button type="button" className="dj-btn dj-btn-icon" disabled={!track || loopBeats === LOOP_LENGTHS[0]} aria-label={`Halve ${name} loop`}
                onClick={() => void dispatch({ type: "loop-halve", deck: id })}>½</button>
              <label className="dj-loop-length">
                <span className="dj-visually-hidden">{t("Loop length")}</span>
                <select value={loopBeats} disabled={!track} aria-label={`${name} loop length`} title={t("Loop length in beats")}
                  onChange={(event) => void dispatch({ type: "loop-length", deck: id, beats: Number(event.target.value) as LoopLength })}>
                  {LOOP_LENGTHS.map((count) => <option key={count} value={count}>{loopLengthLabel(count)}</option>)}
                </select>
                <span aria-hidden="true" className="dj-loop-beats">{shortLoop(loopBeats)}</span>
              </label>
              <button type="button" className="dj-btn dj-btn-icon" disabled={!track || loopBeats === LOOP_LENGTHS[LOOP_LENGTHS.length - 1]} aria-label={`Double ${name} loop`}
                onClick={() => void dispatch({ type: "loop-double", deck: id })}>2×</button>
            </div>
            <button type="button" className="dj-btn dj-loop-toggle" aria-pressed={!!loop} aria-label={`Loop ${name}`} disabled={!bpm}
              title={bpm ? undefined : t("Set the track BPM to loop in beats")}
              onClick={() => void dispatch({ type: "toggle-loop", deck: id })}>
              {loop ? t("Exit loop") : t("Loop")}
            </button>
            <button type="button" className="dj-btn dj-btn-small" disabled={!loop} aria-label={t("Loop back")} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: -1 })}>{t("◀ Move")}</button>
            <button type="button" className="dj-btn dj-btn-small" disabled={!loop} aria-label={t("Loop forward")} onClick={() => void dispatch({ type: "shift-loop", deck: id, direction: 1 })}>{t("Move ▶")}</button>
            <button type="button" className="dj-btn dj-btn-small" disabled={!bpm} aria-label={t("Back 4 beats")} onClick={() => void dispatch({ type: "beat-jump", deck: id, direction: -1 })}>◀◀ 4</button>
            <button type="button" className="dj-btn dj-btn-small" disabled={!bpm} aria-label={t("Forward 4 beats")} onClick={() => void dispatch({ type: "beat-jump", deck: id, direction: 1 })}>4 ▶▶</button>
          </div>
        </div>

        <div className="dj-pitch">
          <span className="dj-pitch-end" aria-hidden="true">−</span>
          <input type="range" className="dj-vfader dj-pitch-fader" aria-label={`${name} speed`} aria-valuetext={pitchLabel(speed)}
            min={Math.min(pitch.min, speed)} max={Math.max(pitch.max, speed)}
            step={range === "8" ? 0.0005 : 0.001} value={speed} disabled={!track}
            onDoubleClick={() => void dispatch({ type: "speed", deck: id, rate: 1 })}
            onChange={(event) => void dispatch({ type: "speed", deck: id, rate: Number(event.target.value) })} />
          <span className="dj-pitch-end" aria-hidden="true">+</span>
          <select className="dj-pitch-range" value={range} aria-label={`${name} speed range`} disabled={!track}
            onChange={(event) => void dispatch({ type: "speed-range", deck: id, range: event.target.value as SpeedRange })}>
            {SPEED_RANGES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          <button type="button" className="dj-btn dj-btn-small" disabled={!track || speed === 1} aria-label={t("Reset speed")}
            onClick={() => void dispatch({ type: "speed", deck: id, rate: 1 })}>{t("Reset")}</button>
          <div className="dj-bend">{bendButton(-1)}{bendButton(1)}</div>
        </div>
      </div>

      <div className="dj-tempo-tools" role="group" aria-label={`${name} tempo and beat grid`}>
          <label className="dj-field dj-bpm-field">
            <span>{t("Track BPM")}</span>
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
          <button type="button" className="dj-btn" disabled={!track} title={t("Tap at least four beats to set the tempo")} onClick={tap}>{t("Tap tempo")}</button>
          <button type="button" className="dj-btn" disabled={!bpm || bpm < 60} onClick={() => void dispatch({ type: "track-bpm", deck: id, bpm: (bpm ?? 0) / 2 })}>{t("Half BPM")}</button>
          <button type="button" className="dj-btn" disabled={!bpm || bpm > 150} onClick={() => void dispatch({ type: "track-bpm", deck: id, bpm: (bpm ?? 0) * 2 })}>{t("Double BPM")}</button>
          <button type="button" className="dj-btn" disabled={!bpm} title={t("Place a downbeat at the playhead to align new cues and loops")}
            onClick={() => void dispatch({ type: "align-beat", deck: id })}>{t("Set beat at playhead")}</button>
      </div>
      {stems && track && (stems.available > 0 || stems.playing.length > 0) && (
        <div className="dj-stems" role="group" aria-label={`${name} stems`}>
          {stems.playing.length === 0 ? (
            <button type="button" className="dj-btn" disabled={stems.busy} title={t("Play the separated drums, bass, vocals and the rest in sync, each with its own level")}
              onClick={stems.load}>
              {stems.busy ? t("Loading stems…") : `Play as ${stems.available} stems`}
            </button>
          ) : (
            <>
              {stems.playing.map((stem) => (
                <label key={stem.name} className="dj-field dj-stem">
                  <button type="button" className="dj-btn dj-btn-small" aria-pressed={stem.level === 0}
                    aria-label={`Mute ${stem.name} on ${name}`} onClick={() => stems.setLevel(stem.name, stem.level === 0 ? 1 : 0)}>
                    {stem.level === 0 ? t("Muted") : t("Mute")}
                  </button>
                  <span>{stem.name}</span>
                  <input type="range" min={0} max={1.5} step={0.01} value={stem.level} aria-label={`${stem.name} level on ${name}`}
                    onChange={(event) => stems.setLevel(stem.name, event.currentTarget.valueAsNumber)} />
                </label>
              ))}
              <button type="button" className="dj-btn dj-btn-small" onClick={stems.clear}>{t("Full track")}</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
