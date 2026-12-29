import type { CSSProperties, ReactNode } from "react";
import { ECHO_BEATS, type DeckId } from "../../studio/dj/engine";
import { CROSSFADER_SIDES, type CrossfaderSide } from "../../studio/dj/decks";
import { EQ_MAX_DB, EQ_MIN_DB, type DeckState, type DjControlDispatch } from "../../studio/dj/controls";
import { toDb } from "../../studio/model";
import { DjKnob } from "./DjKnob";
import type { HeadphoneCue } from "./DjAudioDevices";

import { t } from "../../i18n";
const BANDS = [["high", "Hi"], ["mid", "Mid"], ["low", "Low"]] as const;
const echoLabel = (beats: number) => beats === 0.25 ? "1/4 beat" : beats === 0.5 ? "1/2 beat" : beats === 0.75 ? "3/4 beat" : "1 beat";
const echoShort = (beats: number) => beats === 0.25 ? "¼" : beats === 0.5 ? "½" : beats === 0.75 ? "¾" : "1";
const signedDb = (db: number) => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db).toFixed(Number.isInteger(db) ? 0 : 1)} dB`;

/** Position on a 48 dB meter scale. */
export function meterFill(level: number) {
  if (!(level > 0)) return 0;
  return Math.max(0, Math.min(1, (toDb(level) + 48) / 48));
}

/** A segmented LED meter. The native meter stays in the page for assistive technology. */
export function DjLevelMeter({ label, level }: { label: string; level: number }) {
  const value = Math.min(level, 1);
  return (
    <div className="dj-led" data-clip={level >= 0.99 || undefined} style={{ "--fill": meterFill(level) } as CSSProperties}>
      <meter aria-label={label} min={0} max={1} low={0.7} high={0.9} optimum={0.5} value={value} />
      <i aria-hidden="true" />
    </div>
  );
}

/** How far apart two decks' beats are, as a needle either side of centre. */
export function DjPhaseMeter({ phase, pair = ["A", "B"] }: { phase: number | null; pair?: readonly [DeckId, DeckId] | null }) {
  const locked = phase !== null && Math.abs(phase) < 0.03;
  const text = !pair ? "Needs two decks"
    : phase === null ? (pair[0] === "A" && pair[1] === "B" ? "Needs a beat grid on both decks" : `Needs a beat grid on decks ${pair[0]} and ${pair[1]}`)
    : locked ? "In phase" : `${pair[1]} ${phase > 0 ? "ahead" : "behind"} by ${Math.abs(phase).toFixed(2)} beat`;
  return (
    <div className="dj-phase" title={pair ? `Beat phase of deck ${pair[1]} against deck ${pair[0]}` : undefined} data-state={phase === null ? "off" : locked ? "locked" : "drift"}
      style={{ "--phase": phase ?? 0 } as CSSProperties}>
      <span className="dj-phase-label">{t("Phase")}</span>
      <div className="dj-phase-track" aria-hidden="true"><i /></div>
      <output aria-label={t("Beat phase")} className="dj-phase-text">{text}</output>
    </div>
  );
}

export function DjChannelStrip({ id, state, level, dispatch, headphones, side, onSide, fader = 0, crossfaders = 1, onFader }: {
  id: DeckId; state: DeckState; level: number; dispatch: DjControlDispatch; headphones: HeadphoneCue | null;
  /** The crossfader side; the switch shows when `onSide` is given. */
  side?: CrossfaderSide;
  onSide?: (side: CrossfaderSide) => void;
  /** Which crossfader the channel is on; the choice shows when the mixer has several. */
  fader?: number;
  crossfaders?: number;
  onFader?: (fader: number) => void;
}) {
  const name = `Deck ${id}`;
  const { track, eq, kills, filter, echo, volume, trim } = state;
  const off = !track;
  return (
    <section className="dj-strip" data-deck={id} aria-label={`Channel ${id}`}>
      <div className="dj-strip-head">
      <h4 className="dj-strip-title"><span>{id}</span><small>{track ? track.name : t("Empty")}</small></h4>
      <button type="button" className="dj-phones" aria-pressed={!!headphones?.decks[id]} disabled={!headphones?.enabled}
        aria-label={`Headphones Deck ${id}`}
        title={headphones?.enabled ? t("Hear this deck in your headphones before the crossfader") : t("Enable headphone cue under DJ audio devices first")}
        onClick={() => headphones?.toggle(id)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 10V8a5.5 5.5 0 0 1 11 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" /><rect x="1.5" y="9" width="3" height="5" rx="1" fill="currentColor" /><rect x="11.5" y="9" width="3" height="5" rx="1" fill="currentColor" /></svg>
        {t("Cue")}
      </button>
      </div>
      <div className="dj-strip-knobs">
        <DjKnob label={t("Trim")} ariaLabel={`${name} trim`} min={EQ_MIN_DB} max={EQ_MAX_DB} step={0.1} value={trim} rest={0}
          disabled={off} display={signedDb(trim)} onChange={(db) => void dispatch({ type: "trim", deck: id, db })} />
        {BANDS.map(([band, label]) => (
          <DjKnob key={band} label={label} ariaLabel={`${name} ${band} EQ`} min={EQ_MIN_DB} max={EQ_MAX_DB} step={1} value={eq[band]} rest={0}
            disabled={off} tone={kills[band] ? "kill" : undefined} display={kills[band] ? "Killed" : signedDb(eq[band])}
            onChange={(db) => void dispatch({ type: "eq", deck: id, band, db })}>
            <button type="button" className="dj-kill" aria-pressed={kills[band]} disabled={off}
              aria-label={`Kill ${name} ${band}`} onClick={() => void dispatch({ type: "kill", deck: id, band })}>{t("Kill")}</button>
          </DjKnob>
        ))}
        <DjKnob label={t("Filter")} ariaLabel={`${name} filter`} min={-1} max={1} step={0.01} value={filter} rest={0}
          disabled={off} tone={filter !== 0 ? "active" : undefined}
          display={filter === 0 ? "Off" : `${filter < 0 ? "Low pass" : "High pass"}`}
          onChange={(value) => void dispatch({ type: "filter", deck: id, value })} />
        <DjKnob label={t("Echo")} ariaLabel={`${name} echo amount`} min={0} max={1} step={0.01} value={echo.amount}
          disabled={off} tone={echo.amount > 0 ? "active" : undefined}
          display={echo.amount ? `${Math.round(echo.amount * 100)}%` : "Off"}
          onChange={(amount) => void dispatch({ type: "echo", deck: id, amount })}>
          <label className="dj-echo-time" title={state.bpm ? t("Echo time, following the deck's tempo") : t("Set the track BPM to time the echo in beats")}>
            <span className="dj-visually-hidden">{t("Echo time")}</span>
            <select value={echo.beats} disabled={off} aria-label={`${name} echo time`}
              onChange={(event) => void dispatch({ type: "echo", deck: id, beats: Number(event.target.value) })}>
              {ECHO_BEATS.map((beats) => <option key={beats} value={beats} label={echoShort(beats)}>{echoLabel(beats)}</option>)}
            </select>
          </label>
        </DjKnob>
      </div>
      <div className="dj-strip-fader">
        <DjLevelMeter label={`${name} level`} level={level} />
        <input type="range" className="dj-vfader" aria-label={`${name} volume`} aria-valuetext={`${Math.round(volume * 100)}%`}
          min={0} max={1} step={0.01} value={volume} disabled={off}
          onChange={(event) => void dispatch({ type: "volume", deck: id, value: Number(event.target.value) })} />
        <output className="dj-strip-volume">{Math.round(volume * 100)}%</output>
      </div>
      {onSide && (
        <div className="dj-xf-assign" role="radiogroup" aria-label={`${name} crossfader side`}>
          {CROSSFADER_SIDES.map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={side === option.id} title={option.label}
              aria-label={`${name}: ${option.label}`} onClick={() => onSide(option.id)}>{option.short}</button>
          ))}
        </div>
      )}
      {onFader && crossfaders > 1 && (
        <label className="dj-xf-pick" title={t("The crossfader this channel is on")}>
          <span aria-hidden="true">XF</span>
          <select aria-label={`${name} crossfader`} value={fader} disabled={side === "thru"} onChange={(event) => onFader(Number(event.target.value))}>
            {Array.from({ length: crossfaders }, (_, n) => <option key={n} value={n} label={String(n + 1)}>{t("Crossfader")}{" "}{n + 1}</option>)}
          </select>
        </label>
      )}
    </section>
  );
}

/** Phase meter, master level, booth level and the mix recorder. */
export function DjMasterSection({ peak, master, booth, boothOn, dispatch, recorder, phase = null, pair }: {
  peak: number;
  master: number;
  /** The booth output's level; the knob is live once a booth device is on. */
  booth?: number;
  boothOn?: boolean;
  dispatch: DjControlDispatch;
  recorder: ReactNode;
  phase?: number | null;
  pair?: readonly [DeckId, DeckId] | null;
}) {
  return (
    <div className="dj-mixer-center">
      <DjPhaseMeter phase={phase} pair={pair} />
      <div className="dj-master">
        <DjKnob label={t("Master")} ariaLabel={t("Master level")} min={0} max={1.5} step={0.01} value={master} rest={1}
          display={`${Math.round(master * 100)}%`} onChange={(value) => void dispatch({ type: "master", value })} />
        <div className="dj-master-meter">
          <DjLevelMeter label={t("Master output level")} level={peak} />
          <output className="dj-master-db">{peak > 0.001 ? `${toDb(peak).toFixed(0)} dB` : "−∞"}</output>
        </div>
        {booth !== undefined && (
          <div title={boothOn ? t("Level of the booth output; the master level does not move it") : t("Choose a booth output under DJ audio devices first")}>
            <DjKnob label={t("Booth")} ariaLabel={t("Booth level")} min={0} max={1.5} step={0.01} value={booth} rest={1} disabled={!boothOn}
              display={boothOn ? `${Math.round(booth * 100)}%` : "Off"} onChange={(value) => void dispatch({ type: "booth", value })} />
          </div>
        )}
      </div>
      {recorder}
    </div>
  );
}

/** The crossfader, labelled with the decks on each side. */
export function DjCrossfader({ crossfader, sharpCrossfade, onCurve, dispatch, left = "A", right = "B", index = 0, count = 1 }: {
  crossfader: number;
  /** Which crossfader this is, and how many the mixer has; with several, each is numbered. */
  index?: number;
  count?: number;
  sharpCrossfade: boolean;
  onCurve: (sharp: boolean) => void;
  dispatch: DjControlDispatch;
  /** The decks on each side, e.g. "A C". */
  left?: string;
  right?: string;
}) {
  const name = count > 1 ? `Crossfader ${index + 1}` : "Crossfader";
  const command = (value: number) => ({ type: "crossfader" as const, value, ...(index ? { index } : {}) });
  return (
    <div className="dj-crossfade" data-crossfader={index + 1}>
      <div className="dj-crossfade-head">
        <span>{name}</span>
        <output>{crossfader === 0 ? t("Centre") : `${(crossfader < 0 ? left : right) || "–"} ${Math.round(Math.abs(crossfader) * 100)}%`}</output>
        <select aria-label={`${name} curve`} value={sharpCrossfade ? "sharp" : "smooth"} onChange={(event) => onCurve(event.target.value === "sharp")}>
          <option value="smooth">{t("Equal power")}</option>
          <option value="sharp">{t("Sharp cuts")}</option>
        </select>
      </div>
      <div className="dj-crossfade-track">
        <b aria-hidden="true">{left || "–"}</b>
        <input aria-label={name} type="range" min={-1} max={1} step={0.01} value={crossfader}
          onDoubleClick={() => void dispatch(command(0))}
          onChange={(event) => void dispatch(command(Number(event.target.value)))} />
        <b aria-hidden="true">{right || "–"}</b>
      </div>
    </div>
  );
}
