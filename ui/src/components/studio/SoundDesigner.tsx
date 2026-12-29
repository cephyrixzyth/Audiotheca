/**
 * Sound designer: pick a recipe, shape it with a few controls, audition it
 * and drop it into the session. Generated clips remember their recipe, so
 * selecting one brings its settings back to tweak and render again.
 */
import { useEffect, useMemo, useState } from "react";
import { SFX_KINDS, SFX_PARAMS, SFX_RECIPES, clampSfx, defaultSfx, renderSfx, vary } from "../../studio/sfx";
import type { SfxRecipe, SfxSpec } from "../../studio/sfx";
import { Button } from "../../ui";
import { formatParam, fromSlider, toSlider } from "./Mixer";

import { t } from "../../i18n";
export type SoundDesignerApi = {
  /** The sound-designer spec of the selected clip, when it was made here. */
  selected: SfxSpec | null;
  busy: boolean;
  rate: number;
  /** Adds rendered sounds at the playhead (side by side when several), or replaces the selected clip's sound. */
  place: (sounds: { spec: SfxSpec; channels: Float32Array[] }[], replace: boolean) => void;
  audition: (channels: Float32Array[] | null, rate: number) => void;
};

const GROUPS = [...new Set(SFX_KINDS.map((k) => SFX_RECIPES[k].group))];
const seedOf = () => Math.floor(Math.random() * 1_000_000) + 1;
/** Rendering waits one frame so the "working" state shows first. */
const later = <T,>(fn: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => {
  try {
    resolve(fn());
  } catch (e) {
    reject(e);
  }
}, 16));

export function SoundDesigner({ api }: { api: SoundDesignerApi }) {
  const [spec, setSpec] = useState<SfxSpec>(() => defaultSfx("whoosh", seedOf()));
  const [amount, setAmount] = useState(0.3);
  const [count, setCount] = useState(4);
  const [working, setWorking] = useState("");
  const selectedKey = api.selected ? JSON.stringify(api.selected) : "";
  // Selecting a generated clip loads its settings.
  useEffect(() => {
    if (selectedKey) setSpec(clampSfx(JSON.parse(selectedKey) as SfxSpec));
  }, [selectedKey]);
  const recipe = SFX_RECIPES[spec.recipe];
  const byGroup = useMemo(() => GROUPS.map((g) => ({ g, kinds: SFX_KINDS.filter((k) => SFX_RECIPES[k].group === g) })), []);

  const pick = (kind: SfxRecipe) => setSpec((s) => ({ ...defaultSfx(kind, s.seed), params: { ...s.params, length: SFX_RECIPES[kind].length } }));
  const render = (s: SfxSpec) => renderSfx(s, api.rate);

  async function run(label: string, fn: () => void) {
    setWorking(label);
    try {
      await later(fn);
    } finally {
      setWorking("");
    }
  }
  const disabled = !!working || api.busy;

  return (
    <section className="daw-sfx" aria-label={t("Sound designer")}>
      <div className="daw-sfx-recipes" role="radiogroup" aria-label={t("Sound")}>
        {byGroup.map(({ g, kinds }) => (
          <fieldset key={g}>
            <legend>{g}</legend>
            {kinds.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={spec.recipe === k} className={"daw-chip" + (spec.recipe === k ? " is-on" : "")} title={SFX_RECIPES[k].about} onClick={() => pick(k)}>
                {SFX_RECIPES[k].label}
              </button>
            ))}
          </fieldset>
        ))}
      </div>
      <p className="daw-hint">
        <strong>{recipe.label}:</strong> {recipe.about}
      </p>
      <div className="daw-fx-params">
        {SFX_PARAMS.map((p) => {
          const value = spec.params[p.key] ?? p.value;
          const log = p.key === "length" ? { ...p, log: true } : p;
          return (
            <label key={p.key} className="daw-param">
              <span>{p.label}</span>
              <input type="range" aria-label={"Sound " + p.label} min={log.log ? 0 : p.min} max={log.log ? 1 : p.max} step={log.log ? 0.001 : p.step}
                value={toSlider(log, value)}
                onChange={(e) => setSpec((s) => clampSfx({ ...s, params: { ...s.params, [p.key]: fromSlider(log, e.currentTarget.valueAsNumber) } }))} />
              <output>{p.key === "pitch" ? (value > 0 ? "+" : "") + value.toFixed(1) + " st" : formatParam(p, value)}</output>
            </label>
          );
        })}
      </div>
      <div className="daw-restore-actions">
        <Button size="sm" disabled={disabled} onClick={() => void run("Rendering…", () => api.audition(render(spec), api.rate))}>{t("Preview")}</Button>
        <Button size="sm" variant="ghost" onClick={() => api.audition(null, api.rate)}>{t("Stop")}</Button>
        <Button size="sm" variant="ghost" disabled={disabled} title={t("Same settings, a new random take")} onClick={() => {
          const next = { ...spec, seed: seedOf() };
          setSpec(next);
          void run("Rendering…", () => api.audition(render(next), api.rate));
        }}>{t("New take")}</Button>
        <Button size="sm" variant="ghost" disabled={disabled} title={t("Nudge every control a little and hear it")} onClick={() => {
          const next = vary(spec, amount, seedOf());
          setSpec(next);
          void run("Rendering…", () => api.audition(render(next), api.rate));
        }}>{t("Vary")}</Button>
        <small>{t("Take")}{" "}{spec.seed}</small>
      </div>
      <div className="daw-restore-actions">
        <Button size="sm" variant="primary" disabled={disabled} onClick={() => void run("Adding…", () => api.place([{ spec, channels: render(spec) }], false))}>{t("Add at playhead")}</Button>
        <Button size="sm" disabled={disabled || !api.selected} title={api.selected ? t("Render the selected clip again with these settings") : t("Select a clip made in the sound designer")}
          onClick={() => void run("Updating…", () => api.place([{ spec, channels: render(spec) }], true))}>{t("Update selected clip")}</Button>
        <label className="daw-param daw-sfx-variations">
          <span>{t("Variations")}</span>
          <input type="number" aria-label={t("How many variations")} min={2} max={12} value={count} onChange={(e) => setCount(Math.max(2, Math.min(12, Math.round(e.currentTarget.valueAsNumber) || 2)))} />
        </label>
        <label className="daw-param">
          <span>{t("Spread")}</span>
          <input type="range" aria-label={t("How different variations are")} min={0} max={1} step={0.01} value={amount} onChange={(e) => setAmount(e.currentTarget.valueAsNumber)} />
          <output>{Math.round(amount * 100)}%</output>
        </label>
        <Button size="sm" disabled={disabled} title={t("Add several takes side by side on a new track, for footsteps, impacts or UI sets")}
          onClick={() => void run("Rendering variations…", () => {
            const specs = Array.from({ length: count }, (_, i) => (i === 0 ? spec : vary(spec, amount, spec.seed + i * 7919)));
            api.place(specs.map((s) => ({ spec: s, channels: render(s) })), false);
          })}>{t("Add variations")}</Button>
        {working && <small role="status">{working}</small>}
      </div>
    </section>
  );
}
