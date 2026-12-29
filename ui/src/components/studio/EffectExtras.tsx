/**
 * The parts of an insert's settings beyond its sliders: the sidechain key,
 * the impulse response, the timeline regions it runs in, A/B compare, preset
 * stepping and search, and a live spectrum for the EQs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { IR_TYPES, PRESETS, SIDECHAIN_TYPES, clampParam } from "../../studio/effects";
import type { Effect } from "../../studio/effects";
import { MASTER } from "../../studio/model";
import { ampModelWeight, ampModelWeights, createNamRunner } from "../../studio/nam";
import type { AmpModel } from "../../studio/nam";

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
import type { Session } from "../../studio/model";
import { reaches } from "../../studio/engine";
import type { StudioTapSource } from "../../studio/engine";

import { t } from "../../i18n";
export type ExtrasApi = {
  session: Session;
  cursor: number;
  /** Feeds an analyser from a point in the mix; returns a function that removes it. */
  tap?: (source: StudioTapSource, target: AudioNode) => () => void;
  audioContext?: BaseAudioContext;
  /** Decodes a file as an impulse response and sets it on the insert. */
  loadIr?: (stripId: string, effectId: string, file: File) => void;
  /** Reads a .nam file into the session and sets it on the insert. */
  loadAmpModel?: (stripId: string, effectId: string, file: File) => void;
};

type Props = {
  api: ExtrasApi;
  stripId: string;
  effect: Effect;
  update: (patch: Partial<Effect>, label: string) => void;
  userPresets: { name: string; params: Record<string, number> }[];
};

const SPECTRUM_TYPES = new Set(["eq", "dyneq", "multiband", "filter", "deesser"]);

export function EffectExtras({ api, stripId, effect, update, userPresets }: Props) {
  const s = api.session;
  const keys = useMemo(
    () => s.tracks.filter((t) => t.id !== stripId && (stripId === MASTER || !reaches(s, stripId, t.id))),
    [s, stripId],
  );
  return (
    <div className="daw-fx-extras">
      {SIDECHAIN_TYPES.has(effect.type) && (
        <label className="daw-param">
          <span>{effect.type === "vocoder" ? t("Carrier track") : t("Sidechain key")}</span>
          <select
            aria-label={t("Sidechain source")}
            value={effect.sidechain ?? ""}
            onChange={(e) => update({ sidechain: e.target.value || undefined }, "Set sidechain")}
          >
            <option value="">{effect.type === "vocoder" ? t("Built-in carrier") : t("This track (no sidechain)")}</option>
            {keys.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {IR_TYPES.has(effect.type) && <IrPicker api={api} stripId={stripId} effect={effect} update={update} />}
      {effect.type === "ampmodel" && <AmpModelPicker api={api} stripId={stripId} effect={effect} update={update} />}
      <Regions api={api} effect={effect} update={update} />
      <Compare effect={effect} update={update} userPresets={userPresets} />
      {SPECTRUM_TYPES.has(effect.type) && api.tap && api.audioContext && (
        <Spectrum tap={api.tap} context={api.audioContext} source={{ track: stripId, point: "fx", fx: effect.id }} label={t("Spectrum after this insert")} />
      )}
    </div>
  );
}

function IrPicker({ api, stripId, effect, update }: Pick<Props, "api" | "stripId" | "effect" | "update">) {
  const file = useRef<HTMLInputElement>(null);
  const sources = api.session.sources.filter((x) => !x.voice && x.duration <= 30);
  return (
    <label className="daw-param">
      <span>{t("Impulse response")}</span>
      <span className="daw-fx-row">
        <select aria-label={t("Impulse response")} value={effect.ir ?? ""} onChange={(e) => update({ ir: e.target.value || undefined }, "Set impulse response")}>
          <option value="">{t("Built-in (")}{effect.type === "cabinet" ? t("speaker model") : "space"})</option>
          {sources.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {api.loadIr && (
          <>
            <button type="button" className="daw-mini" onClick={() => file.current?.click()}>
              {t("Load IR…")}
            </button>
            <input
              ref={file}
              type="file"
              accept="audio/*,.wav,.aif,.aiff,.flac"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) api.loadIr!(stripId, effect.id, f);
              }}
            />
          </>
        )}
      </span>
    </label>
  );
}

const modelCosts = new WeakMap<AmpModel, number | null>();
function modelCost(m: AmpModel) {
  if (!modelCosts.has(m)) {
    try {
      modelCosts.set(m, createNamRunner(m.architecture, m.config, ampModelWeights(m)).cost);
    } catch {
      modelCosts.set(m, null);
    }
  }
  return modelCosts.get(m)!;
}

function AmpModelPicker({ api, stripId, effect, update }: Pick<Props, "api" | "stripId" | "effect" | "update">) {
  const file = useRef<HTMLInputElement>(null);
  const models = api.session.ampModels ?? [];
  const model = models.find((m) => m.id === effect.model);
  const cost = model ? modelCost(model) : null;
  const weight = cost === null ? null : ampModelWeight(cost);
  const rate = api.audioContext?.sampleRate;
  return (
    <div className="daw-param daw-ampmodel">
      <span>{t("Amp model")}</span>
      <span className="daw-fx-row">
        <select aria-label={t("Amp model")} value={effect.model ?? ""} onChange={(e) => update({ model: e.target.value || undefined }, "Set amp model")}>
          <option value="">{t("None (tone controls only)")}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        {api.loadAmpModel && (
          <>
            <button type="button" className="daw-mini" onClick={() => file.current?.click()}>
              {t("Load .nam…")}
            </button>
            <input
              ref={file}
              type="file"
              accept=".nam,application/json"
              hidden
              aria-label={t("Amp model file")}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) api.loadAmpModel!(stripId, effect.id, f);
              }}
            />
          </>
        )}
      </span>
      {model && (
        <small className="daw-ampmodel-info">
          {[model.gear, model.architecture, weight && `${weight} to play live`].filter(Boolean).join(" · ")}
          {weight === "heavy" && t(". If playback crackles, print the track or bake it.")}
          {rate && Math.abs(rate - model.sampleRate) > 1 && ` Trained at ${model.sampleRate / 1000} kHz; Studio runs at ${rate / 1000} kHz, so the tone shifts slightly.`}
        </small>
      )}
    </div>
  );
}

function Regions({ api, effect, update }: Pick<Props, "api" | "effect" | "update">) {
  const regions = effect.regions ?? [];
  const set = (next: { start: number; end: number }[], label: string) =>
    update({ regions: next.length ? [...next].sort((a, b) => a.start - b.start) : undefined }, label);
  const beat = 60 / api.session.tempo;
  return (
    <div className="daw-fx-regions">
      <span>{t("Runs")}{" "}{regions.length ? t("only in these spans") : "everywhere"}</span>
      {regions.map((r, i) => (
        <span key={i} className="daw-fx-row">
          <input type="number" aria-label={`Region ${i + 1} start`} min={0} step={0.01} value={+r.start.toFixed(3)}
            onChange={(e) => set(regions.map((x, j) => (j === i ? { ...x, start: Math.max(0, Math.min(x.end - 0.01, e.target.valueAsNumber || 0)) } : x)), "Move effect region")} />
          –
          <input type="number" aria-label={`Region ${i + 1} end`} min={0} step={0.01} value={+r.end.toFixed(3)}
            onChange={(e) => set(regions.map((x, j) => (j === i ? { ...x, end: Math.max(x.start + 0.01, e.target.valueAsNumber || 0) } : x)), "Move effect region")} />
          <small>{clock(r.start)}–{clock(r.end)}</small>
          <button type="button" className="daw-mini" aria-label={`Remove region ${i + 1}`} onClick={() => set(regions.filter((_, j) => j !== i), "Remove effect region")}>
            ×
          </button>
        </span>
      ))}
      <button type="button" className="daw-mini" onClick={() => set([...regions, { start: api.cursor, end: api.cursor + beat * 4 }], "Add effect region")}>
        {t("Add span at playhead")}
      </button>
    </div>
  );
}

/** Two settings slots to flip between, plus stepping and searching through presets. */
function Compare({ effect, update, userPresets }: Pick<Props, "effect" | "update" | "userPresets">) {
  const [slots, setSlots] = useState<{ active: "A" | "B"; other: Record<string, number> | null }>({ active: "A", other: null });
  const [query, setQuery] = useState("");
  const all = useMemo(() => [...PRESETS[effect.type].map((p) => ({ ...p, mine: false })), ...userPresets.map((p) => ({ ...p, mine: true }))], [effect.type, userPresets]);
  const [index, setIndex] = useState(-1);
  const load = (params: Record<string, number>, label: string) => {
    const next = { ...effect.params };
    for (const [k, v] of Object.entries(params)) next[k] = clampParam(effect.type, k, v);
    update({ params: next }, label);
  };
  const flip = () => {
    const other = slots.other ?? { ...effect.params };
    setSlots({ active: slots.active === "A" ? "B" : "A", other: { ...effect.params } });
    load(other, "Compare " + (slots.active === "A" ? "B" : "A"));
  };
  const step = (by: number) => {
    if (!all.length) return;
    const i = (index + by + all.length) % all.length;
    setIndex(i);
    load(all[i].params, "Load preset");
  };
  const found = query ? all.filter((p) => p.name.toLowerCase().includes(query.toLowerCase())) : [];
  return (
    <div className="daw-fx-compare">
      <span className="daw-fx-row" role="group" aria-label={t("Compare settings")}>
        <button type="button" className={"daw-mini" + (slots.active === "A" ? " is-on" : "")} aria-pressed={slots.active === "A"} onClick={() => slots.active !== "A" && flip()}>
          A
        </button>
        <button type="button" className={"daw-mini" + (slots.active === "B" ? " is-on" : "")} aria-pressed={slots.active === "B"} onClick={() => slots.active !== "B" && flip()}>
          B
        </button>
        <button type="button" className="daw-mini" title={t("Copy these settings to the other slot")} onClick={() => setSlots({ ...slots, other: { ...effect.params } })}>
          {t("Copy to")}{" "}{slots.active === "A" ? "B" : "A"}
        </button>
        <button type="button" className="daw-mini" aria-label={t("Previous preset")} onClick={() => step(-1)}>
          ‹
        </button>
        <small aria-live="polite">{index >= 0 && all[index] ? all[index].name : t("Preset")}</small>
        <button type="button" className="daw-mini" aria-label={t("Next preset")} onClick={() => step(1)}>
          ›
        </button>
        <input type="search" aria-label={t("Search presets")} placeholder={t("Search presets")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </span>
      {found.length > 0 && (
        <ul className="daw-fx-found" aria-label={t("Matching presets")}>
          {found.slice(0, 12).map((p) => (
            <li key={(p.mine ? "u:" : "b:") + p.name}>
              <button type="button" className="daw-mini" onClick={() => {
                setIndex(all.indexOf(p));
                setQuery("");
                load(p.params, "Load preset");
              }}>
                {p.mine ? "★ " : ""}
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A live spectrum from a point in the mix, with peak hold, on a log frequency axis. */
export function Spectrum({ tap, context, source, label, height = 96 }: { tap: NonNullable<ExtrasApi["tap"]>; context: BaseAudioContext; source: StudioTapSource; label: string; height?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(source);
  useEffect(() => {
    const analyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: 0.75 });
    const off = tap(JSON.parse(key) as StudioTapSource, analyser);
    const data = new Float32Array(analyser.frequencyBinCount);
    const peaks = new Float32Array(analyser.frequencyBinCount).fill(-120);
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const c = canvas.current;
      const g = c?.getContext("2d");
      if (!c || !g) return;
      analyser.getFloatFrequencyData(data);
      const w = c.width,
        h = c.height;
      g.clearRect(0, 0, w, h);
      const nyq = context.sampleRate / 2;
      const x = (f: number) => (Math.log10(f / 20) / Math.log10(20000 / 20)) * w;
      const y = (dB: number) => h * (1 - (Math.max(-100, Math.min(0, dB)) + 100) / 100);
      g.strokeStyle = "rgba(128,128,128,0.25)";
      for (const f of [100, 1000, 10000]) {
        g.beginPath();
        g.moveTo(x(f), 0);
        g.lineTo(x(f), h);
        g.stroke();
      }
      const style = getComputedStyle(c);
      g.strokeStyle = style.getPropertyValue("--accent") || "#7aa2ff";
      g.beginPath();
      for (let i = 1; i < data.length; i++) {
        const f = (i / data.length) * nyq;
        if (f < 20) continue;
        peaks[i] = Math.max(data[i], peaks[i] - 0.5);
        g.lineTo(x(f), y(data[i]));
      }
      g.stroke();
      g.strokeStyle = "rgba(255,180,80,0.6)";
      g.beginPath();
      for (let i = 1; i < data.length; i++) {
        const f = (i / data.length) * nyq;
        if (f >= 20) g.lineTo(x(f), y(peaks[i]));
      }
      g.stroke();
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      off();
      analyser.disconnect();
    };
  }, [tap, context, key]);
  return <canvas ref={canvas} className="daw-spectrum" width={480} height={height} role="img" aria-label={label} />;
}
