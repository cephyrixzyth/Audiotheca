import { useState } from "react";
import "./sequencing.css";
import { barAt, barTime, editClip, isMidi, mapTrack } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { newMidiClip, sortNotes } from "../../studio/midi";
import {
  CONDITIONS, DIVISIONS, MAX_ROWS, MAX_STEPS, PATTERN_PRESETS, applyPreset, emptyStep, fillEuclid, newPattern, patternFromNotes, patternLength, patternNotes, randomRow, resizePattern, shiftRow,
} from "../../studio/sequencer";
import type { Step, StepPattern, TrigCondition } from "../../studio/sequencer";
import { DRUM_NAMES, noteName } from "../../studio/instrument";
import { freshSeed } from "../../studio/mutate";
import { randomId } from "../../utils/randomId";
import { Button } from "../../ui";

import { t as tl } from "../../i18n";
export type StepSequencerApi = {
  session: Session;
  track?: Track;
  clip?: Clip;
  cursor: number;
  change: (next: Session, label: string) => void;
  select: (trackId: string, clips: string[]) => void;
  audition: (pitch: number, velocity: number, on: boolean) => void;
};

type Lane = "v" | "p" | "r" | "n" | "g" | "t";
const LANES: { id: Lane; label: string; min: number; max: number; step: number }[] = [
  { id: "v", label: "Velocity", min: 0.05, max: 1, step: 0.01 },
  { id: "p", label: "Probability", min: 0, max: 1, step: 0.01 },
  { id: "r", label: "Ratchets", min: 1, max: 8, step: 1 },
  { id: "n", label: "Nudge", min: -0.5, max: 0.5, step: 0.01 },
  { id: "g", label: "Gate (steps)", min: 0.05, max: 16, step: 0.05 },
  { id: "t", label: "Pitch offset", min: -24, max: 24, step: 1 },
];
const laneDefault: Record<Lane, number> = { v: 0.8, p: 1, r: 1, n: 0, g: 0.5, t: 0 };

/**
 * The step sequencer: a drum grid (or melodic lane) on a MIDI clip. Click a
 * step to switch it on; pick a step to set its probability, condition,
 * ratchets, nudge, gate and pitch, or pick a lane to draw one of those across
 * the row.
 */
export function StepSequencer({ api }: { api: StepSequencerApi }) {
  const { session: s, track: t, clip: c } = api;
  const [picked, setPicked] = useState<{ row: string; step: number } | null>(null);
  const [lane, setLane] = useState<Lane>("v");
  const [hits, setHits] = useState(5);
  if (!t || t.kind !== "midi") return <p className="daw-hint">{tl("Select a MIDI track to sequence it. A new MIDI track starts with a clip ready for a pattern.")}</p>;
  const drums = t.instrument?.type === "drums";
  const pattern = c && isMidi(c) ? c.pattern : undefined;
  const write = (next: StepPattern | undefined, label: string) => {
    if (!c) return;
    api.change(editClip(s, c.id, { pattern: next }), label);
  };
  const newClip = (kind: "drums" | "melodic") => {
    const bar = barAt(s, api.cursor).bar;
    const at = barTime(s, bar);
    const clip = { ...newMidiClip("clip-" + randomId(), at, barTime(s, bar + 1) - at, kind === "drums" ? "Beat" : "Steps"), pattern: newPattern(kind) };
    api.change(mapTrack(s, t.id, (x) => ({ ...x, clips: [...x.clips, clip].sort((a, b) => a.start - b.start) })), "Add pattern clip");
    api.select(t.id, [clip.id]);
  };
  if (!c || !isMidi(c)) {
    return (
      <section className="daw-steps" aria-label={tl("Step sequencer")}>
        <p className="daw-hint">{tl("Select a MIDI clip on")}{" "}{t.name}{tl(", or start a one-bar pattern at the playhead.")}</p>
        <div className="studio-switches">
          <Button size="sm" onClick={() => newClip("drums")}>{tl("New drum pattern")}</Button>
          <Button size="sm" onClick={() => newClip("melodic")}>{tl("New melodic pattern")}</Button>
        </div>
      </section>
    );
  }
  if (!pattern) {
    return (
      <section className="daw-steps" aria-label={tl("Step sequencer")}>
        <p className="daw-hint">“{c.name}{tl("” has no step pattern yet.")}</p>
        <div className="studio-switches">
          <Button size="sm" onClick={() => write(newPattern(drums ? "drums" : "melodic"), "Add step pattern")}>{tl("Add a")}{" "}{drums ? "drum" : "melodic"} pattern</Button>
          <Button size="sm" onClick={() => write(newPattern(drums ? "melodic" : "drums"), "Add step pattern")}>{tl("Add a")}{" "}{drums ? "melodic" : "drum"} pattern</Button>
          {!!c.notes?.length && (
            <Button size="sm" title={tl("Turn the clip's notes into steps (they move to the pattern)")}
              onClick={() => api.change(editClip(s, c.id, { notes: [], pattern: patternFromNotes((c.notes ?? []).filter((n) => n.time >= c.offset).map((n) => ({ ...n, time: n.time - c.offset })), Math.min(c.length, 16), s.tempo) }), "Notes to steps")}>
              {tl("Turn the notes into steps")}
            </Button>
          )}
        </div>
      </section>
    );
  }
  const len = patternLength(pattern);
  const setStep = (rowId: string, i: number, patch: Partial<Step> | null) =>
    write({ ...pattern, rows: pattern.rows.map((r) => (r.id !== rowId ? r : { ...r, steps: r.steps.map((x, k) => (k !== i ? x : patch === null ? emptyStep() : { ...x, ...patch })) })) }, "Edit step");
  const editRow = (rowId: string, patch: Partial<StepPattern["rows"][number]>, label: string) =>
    write({ ...pattern, rows: pattern.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)) }, label);
  const pickedRow = picked && pattern.rows.find((r) => r.id === picked.row);
  const pickedStep = pickedRow?.steps[picked!.step];
  const rowName = (pitch: number, name?: string) => name || (drums ? DRUM_NAMES[pitch] ?? noteName(pitch) : noteName(pitch));
  const laneDef = LANES.find((l) => l.id === lane)!;
  const renderToNotes = () => {
    const played = patternNotes(pattern, c, s);
    api.change(editClip(s, c.id, { pattern: undefined, notes: sortNotes([...(c.notes ?? []), ...played]) }), "Pattern to notes");
  };
  return (
    <section className="daw-steps" aria-label={tl("Step sequencer")}>
      <div className="daw-steps-top">
        <label className="daw-field">
          <span>{tl("Steps are")}</span>
          <select aria-label={tl("Step length")} value={pattern.division} onChange={(e) => write({ ...pattern, division: Number(e.target.value) }, "Step length")}>
            {DIVISIONS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Steps")}</span>
          <input type="number" aria-label={tl("Steps in the pattern")} min={1} max={MAX_STEPS} value={len} onChange={(e) => write(resizePattern(pattern, Number(e.target.value) || 16), "Pattern length")} />
        </label>
        <label className="daw-param">
          <span>{tl("Swing")}</span>
          <input type="range" aria-label={tl("Pattern swing")} min={0} max={0.75} step={0.01} value={pattern.swing} onChange={(e) => write({ ...pattern, swing: e.currentTarget.valueAsNumber }, "Pattern swing")} />
          <output>{Math.round(50 + pattern.swing * 50)}%</output>
        </label>
        <select aria-label={tl("Pattern preset")} value="" onChange={(e) => e.target.value && write(applyPreset(pattern, e.target.value), "Pattern preset")}>
          <option value="">{tl("Starter beats…")}</option>
          {PATTERN_PRESETS.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
        </select>
        <button type="button" className="daw-mini" title={tl("New dice for every probability step")} onClick={() => write({ ...pattern, seed: freshSeed() % 100000 }, "Reroll pattern")}>{tl("Reroll chances")}</button>
        <button type="button" className="daw-mini" onClick={() => write({ ...pattern, rows: pattern.rows.map((r) => ({ ...r, steps: r.steps.map(() => emptyStep()) })) }, "Clear pattern")}>{tl("Clear")}</button>
        <button type="button" className="daw-mini" title={tl("Write the pattern into the clip as ordinary notes for the note editor")} onClick={renderToNotes}>{tl("To notes")}</button>
        <button type="button" className="daw-mini" onClick={() => write(undefined, "Remove pattern")}>{tl("Remove pattern")}</button>
      </div>
      <div className="daw-steps-lanes" role="radiogroup" aria-label={tl("What the bars under the steps show")}>
        {LANES.map((l) => (
          <label key={l.id} className={"daw-chip" + (lane === l.id ? " is-on" : "")}>
            <input type="radio" name="step-lane" checked={lane === l.id} onChange={() => setLane(l.id)} />
            {l.label}
          </label>
        ))}
      </div>
      <div className="daw-steps-grid" style={{ ["--steps" as string]: len }}>
        {pattern.rows.map((row) => (
          <div key={row.id} className={"daw-steps-row" + (row.mute ? " is-muted" : "")}>
            <div className="daw-steps-head">
              <button type="button" className={"daw-steps-name" + (picked?.row === row.id ? " is-picked" : "")} onClick={() => setPicked({ row: row.id, step: picked?.row === row.id ? picked.step : 0 })} onPointerDown={() => api.audition(row.pitch, 0.8, true)} onPointerUp={() => api.audition(row.pitch, 0, false)} onPointerLeave={() => api.audition(row.pitch, 0, false)} title={tl("Play this row's sound")}>
                {rowName(row.pitch, row.name)}
              </button>
              <input type="number" aria-label={`Note of row ${rowName(row.pitch, row.name)}`} min={0} max={127} value={row.pitch} onChange={(e) => editRow(row.id, { pitch: Math.max(0, Math.min(127, Number(e.target.value) || 0)) }, "Row note")} />
              <button type="button" className={"daw-mini" + (row.mute ? " is-on" : "")} aria-pressed={!!row.mute} onClick={() => editRow(row.id, { mute: !row.mute }, "Mute row")} title={tl("Mute row")}>M</button>
              <button type="button" className={"daw-mini" + (row.solo ? " is-on" : "")} aria-pressed={!!row.solo} onClick={() => editRow(row.id, { solo: !row.solo }, "Solo row")} title={tl("Solo row")}>S</button>
            </div>
            <div className="daw-steps-cells">
              {row.steps.map((step, i) => {
                const on = step.v > 0;
                const value = (step[lane] as number | undefined) ?? laneDefault[lane];
                const share = (value - laneDef.min) / (laneDef.max - laneDef.min);
                const isPicked = picked?.row === row.id && picked.step === i;
                return (
                  <button
                    key={i}
                    type="button"
                    className={"daw-step" + (on ? " is-on" : "") + (i % 4 === 0 ? " is-beat" : "") + (isPicked ? " is-picked" : "") + ((step.p ?? 1) < 1 || step.c ? " is-chance" : "") + ((step.r ?? 1) > 1 ? " is-ratchet" : "")}
                    aria-label={`${rowName(row.pitch, row.name)} step ${i + 1}${on ? ", on" : ""}`}
                    aria-pressed={on}
                    onClick={(e) => {
                      if (e.altKey || e.shiftKey) setPicked({ row: row.id, step: i });
                      else {
                        setStep(row.id, i, on ? null : { v: 0.8 });
                        setPicked({ row: row.id, step: i });
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setPicked({ row: row.id, step: i });
                    }}
                    onWheel={(e) => {
                      if (!on) return;
                      const next = Math.max(laneDef.min, Math.min(laneDef.max, value + (e.deltaY < 0 ? laneDef.step : -laneDef.step) * (lane === "v" || lane === "p" ? 5 : 1)));
                      setStep(row.id, i, { [lane]: next });
                    }}
                  >
                    {on && <i style={{ height: Math.round(Math.max(0.08, lane === "n" || lane === "t" ? Math.abs(share - 0.5) * 2 : share) * 100) + "%" }} />}
                    {(step.r ?? 1) > 1 && <small>{step.r}</small>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="studio-switches">
        <button type="button" className="daw-mini" disabled={pattern.rows.length >= MAX_ROWS}
          onClick={() => {
            const last = pattern.rows[pattern.rows.length - 1];
            write({ ...pattern, rows: [...pattern.rows, { id: "row" + randomId(), pitch: Math.min(127, (last?.pitch ?? 47) + 1), steps: Array.from({ length: len }, emptyStep) }] }, "Add row");
          }}>
          {tl("Add row")}
        </button>
        <label className="daw-field">
          <span>{tl("Euclid hits")}</span>
          <input type="number" aria-label={tl("Euclidean hits")} min={0} max={MAX_STEPS} value={hits} onChange={(e) => setHits(Math.max(0, Math.min(MAX_STEPS, Number(e.target.value) || 0)))} />
        </label>
      </div>
      {pickedRow && (
        <div className="daw-step-editor" aria-label={tl("Row settings")}>
          <strong>{rowName(pickedRow.pitch, pickedRow.name)}</strong>
          <div className="daw-row-tools">
            <label className="daw-field">
              <span>{tl("Row steps")}</span>
              <input type="number" aria-label={`Length of row ${rowName(pickedRow.pitch, pickedRow.name)}`} title={tl("Rows of different lengths make polymeters")} min={1} max={MAX_STEPS} value={pickedRow.steps.length}
                onChange={(e) => write(resizePattern(pattern, Number(e.target.value) || len, pickedRow.id), "Row length")} />
            </label>
            <label className="daw-field">
              <span>{tl("Name")}</span>
              <input aria-label={tl("Row name")} maxLength={40} value={pickedRow.name ?? ""} placeholder={rowName(pickedRow.pitch)} onChange={(e) => editRow(pickedRow.id, { name: e.target.value || undefined }, "Row name")} />
            </label>
            <button type="button" className="daw-mini" aria-label={tl("Shift row left")} onClick={() => write(shiftRow(pattern, pickedRow.id, -1), "Shift row")}>{tl("‹ Shift")}</button>
            <button type="button" className="daw-mini" aria-label={tl("Shift row right")} onClick={() => write(shiftRow(pattern, pickedRow.id, 1), "Shift row")}>{tl("Shift ›")}</button>
            <button type="button" className="daw-mini" title={`Spread ${hits} hits evenly (Euclidean)`} onClick={() => write(fillEuclid(pattern, pickedRow.id, hits), "Euclidean fill")}>{tl("Euclid")}{" "}{hits}</button>
            <button type="button" className="daw-mini" title={tl("Random hits")} onClick={() => write(randomRow(pattern, pickedRow.id, 0.3, freshSeed()), "Random row")}>{tl("Random")}</button>
            <button type="button" className="daw-mini" disabled={pattern.rows.length < 2} onClick={() => { write({ ...pattern, rows: pattern.rows.filter((r) => r.id !== pickedRow.id) }, "Remove row"); setPicked(null); }}>{tl("Remove row")}</button>
          </div>
        </div>
      )}
      {pickedRow && pickedStep && pickedStep.v > 0 && (
        <div className="daw-step-editor" aria-label={tl("Step settings")}>
          <strong>{rowName(pickedRow.pitch, pickedRow.name)}{" "}{tl("· step")}{" "}{picked!.step + 1}</strong>
          {LANES.map((l) => (
            <label key={l.id} className="daw-param">
              <span>{l.label}</span>
              <input type="range" aria-label={"Step " + l.label.toLowerCase()} min={l.min} max={l.max} step={l.step} value={(pickedStep[l.id] as number | undefined) ?? laneDefault[l.id]}
                onChange={(e) => setStep(pickedRow.id, picked!.step, { [l.id]: e.currentTarget.valueAsNumber })} />
              <output>{l.id === "v" || l.id === "p" ? Math.round(((pickedStep[l.id] as number | undefined) ?? laneDefault[l.id]) * 100) + "%" : String((pickedStep[l.id] as number | undefined) ?? laneDefault[l.id])}</output>
            </label>
          ))}
          {(pickedStep.r ?? 1) > 1 && (
            <label className="daw-param">
              <span>{tl("Ratchet velocity")}</span>
              <input type="range" aria-label={tl("Ratchet velocity ramp")} min={-1} max={1} step={0.05} value={pickedStep.rv ?? 0} onChange={(e) => setStep(pickedRow.id, picked!.step, { rv: e.currentTarget.valueAsNumber })} />
              <output>{(pickedStep.rv ?? 0) > 0 ? tl("Rising") : (pickedStep.rv ?? 0) < 0 ? tl("Falling") : tl("Even")}</output>
            </label>
          )}
          <label className="daw-field">
            <span>{tl("Plays")}</span>
            <select aria-label={tl("Step condition")} value={pickedStep.c ?? ""} onChange={(e) => setStep(pickedRow.id, picked!.step, { c: (e.target.value || undefined) as TrigCondition | undefined })}>
              {CONDITIONS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </label>
        </div>
      )}
      <p className="daw-hint">{tl("Click a step to switch it on. Shift-click or right-click picks a step to edit; the mouse wheel changes the chosen lane on a step. Steps follow the tempo map and the clip loops the pattern.")}</p>
    </section>
  );
}
