/**
 * The effect builder's editor: parallel lanes of built-in effects, LFOs on
 * their controls and four macros that move several controls at once. The
 * whole thing plays live as one insert and can be saved as a preset or rack.
 */
import { useState } from "react";
import { EFFECTS, EFFECT_TYPES, clampParam, defaultEffect, graphEffectId } from "../../studio/effects";
import type { Effect, EffectType } from "../../studio/effects";
import {
  GRAPH_MACROS,
  MAX_GRAPH_LANES,
  MAX_GRAPH_MODS,
  MAX_LANE_EFFECTS,
  MAX_MACRO_TARGETS,
  MOD_SHAPES,
  cleanGraph,
  defaultGraph,
  emptyLane,
  graphPresets,
  macroable,
  modulatable,
  pruneGraph,
  removeFromLane,
  removeLane,
  targetEffect,
} from "../../studio/effectGraph";
import type { EffectGraph, GraphTarget } from "../../studio/effectGraph";
import { formatParam, fromSlider, toSlider } from "./Mixer";

import { t as tl } from "../../i18n";
const encode = (t: GraphTarget) => `${t.lane}:${t.slot}:${t.param}`;
const decode = (v: string): GraphTarget | null => {
  const [lane, slot, param] = v.split(":");
  return param ? { lane: Number(lane), slot: Number(slot), param } : null;
};

/** Every control an LFO (or a macro) can reach, as select options. */
function targetOptions(g: EffectGraph, which: "mod" | "macro") {
  const out: { value: string; label: string }[] = [];
  g.lanes.forEach((lane, l) =>
    lane.effects.forEach((e, slot) => {
      for (const spec of which === "mod" ? modulatable(e) : macroable(e))
        out.push({ value: encode({ lane: l, slot, param: spec.key }), label: `Lane ${l + 1} · ${EFFECTS[e.type].label} · ${spec.label}` });
    }),
  );
  return out;
}

export function EffectBuilder({ effect, update }: { effect: Effect; update: (patch: Partial<Effect>, label: string) => void }) {
  const graph = effect.graph ?? defaultGraph();
  const [open, setOpen] = useState("");
  const set = (next: EffectGraph, label: string) => update({ graph: pruneGraph(next) }, label);
  const setLane = (i: number, patch: Partial<EffectGraph["lanes"][number]>, label: string) =>
    set({ ...graph, lanes: graph.lanes.map((l, j) => (j === i ? { ...l, ...patch } : l)) }, label);
  const setInner = (lane: number, slot: number, patch: Partial<Effect>, label: string) =>
    setLane(lane, { effects: graph.lanes[lane].effects.map((e, j) => (j === slot ? { ...e, ...patch } : e)) }, label);
  const modTargets = targetOptions(graph, "mod");
  const macroTargets = targetOptions(graph, "macro");

  return (
    <div className="daw-builder" role="group" aria-label={tl("Effect builder")}>
      <div className="daw-builder-row">
        <select aria-label={tl("Start the builder from")} value=""
          onChange={(e) => {
            const preset = graphPresets()[Number(e.target.value)];
            if (preset) set(cleanGraph(structuredClone(preset.graph), graphEffectId), "Load builder preset");
          }}>
          <option value="">{tl("Start from…")}</option>
          {graphPresets().map((p, i) => (
            <option key={p.name} value={i} title={p.about}>{p.name}</option>
          ))}
        </select>
        <small className="daw-hint">{tl("Lanes run side by side and are mixed together. An empty lane passes the dry sound.")}</small>
      </div>

      <div className="daw-builder-lanes">
        {graph.lanes.map((lane, l) => (
          <section key={l} className={"daw-builder-lane" + (lane.mute ? " is-off" : "")} aria-label={`Lane ${l + 1}`}>
            <header>
              <strong>{tl("Lane")}{" "}{l + 1}</strong>
              <label className="daw-check">
                <input type="checkbox" checked={lane.mute} onChange={(e) => setLane(l, { mute: e.target.checked }, "Mute lane")} />
                {tl("Mute")}
              </label>
              <button type="button" className="daw-mini" aria-label={`Remove lane ${l + 1}`} disabled={graph.lanes.length < 2} onClick={() => set(removeLane(graph, l), "Remove lane")}>×</button>
            </header>
            <label className="daw-param">
              <span>{tl("Level")}</span>
              <input type="range" aria-label={`Lane ${l + 1} level`} min={-60} max={12} step={0.5} value={lane.level} onChange={(e) => setLane(l, { level: e.currentTarget.valueAsNumber }, "Lane level")} />
              <output>{lane.level <= -60 ? "-∞" : lane.level.toFixed(1)}{" "}{tl("dB")}</output>
            </label>
            <label className="daw-param">
              <span>{tl("Pan")}</span>
              <input type="range" aria-label={`Lane ${l + 1} pan`} min={-1} max={1} step={0.01} value={lane.pan} onChange={(e) => setLane(l, { pan: e.currentTarget.valueAsNumber }, "Lane pan")} />
              <output>{lane.pan === 0 ? "C" : (lane.pan < 0 ? "L" : "R") + Math.round(Math.abs(lane.pan) * 100)}</output>
            </label>
            <ol className="daw-builder-chain">
              {lane.effects.map((e, slot) => {
                const id = `${l}:${slot}`;
                return (
                  <li key={e.id} className={e.bypass ? "is-off" : ""}>
                    <div className="daw-builder-fx">
                      <button type="button" className="daw-chip" aria-expanded={open === id} onClick={() => setOpen(open === id ? "" : id)}>{EFFECTS[e.type].label}</button>
                      <button type="button" className="daw-mini" aria-label={`Move ${EFFECTS[e.type].label} earlier`} disabled={slot === 0}
                        onClick={() => {
                          // Moving swaps two slots; links follow by dropping and re-adding would lose them, so swap targets too.
                          const swap = <T extends GraphTarget>(t: T): T => (t.lane !== l ? t : t.slot === slot ? { ...t, slot: slot - 1 } : t.slot === slot - 1 ? { ...t, slot } : t);
                          const effects = [...lane.effects];
                          [effects[slot - 1], effects[slot]] = [effects[slot], effects[slot - 1]];
                          set({ lanes: graph.lanes.map((x, j) => (j === l ? { ...x, effects } : x)), mods: graph.mods.map(swap), macros: graph.macros.map((m) => ({ ...m, targets: m.targets.map(swap) })) }, "Move effect");
                        }}>←</button>
                      <button type="button" className="daw-mini" aria-label={`Remove ${EFFECTS[e.type].label} from lane ${l + 1}`} onClick={() => set(removeFromLane(graph, l, slot), "Remove effect")}>×</button>
                    </div>
                    {open === id && (
                      <div className="daw-builder-params">
                        <label className="daw-check">
                          <input type="checkbox" checked={e.bypass} onChange={(ev) => setInner(l, slot, { bypass: ev.target.checked }, "Bypass effect")} />
                          {tl("Bypass")}
                        </label>
                        {EFFECTS[e.type].params.map((spec) => {
                          const value = e.params[spec.key] ?? spec.value;
                          const label = `${EFFECTS[e.type].label} ${spec.label} in lane ${l + 1}`;
                          const put = (v: number) => setInner(l, slot, { params: { ...e.params, [spec.key]: clampParam(e.type, spec.key, v) } }, "Change " + spec.label);
                          return spec.choices ? (
                            <label key={spec.key} className="daw-param">
                              <span>{spec.label}</span>
                              <select aria-label={label} value={Math.round(value)} onChange={(ev) => put(Number(ev.target.value))}>
                                {spec.choices.map((c, j) => <option key={c} value={j}>{c}</option>)}
                              </select>
                            </label>
                          ) : (
                            <label key={spec.key} className="daw-param">
                              <span>{spec.label}</span>
                              <input type="range" aria-label={label} min={spec.log ? 0 : spec.min} max={spec.log ? 1 : spec.max} step={spec.log ? 0.001 : spec.step}
                                value={toSlider(spec, value)} onChange={(ev) => put(fromSlider(spec, ev.currentTarget.valueAsNumber))} />
                              <output>{formatParam(spec, value)}</output>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {lane.effects.length < MAX_LANE_EFFECTS && (
              <select aria-label={`Add effect to lane ${l + 1}`} value=""
                onChange={(e) => {
                  const type = e.target.value as EffectType;
                  if (!type) return;
                  setLane(l, { effects: [...lane.effects, defaultEffect(type, graphEffectId())] }, "Add effect to lane");
                  setOpen(`${l}:${lane.effects.length}`);
                }}>
                <option value="">{tl("+ Effect…")}</option>
                {EFFECT_TYPES.filter((t) => t !== "graph").map((t) => <option key={t} value={t}>{EFFECTS[t].label}</option>)}
              </select>
            )}
          </section>
        ))}
        {graph.lanes.length < MAX_GRAPH_LANES && (
          <button type="button" className="daw-mini daw-builder-add" onClick={() => set({ ...graph, lanes: [...graph.lanes, emptyLane()] }, "Add lane")}>{tl("+ Lane")}</button>
        )}
      </div>

      <fieldset className="daw-builder-mods">
        <legend>{tl("LFOs")}</legend>
        {graph.mods.map((m, i) => (
          <div key={i} className="daw-builder-row">
            <select aria-label={`LFO ${i + 1} target`} value={encode(m)}
              onChange={(e) => {
                const t = decode(e.target.value);
                if (t) set({ ...graph, mods: graph.mods.map((x, j) => (j === i ? { ...x, ...t } : x)) }, "LFO target");
              }}>
              {modTargets.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select aria-label={`LFO ${i + 1} shape`} value={m.shape} onChange={(e) => set({ ...graph, mods: graph.mods.map((x, j) => (j === i ? { ...x, shape: Number(e.target.value) } : x)) }, "LFO shape")}>
              {MOD_SHAPES.map((s, k) => <option key={s} value={k}>{s}</option>)}
            </select>
            <label className="daw-param">
              <span>{tl("Rate")}</span>
              <input type="range" aria-label={`LFO ${i + 1} rate`} min={0} max={1} step={0.001} value={Math.log(m.rate / 0.01) / Math.log(4000)}
                onChange={(e) => set({ ...graph, mods: graph.mods.map((x, j) => (j === i ? { ...x, rate: Math.round(0.01 * 4000 ** e.currentTarget.valueAsNumber * 1000) / 1000 } : x)) }, "LFO rate")} />
              <output>{m.rate < 1 ? m.rate.toFixed(2) : m.rate.toFixed(1)}{" "}{tl("Hz")}</output>
            </label>
            <label className="daw-param">
              <span>{tl("Depth")}</span>
              <input type="range" aria-label={`LFO ${i + 1} depth`} min={0} max={1} step={0.01} value={m.depth}
                onChange={(e) => set({ ...graph, mods: graph.mods.map((x, j) => (j === i ? { ...x, depth: e.currentTarget.valueAsNumber } : x)) }, "LFO depth")} />
              <output>{Math.round(m.depth * 100)}%</output>
            </label>
            <button type="button" className="daw-mini" aria-label={`Remove LFO ${i + 1}`} onClick={() => set({ ...graph, mods: graph.mods.filter((_, j) => j !== i) }, "Remove LFO")}>×</button>
          </div>
        ))}
        {modTargets.length ? (
          graph.mods.length < MAX_GRAPH_MODS && (
            <button type="button" className="daw-mini" onClick={() => set({ ...graph, mods: [...graph.mods, { ...decode(modTargets[0].value)!, shape: 0, rate: 1, depth: 0.3 }] }, "Add LFO")}>{tl("+ LFO")}</button>
          )
        ) : (
          <small className="daw-hint">{tl("Add an effect to a lane to give an LFO something to move.")}</small>
        )}
      </fieldset>

      <fieldset className="daw-builder-macros">
        <legend>{tl("Macros")}</legend>
        {graph.macros.slice(0, GRAPH_MACROS).map((m, i) => (
          <div key={i} className="daw-builder-macro">
            <input type="text" aria-label={`Macro ${i + 1} name`} value={m.name} maxLength={24}
              onChange={(e) => set({ ...graph, macros: graph.macros.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) }, "Rename macro")} />
            {m.targets.map((t, k) => {
              const spec = macroable(targetEffect(graph, t)).find((p) => p.key === t.param);
              if (!spec) return null;
              const put = (patch: Partial<typeof t>) => set({ ...graph, macros: graph.macros.map((x, j) => (j === i ? { ...x, targets: x.targets.map((y, n) => (n === k ? { ...y, ...patch } : y)) } : x)) }, "Macro link");
              return (
                <div key={k} className="daw-builder-row">
                  <select aria-label={`Macro ${i + 1} link ${k + 1}`} value={encode(t)}
                    onChange={(e) => {
                      const next = decode(e.target.value);
                      const s2 = next && macroable(targetEffect(graph, next)).find((p) => p.key === next.param);
                      if (next && s2) put({ ...next, min: s2.min, max: s2.max });
                    }}>
                    {macroTargets.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <label className="daw-param">
                    <span>{tl("From")}</span>
                    <input type="range" aria-label={`Macro ${i + 1} link ${k + 1} from`} min={spec.log ? 0 : spec.min} max={spec.log ? 1 : spec.max} step={spec.log ? 0.001 : spec.step}
                      value={toSlider(spec, t.min)} onChange={(e) => put({ min: fromSlider(spec, e.currentTarget.valueAsNumber) })} />
                    <output>{formatParam(spec, t.min)}</output>
                  </label>
                  <label className="daw-param">
                    <span>{tl("To")}</span>
                    <input type="range" aria-label={`Macro ${i + 1} link ${k + 1} to`} min={spec.log ? 0 : spec.min} max={spec.log ? 1 : spec.max} step={spec.log ? 0.001 : spec.step}
                      value={toSlider(spec, t.max)} onChange={(e) => put({ max: fromSlider(spec, e.currentTarget.valueAsNumber) })} />
                    <output>{formatParam(spec, t.max)}</output>
                  </label>
                  <button type="button" className="daw-mini" aria-label={`Unlink macro ${i + 1} link ${k + 1}`}
                    onClick={() => set({ ...graph, macros: graph.macros.map((x, j) => (j === i ? { ...x, targets: x.targets.filter((_, n) => n !== k) } : x)) }, "Unlink macro")}>×</button>
                </div>
              );
            })}
            {macroTargets.length > 0 && m.targets.length < MAX_MACRO_TARGETS && (
              <button type="button" className="daw-mini"
                onClick={() => {
                  const t = decode(macroTargets[0].value)!;
                  const spec = macroable(targetEffect(graph, t)).find((p) => p.key === t.param)!;
                  set({ ...graph, macros: graph.macros.map((x, j) => (j === i ? { ...x, targets: [...x.targets, { ...t, min: spec.min, max: spec.max }] } : x)) }, "Link macro");
                }}>{tl("+ Link a control")}</button>
            )}
          </div>
        ))}
        <small className="daw-hint">{tl("Turn the macros with the Macro knobs above; they can be automated like any control.")}</small>
      </fieldset>
    </div>
  );
}
