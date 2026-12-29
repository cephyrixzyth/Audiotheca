import { useState } from "react";
import { mediaStreamUrl, type BrowseEntry } from "../../api/client";
import { BEAT_FX, divisionLabel, FX_DIVISIONS, SAMPLER_SLOTS, type BeatFxSettings, type SamplerMode } from "../../studio/dj/beatFx";
import type { DjControlDispatch } from "../../studio/dj/controls";
import type { DeckId } from "../../studio/dj/decks";
import type { DjEngine } from "../../studio/dj/engine";

import { t } from "../../i18n";
const MODES: { id: SamplerMode; label: string }[] = [
  { id: "oneshot", label: "One-shot" },
  { id: "loop", label: "Loop (press to start and stop)" },
  { id: "gate", label: "Hold (plays while pressed)" },
];
const CAPTURE_BEATS = [1, 2, 4, 8, 16] as const;

/** A beat effect unit: effect, division, wet level and on. */
export function DjFxUnit({ label, state, set, disabled }: {
  label: string;
  state: BeatFxSettings;
  set: (patch: Partial<BeatFxSettings>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="dj-fx-unit" role="group" aria-label={label}>
      <select aria-label={`${label} effect`} value={state.effect} disabled={disabled} onChange={(event) => set({ effect: event.target.value as BeatFxSettings["effect"] })}>
        {BEAT_FX.map((fx) => <option key={fx.id} value={fx.id} title={fx.hint}>{fx.label}</option>)}
      </select>
      <select aria-label={`${label} beats`} value={state.division} disabled={disabled} onChange={(event) => set({ division: Number(event.target.value) })}>
        {FX_DIVISIONS.map((beats) => <option key={beats} value={beats}>{divisionLabel(beats)} {beats > 1 ? "beats" : "beat"}</option>)}
      </select>
      <input type="range" min={0} max={1} step={0.01} value={state.wet} disabled={disabled} aria-label={`${label} wet level`}
        onChange={(event) => set({ wet: event.currentTarget.valueAsNumber })} />
      <button type="button" className="dj-btn" aria-pressed={state.on} disabled={disabled} onClick={() => set({ on: !state.on })}>
        {state.on ? t("FX on") : "FX"}
      </button>
    </div>
  );
}

/** Eight sample pads and the master beat effect. */
export function DjSampler({ engine, dispatch, decks, library, quantize, setQuantize, report, version }: {
  engine: () => DjEngine;
  dispatch: DjControlDispatch;
  decks: { id: DeckId; loaded: boolean; position: number; bpm: number | null; origin: number | null }[];
  /** Tracks listed in the library panel, to load onto pads. */
  library: BrowseEntry[];
  quantize: boolean;
  setQuantize: (on: boolean) => void;
  report: (message: string) => void;
  /** Changes on every reading so pad lights follow playback. */
  version: number;
}) {
  const [, setChanged] = useState(0);
  const [captureFrom, setCaptureFrom] = useState<DeckId | "">("");
  const [captureBeats, setCaptureBeats] = useState<number>(4);
  const [libraryPick, setLibraryPick] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  void version;
  const player = engine();
  const slots = player.sampler.slots;
  const bump = () => setChanged((n) => n + 1);
  const fx = player.masterFx.state;
  const source = decks.find((deck) => deck.id === captureFrom && deck.loaded) ?? decks.find((deck) => deck.loaded);

  async function loadFile(slot: number, file: Blob, name: string) {
    setBusy(slot);
    try {
      const buffer = await player.context.decodeAudioData(await file.arrayBuffer());
      if (buffer.duration > 120) throw new Error("Pads hold samples up to two minutes long.");
      player.sampler.load(slot, buffer, name.replace(/\.[^.]+$/, ""));
      bump();
    } catch (error) {
      report(`Pad ${slot + 1} could not load ${name}. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  }

  async function loadLibrary(slot: number) {
    const entry = library.find((item) => item.path === libraryPick);
    if (!entry) return;
    setBusy(slot);
    try {
      const response = await fetch(await mediaStreamUrl(entry.path), { credentials: "include" });
      if (!response.ok) throw new Error("Library returned HTTP " + response.status + ".");
      await loadFile(slot, await response.blob(), entry.name);
    } catch (error) {
      report(`Pad ${slot + 1} could not load ${entry.name}. ${error instanceof Error ? error.message : String(error)}`);
      setBusy(null);
    }
  }

  function capture(slot: number) {
    if (!source?.bpm) {
      report("Capture needs a loaded deck with a tempo.");
      return;
    }
    const length = captureBeats * 60 / source.bpm;
    const beat = 60 / source.bpm;
    // Capture the bars that just played, ending on the last beat line.
    const end = source.origin !== null ? source.origin + Math.floor((source.position - source.origin) / beat) * beat : source.position;
    const buffer = player.decks[source.id]?.slice(Math.max(0, end - length), end);
    if (!buffer) {
      report("Play the deck a little further before capturing.");
      return;
    }
    player.sampler.load(slot, buffer, `Deck ${source.id} ${captureBeats} beats`);
    player.sampler.setMode(slot, "loop");
    bump();
  }

  return (
    <details className="dj-tool dj-sampler">
      <summary>
        {t("Sampler and beat FX")}
        <span className="dj-device-summary">{slots.filter((slot) => slot.buffer).length} of {SAMPLER_SLOTS}{" "}{t("pads loaded")}{fx.on ? t(" · master FX on") : ""}</span>
      </summary>
      <div className="dj-tool-body">
        <fieldset className="dj-monitor">
          <legend>{t("Master beat FX")}</legend>
          <p className="dj-muted">{t("Timed from the leading deck's tempo. Each deck has its own unit under its")}{" "}<b>{t("Beat FX")}</b> pads.</p>
          <DjFxUnit label={t("Master beat FX")} state={fx} set={(patch) => { void dispatch({ type: "master-fx", ...patch }); bump(); }} />
        </fieldset>
        <div className="dj-tool-row">
          <label className="dj-field dj-check" title={t("Start pads on the next beat of the leading deck")}>
            <input type="checkbox" checked={quantize} onChange={(event) => setQuantize(event.target.checked)} />
            <span>{t("Start on the beat")}</span>
          </label>
          <label className="dj-field">
            <span>{t("Sampler level")}</span>
            <input type="range" min={0} max={1.5} step={0.01} value={volume} aria-label={t("Sampler level")}
              onChange={(event) => { setVolume(event.currentTarget.valueAsNumber); void dispatch({ type: "sampler-level", value: event.currentTarget.valueAsNumber }); }} />
          </label>
          <label className="dj-field">
            <span>{t("Library track for pads")}</span>
            <select aria-label={t("Library track for pads")} value={libraryPick} onChange={(event) => setLibraryPick(event.target.value)}>
              <option value="">{library.length ? t("Choose a listed track") : t("List tracks in the library first")}</option>
              {library.map((entry) => <option key={entry.path} value={entry.path}>{entry.name}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Capture from")}</span>
            <select aria-label={t("Capture from deck")} value={captureFrom} onChange={(event) => setCaptureFrom(event.target.value as DeckId | "")}>
              <option value="">{t("First loaded deck")}</option>
              {decks.map((deck) => <option key={deck.id} value={deck.id} disabled={!deck.loaded}>{t("Deck")}{" "}{deck.id}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Capture length")}</span>
            <select aria-label={t("Capture length")} value={captureBeats} onChange={(event) => setCaptureBeats(Number(event.target.value))}>
              {CAPTURE_BEATS.map((beats) => <option key={beats} value={beats}>{beats} beats</option>)}
            </select>
          </label>
        </div>
        <div className="dj-sampler-pads">
          {slots.map((slot, index) => {
            const live = player.sampler.isPlaying(index);
            return (
              <div key={index} className="dj-sampler-pad" data-loaded={!!slot.buffer || undefined} data-live={live || undefined}>
                <button type="button" className="dj-sampler-hit" disabled={!slot.buffer}
                  aria-label={`Play pad ${index + 1}${slot.buffer ? `, ${slot.name}` : ""}`} aria-pressed={slot.mode === "loop" ? live : undefined}
                  onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); void dispatch({ type: "sampler", slot: index, active: true }); }}
                  onPointerUp={() => void dispatch({ type: "sampler", slot: index, active: false })}
                  onPointerCancel={() => void dispatch({ type: "sampler", slot: index, active: false })}
                  onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !event.repeat) { event.preventDefault(); void dispatch({ type: "sampler", slot: index, active: true }); } }}
                  onKeyUp={(event) => { if (event.key === "Enter" || event.key === " ") void dispatch({ type: "sampler", slot: index, active: false }); }}>
                  <b>{index + 1}</b>
                  <small>{busy === index ? t("Loading…") : slot.buffer ? slot.name : t("Empty")}</small>
                </button>
                <select aria-label={`Pad ${index + 1} mode`} value={slot.mode} onChange={(event) => { void dispatch({ type: "sampler-mode", slot: index, mode: event.target.value as SamplerMode }); bump(); }}>
                  {MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
                </select>
                <div className="dj-sampler-load">
                  <label className="dj-btn dj-btn-small">
                    {t("File")}
                    <input type="file" accept="audio/*,.aiff,.aif,.flac,.opus,.m4a" className="dj-visually-hidden" aria-label={`Load a file onto pad ${index + 1}`}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = "";
                        if (file) void loadFile(index, file, file.name);
                      }} />
                  </label>
                  <button type="button" className="dj-btn dj-btn-small" disabled={!libraryPick} aria-label={`Load the chosen library track onto pad ${index + 1}`} onClick={() => void loadLibrary(index)}>{t("Library")}</button>
                  <button type="button" className="dj-btn dj-btn-small" disabled={!source} aria-label={`Capture from a deck onto pad ${index + 1}`} onClick={() => capture(index)}>{t("Capture")}</button>
                  <button type="button" className="dj-btn dj-btn-small" disabled={!slot.buffer} aria-label={`Clear pad ${index + 1}`} onClick={() => { player.sampler.clear(index); bump(); }}>×</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}
