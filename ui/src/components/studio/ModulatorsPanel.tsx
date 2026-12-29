/** LFOs, random steps, envelope followers and macro knobs, each moving any number of controls. */
import { useState } from "react";
import { automatableParams } from "../../studio/automation";
import { LFO_SHAPES, MAX_MODULATORS, MAX_MOD_TARGETS, MOD_KINDS, MOD_SYNCS, newModulator, shapeAt } from "../../studio/modulators";
import type { LfoShape, Modulator, ModulatorKind } from "../../studio/modulators";
import { MASTER } from "../../studio/model";
import type { Session } from "../../studio/model";

import { t as tl } from "../../i18n";
export type ModulatorsApi = {
  session: Session;
  change: (next: Session, label: string) => void;
  /** Shows a change while a control is held, without an undo step each move. */
  preview?: (next: Session, label: string) => void;
  commit?: () => void;
  newId: () => string;
};

const SYNC_LABELS: Record<number, string> = { 0: "Free (Hz)", 0.25: "1/16", 0.5: "1/8", 1: "1/4", 2: "1/2", 4: "1 bar", 8: "2 bars", 16: "4 bars" };

function Wave({ m }: { m: Modulator }) {
  const pts: string[] = [];
  for (let i = 0; i <= 64; i++) {
    const p = (i / 64) * 2;
    const v = m.kind === "lfo" ? shapeAt(m.shape, p) : m.kind === "macro" ? m.value * 2 - 1 : m.kind === "random" ? Math.sin(Math.floor(p * 4) * 12.9898) : Math.exp(-((p % 1) * 4)) * 2 - 1;
    pts.push(`${(i / 64) * 100},${(15 - v * 13).toFixed(2)}`);
  }
  return (
    <svg className="daw-block-trace" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ModulatorsPanel({ api }: { api: ModulatorsApi }) {
  const s = api.session;
  const mods = s.modulators ?? [];
  const [kind, setKind] = useState<ModulatorKind>("lfo");
  const set = (next: Modulator[], label: string, live = false) => (live && api.preview ? api.preview : api.change)({ ...s, modulators: next }, label);
  const patch = (id: string, p: Partial<Modulator>, label: string, live = false) => set(mods.map((m) => (m.id === id ? { ...m, ...p } : m)), label, live);
  const strips = [{ id: MASTER, name: "Master" }, ...s.tracks.map((t) => ({ id: t.id, name: t.name }))];
  const paramsOf = (id: string) => {
    const strip = id === MASTER ? { ...s.master, sends: [] } : s.tracks.find((t) => t.id === id);
    return strip ? automatableParams(strip, s, id === MASTER).filter((p) => p.param !== "mute") : [];
  };
  return (
    <section className="daw-blocks" aria-label={tl("Modulators")}>
      <header className="daw-fx-row">
        <select aria-label={tl("New modulator type")} value={kind} onChange={(e) => setKind(e.target.value as ModulatorKind)}>
          {Object.entries(MOD_KINDS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <button type="button" className="daw-mini" disabled={mods.length >= MAX_MODULATORS} onClick={() => set([...mods, newModulator(api.newId(), kind, mods.length)], "Add modulator")}>
          {tl("Add modulator")}
        </button>
      </header>
      {!mods.length && <p className="daw-empty">{tl("A modulator moves any control on any track: an LFO or random steps sweep it, an envelope follower tracks another track's level, and a macro knob moves many controls at once.")}</p>}
      <ul className="daw-block-list">
        {mods.map((m) => (
          <li key={m.id} className="daw-block" data-kind="automation">
            <div className="daw-block-head">
              <input type="text" aria-label={tl("Modulator name")} maxLength={100} value={m.name} onChange={(e) => patch(m.id, { name: e.target.value }, "Rename modulator")} />
              <small>{MOD_KINDS[m.kind]} · {m.targets.length} target{m.targets.length === 1 ? "" : "s"}</small>
              <label className="daw-check">
                <input type="checkbox" checked={m.bypass} onChange={(e) => patch(m.id, { bypass: e.target.checked }, "Bypass modulator")} />
                {tl("Off")}
              </label>
              <button type="button" className="daw-mini" aria-label={"Delete " + m.name} onClick={() => set(mods.filter((x) => x.id !== m.id), "Delete modulator")}>
                ×
              </button>
            </div>
            <Wave m={m} />
            <div className="daw-block-body">
              {(m.kind === "lfo" || m.kind === "random") && (
                <span className="daw-fx-row">
                  <select aria-label={tl("Sync")} value={m.sync} onChange={(e) => patch(m.id, { sync: Number(e.target.value) }, "Modulator sync")}>
                    {MOD_SYNCS.map((x) => (
                      <option key={x} value={x}>
                        {SYNC_LABELS[x]}
                      </option>
                    ))}
                  </select>
                  {m.sync === 0 && (
                    <label>
                      {tl("Rate")}{" "}
                      <input type="number" aria-label={tl("Rate in hertz")} min={0.01} max={40} step={0.01} value={m.rate} onChange={(e) => patch(m.id, { rate: Math.min(40, Math.max(0.01, e.target.valueAsNumber || 1)) }, "Modulator rate")} />{" "}{tl("Hz")}
                    </label>
                  )}
                  {m.kind === "lfo" ? (
                    <select aria-label={tl("Shape")} value={m.shape} onChange={(e) => patch(m.id, { shape: e.target.value as LfoShape }, "Modulator shape")}>
                      {Object.entries(LFO_SHAPES).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <label>
                      {tl("Glide")}{" "}<input type="range" aria-label={tl("Glide")} min={0} max={1} step={0.01} value={m.smooth} onChange={(e) => patch(m.id, { smooth: e.target.valueAsNumber }, "Modulator glide", true)} onPointerUp={api.commit} />
                    </label>
                  )}
                </span>
              )}
              {m.kind === "envelope" && (
                <span className="daw-fx-row">
                  <select aria-label={tl("Follow track")} value={m.source ?? ""} onChange={(e) => patch(m.id, { source: e.target.value || undefined }, "Follow track")}>
                    <option value="">{tl("Pick a track to follow…")}</option>
                    {s.tracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <label>
                    {tl("Attack")}{" "}<input type="number" aria-label={tl("Attack")} min={0.001} max={2} step={0.001} value={m.attack} onChange={(e) => patch(m.id, { attack: Math.min(2, Math.max(0.001, e.target.valueAsNumber || 0.01)) }, "Modulator attack")} /> s
                  </label>
                  <label>
                    {tl("Release")}{" "}<input type="number" aria-label={tl("Release")} min={0.005} max={5} step={0.005} value={m.release} onChange={(e) => patch(m.id, { release: Math.min(5, Math.max(0.005, e.target.valueAsNumber || 0.2)) }, "Modulator release")} /> s
                  </label>
                </span>
              )}
              {m.kind === "macro" && (
                <label className="daw-param">
                  <span>{tl("Knob")}</span>
                  <input type="range" aria-label={m.name + " knob"} min={0} max={1} step={0.001} value={m.value}
                    onChange={(e) => patch(m.id, { value: e.target.valueAsNumber }, "Turn macro", true)} onPointerUp={api.commit} onKeyUp={api.commit} />
                  <output>{Math.round(m.value * 100)}%</output>
                </label>
              )}
              <fieldset className="daw-mod-targets">
                <legend>{tl("Targets")}</legend>
                {m.targets.map((t, i) => {
                  const params = paramsOf(t.strip);
                  return (
                    <span key={i} className="daw-fx-row">
                      <select aria-label={`Target ${i + 1} track`} value={t.strip} onChange={(e) => {
                        const first = paramsOf(e.target.value)[0];
                        patch(m.id, { targets: m.targets.map((x, j) => (j === i ? { ...x, strip: e.target.value, param: first?.param ?? "volume" } : x)) }, "Modulator target");
                      }}>
                        {strips.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                      <select aria-label={`Target ${i + 1} control`} value={t.param} onChange={(e) => patch(m.id, { targets: m.targets.map((x, j) => (j === i ? { ...x, param: e.target.value } : x)) }, "Modulator target")}>
                        {!params.some((p) => p.param === t.param) && <option value={t.param}>{tl("(missing)")}</option>}
                        {params.map((p) => (
                          <option key={p.param} value={p.param}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      <input type="range" aria-label={`Target ${i + 1} depth`} min={-1} max={1} step={0.01} value={t.depth}
                        onChange={(e) => patch(m.id, { targets: m.targets.map((x, j) => (j === i ? { ...x, depth: e.target.valueAsNumber } : x)) }, "Modulation depth", true)} onPointerUp={api.commit} onKeyUp={api.commit} />
                      <output>{Math.round(t.depth * 100)}%</output>
                      <button type="button" className="daw-mini" aria-label={`Remove target ${i + 1}`} onClick={() => patch(m.id, { targets: m.targets.filter((_, j) => j !== i) }, "Remove modulator target")}>
                        ×
                      </button>
                    </span>
                  );
                })}
                <button type="button" className="daw-mini" disabled={m.targets.length >= MAX_MOD_TARGETS || !s.tracks.length} onClick={() => {
                  const strip = s.tracks[0]?.id ?? MASTER;
                  patch(m.id, { targets: [...m.targets, { strip, param: paramsOf(strip)[0]?.param ?? "volume", depth: 0.5 }] }, "Add modulator target");
                }}>
                  {tl("Add target")}
                </button>
              </fieldset>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
