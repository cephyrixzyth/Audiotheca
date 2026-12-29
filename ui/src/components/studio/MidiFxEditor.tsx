import { useState } from "react";
import "./sequencing.css";
import { editClip, editTrack, isMidi } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { BUILTIN_GROOVES, MIDI_FX, MIDI_FX_TYPES, applyGroove, extractGroove, grooveById, newMidiFx } from "../../studio/midiFx";
import type { MidiFx, MidiFxType } from "../../studio/midiFx";
import { clipNotes, sortNotes } from "../../studio/midi";
import { drumsToNotes } from "../../studio/audioToMidi";
import { freshSeed, mutateParams } from "../../studio/mutate";
import type { AudioBank } from "../../studio/engine";
import { randomId } from "../../utils/randomId";

import { t as tl } from "../../i18n";
export type MidiFxApi = {
  session: Session;
  bank: AudioBank;
  track: Track;
  clip?: Clip;
  change: (next: Session, label: string) => void;
  preview: (next: Session, label: string) => void;
  commit: () => void;
};

const formatValue = (v: number, unit?: string, options?: string[]) =>
  options ? options[Math.round(v)] ?? "" : unit === "%" ? Math.round(v * 100) + "%" : unit === "s" ? (v * 1000).toFixed(0) + " ms" : String(Math.round(v * 100) / 100);

/** The hits a clip plays, in timeline seconds: notes for MIDI, detected onsets for audio. */
function clipHits(s: Session, bank: AudioBank, c: Clip) {
  if (isMidi(c)) return clipNotes(c, s).map((n) => ({ time: n.start, velocity: n.velocity }));
  const buffer = bank.get(c.sourceId);
  if (!buffer) return [];
  const mono = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buffer.numberOfChannels;
  }
  return drumsToNotes(mono, buffer.sampleRate)
    .filter((n) => n.time >= c.offset && n.time < c.offset + c.length)
    .map((n) => ({ time: c.start + (n.time - c.offset), velocity: n.velocity }));
}

/** MIDI effects on a MIDI track, plus grooves: extract one from a clip, or apply one to a clip's notes. */
export function MidiFxEditor({ api }: { api: MidiFxApi }) {
  const { session: s, track: t } = api;
  const chain = t.midiFx ?? [];
  const [adding, setAdding] = useState<MidiFxType>("arp");
  const [grooveFor, setGrooveFor] = useState(BUILTIN_GROOVES[2].id);
  const [amount, setAmount] = useState(1);
  const grooves = [...BUILTIN_GROOVES, ...(s.grooves ?? [])];
  const write = (next: MidiFx[], label: string, gesture = false) => {
    const doc = editTrack(s, t.id, { midiFx: next.length ? next : undefined });
    if (gesture) api.preview(doc, label);
    else api.change(doc, label);
  };
  const edit = (id: string, patch: Partial<MidiFx>, label: string, gesture = false) => write(chain.map((x) => (x.id === id ? { ...x, ...patch } : x)), label, gesture);
  const move = (i: number, by: number) => {
    const next = [...chain];
    const [fx] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + by)), 0, fx);
    write(next, "Move MIDI effect");
  };
  const c = api.clip;
  const extract = () => {
    if (!c) return;
    const hits = clipHits(s, api.bank, c);
    if (hits.length < 2) return;
    const g = extractGroove(hits, s, "groove-" + randomId(), "Groove from " + c.name);
    api.change({ ...s, grooves: [...(s.grooves ?? []), g] }, "Extract groove");
    setGrooveFor(g.id);
  };
  const applyToClip = () => {
    const g = grooveById(grooveFor, s);
    if (!c || !isMidi(c) || !g) return;
    const origin = c.start - c.offset;
    const moved = applyGroove((c.notes ?? []).map((n) => ({ ...n, start: origin + n.time })), g, s, amount, amount);
    const notes = sortNotes(moved.map(({ start, ...n }) => ({ ...n, time: Math.max(0, start - origin) })));
    api.change(editClip(s, c.id, { notes }), "Apply groove");
  };
  return (
    <section className="daw-midi-fx" aria-label={tl("MIDI effects")}>
      <div className="studio-current-clip">
        <i style={{ background: t.color }} />
        {tl("MIDI effects")}
      </div>
      {!chain.length && <p className="daw-hint">{tl("Arpeggiator, chord, scale lock and more. They change notes as they play, so the clips keep what you wrote.")}</p>}
      {chain.map((fx, i) => {
        const def = MIDI_FX[fx.type];
        return (
          <details key={fx.id} className="daw-midi-fx-item" open={i === chain.length - 1 || undefined}>
            <summary>
              <span className={fx.on ? "" : "is-off"}>{def.label}</span>
              <span className="daw-midi-fx-tools" onClick={(e) => e.preventDefault()}>
                <label className="daw-check" title={fx.on ? tl("Turn off") : tl("Turn on")}>
                  <input type="checkbox" checked={fx.on} aria-label={`${def.label} on`} onChange={(e) => edit(fx.id, { on: e.target.checked }, "MIDI effect on/off")} />
                </label>
                <button type="button" className="daw-mini" aria-label={`Move ${def.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="daw-mini" aria-label={`Move ${def.label} down`} disabled={i === chain.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="daw-mini" title={tl("Randomize")} aria-label={`Randomize ${def.label}`}
                  onClick={() => edit(fx.id, { params: mutateParams(def.params, fx.params, 1, freshSeed(), new Set(["root", "key", "scale"])) }, "Randomize MIDI effect")}>⚄</button>
                <button type="button" className="daw-mini" aria-label={`Remove ${def.label}`} onClick={() => write(chain.filter((x) => x.id !== fx.id), "Remove MIDI effect")}>×</button>
              </span>
            </summary>
            <p className="daw-hint">{def.hint}</p>
            {fx.type === "groove" && (
              <label className="daw-field">
                <span>{tl("Template")}</span>
                <select aria-label={tl("Groove template")} value={fx.groove ?? ""} onChange={(e) => edit(fx.id, { groove: e.target.value }, "Groove template")}>
                  {grooves.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </label>
            )}
            {fx.type === "follow" && !s.chords?.length && <p className="daw-hint">{tl("Add chords in the Chord track panel for this to follow.")}</p>}
            <div className="daw-fx-params">
              {def.params.map((p) =>
                p.options ? (
                  <label key={p.key} className="daw-field">
                    <span>{p.label}</span>
                    <select aria-label={`${def.label} ${p.label}`} value={Math.round(fx.params[p.key] ?? p.value)}
                      onChange={(e) => edit(fx.id, { params: { ...fx.params, [p.key]: Number(e.target.value) } }, def.label + " " + p.label.toLowerCase())}>
                      {p.options.map((o, k) => (
                        <option key={o + k} value={k}>{o}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label key={p.key} className="daw-param">
                    <span>{p.label}</span>
                    <input type="range" aria-label={`${def.label} ${p.label}`} min={p.min} max={p.max} step={p.step} value={fx.params[p.key] ?? p.value}
                      onChange={(e) => edit(fx.id, { params: { ...fx.params, [p.key]: e.currentTarget.valueAsNumber } }, def.label + " " + p.label.toLowerCase(), true)}
                      onPointerUp={api.commit} onKeyUp={api.commit} />
                    <output>{formatValue(fx.params[p.key] ?? p.value, p.unit)}</output>
                  </label>
                ),
              )}
            </div>
          </details>
        );
      })}
      <div className="studio-switches">
        <select aria-label={tl("MIDI effect to add")} value={adding} onChange={(e) => setAdding(e.target.value as MidiFxType)}>
          {MIDI_FX_TYPES.map((type) => (
            <option key={type} value={type}>{MIDI_FX[type].label}</option>
          ))}
        </select>
        <button type="button" className="daw-mini" disabled={chain.length >= 16} onClick={() => write([...chain, newMidiFx(adding, "mfx-" + randomId())], "Add MIDI effect")}>
          {tl("Add effect")}
        </button>
      </div>
      <details className="daw-grooves">
        <summary>{tl("Grooves")}{s.grooves?.length ? ` · ${s.grooves.length} of yours` : ""}</summary>
        <p className="daw-hint">{tl("Take the feel of a clip (MIDI notes, or the hits in an audio clip), then use it in a Groove effect on any track or apply it to a clip's notes.")}</p>
        <div className="studio-switches">
          <button type="button" className="daw-mini" disabled={!c} onClick={extract} title={tl("Measure the timing and accents of the selected clip")}>
            {tl("Extract groove from the selected clip")}
          </button>
        </div>
        <label className="daw-field">
          <span>{tl("Groove")}</span>
          <select aria-label={tl("Groove to apply")} value={grooveFor} onChange={(e) => setGrooveFor(e.target.value)}>
            {grooves.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        </label>
        <label className="daw-param">
          <span>{tl("Amount")}</span>
          <input type="range" aria-label={tl("Groove amount")} min={0} max={1.5} step={0.01} value={amount} onChange={(e) => setAmount(e.currentTarget.valueAsNumber)} />
          <output>{Math.round(amount * 100)}%</output>
        </label>
        <div className="studio-switches">
          <button type="button" className="daw-mini" disabled={!c || !isMidi(c)} onClick={applyToClip}>{tl("Apply to the clip's notes")}</button>
          {s.grooves?.some((g) => g.id === grooveFor) && (
            <button type="button" className="daw-mini" onClick={() => api.change({ ...s, grooves: s.grooves!.filter((g) => g.id !== grooveFor) }, "Delete groove")}>
              {tl("Delete this groove")}
            </button>
          )}
        </div>
      </details>
    </section>
  );
}
