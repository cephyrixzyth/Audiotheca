import { useState } from "react";
import "./sequencing.css";
import { barAt, barTime, formatBars, isMidi, newTrack, sessionLength } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { CHORD_VOICINGS, chordAt, chordTrackNotes, chordsFromNotes, progressionChords, sortChords } from "../../studio/midiFx";
import type { ChordEvent, ChordVoicing } from "../../studio/midiFx";
import { CHORDS, PITCH_NAMES, PROGRESSIONS, chordSymbol, chordTones } from "../../studio/theory";
import { clipNotes, newMidiClip } from "../../studio/midi";
import { instrumentFromPreset } from "../../studio/instrument";
import { randomId } from "../../utils/randomId";
import { Button } from "../../ui";

import { t } from "../../i18n";
export type ChordTrackApi = {
  session: Session;
  cursor: number;
  track?: Track;
  clip?: Clip;
  change: (next: Session, label: string) => void;
  seek: (time: number) => void;
  select: (trackId: string, clips: string[]) => void;
  audition: (pitches: number[]) => void;
};

/**
 * The chord track: chords along the timeline. MIDI tracks can follow it with
 * the Follow chord track effect, and it can write chords, pads, stabs,
 * arpeggios or a bass line onto a new MIDI track.
 */
export function ChordTrack({ api }: { api: ChordTrackApi }) {
  const s = api.session;
  const chords = sortChords(s.chords ?? []);
  const [key, setKey] = useState(0);
  const [progression, setProgression] = useState(PROGRESSIONS[0].id);
  const [voicing, setVoicing] = useState<ChordVoicing>("block");
  const write = (next: ChordEvent[], label: string) => {
    const doc: Session = { ...s, chords: sortChords(next) };
    if (!next.length) delete doc.chords;
    api.change(doc, label);
  };
  const edit = (id: string, patch: Partial<ChordEvent>, label: string) => write(chords.map((c) => (c.id === id ? { ...c, ...patch } : c)), label);
  const here = barAt(s, api.cursor);
  const cursorBar = here.beat > 1e-6 ? here.bar + 1 : here.bar;
  const end = Math.max(sessionLength(s), chords.length ? chords[chords.length - 1].time + 4 : 8);
  const current = chordAt(chords, api.cursor);
  const play = (c: ChordEvent) => api.audition(chordTones(c.quality).map((t) => 60 + c.root + t));
  const midi = api.clip && isMidi(api.clip) ? api.clip : undefined;
  const makePart = () => {
    if (!chords.length) return;
    const from = chords[0].time;
    const notes = chordTrackNotes(chords, from, end, voicing, s, voicing === "bass" ? 3 : 4);
    const label = CHORD_VOICINGS.find((v) => v.id === voicing)!.label;
    const t = newTrack("track-" + randomId(), "Chords: " + label.split(" (")[0], s.tracks.length, "midi");
    t.instrument = instrumentFromPreset(voicing === "bass" ? "Sub bass" : voicing === "pad" ? "Warm pad" : "Soft keys");
    const clip = { ...newMidiClip("clip-" + randomId(), from, end - from, label), notes };
    t.clips = [clip];
    api.change({ ...s, tracks: [...s.tracks, t] }, "Part from chord track");
    api.select(t.id, [clip.id]);
  };
  const detect = () => {
    if (!midi) return;
    const notes = clipNotes(midi, s);
    const first = barAt(s, midi.start).bar, last = barAt(s, midi.start + midi.length).bar;
    const windows: number[] = [];
    for (let b = first; b <= last; b++) for (const half of [0, 0.5]) windows.push(barTime(s, b + half));
    const found = chordsFromNotes(notes, windows.filter((w) => w >= midi.start - 1e-6 && w < midi.start + midi.length), () => "chord-" + randomId());
    write([...chords.filter((c) => c.time < midi.start || c.time >= midi.start + midi.length), ...found], "Chords from clip");
  };
  return (
    <section className="daw-chords" aria-label={t("Chord track")}>
      <div className="daw-chord-lane" aria-hidden="true">
        {chords.map((c, i) => {
          const to = chords[i + 1]?.time ?? end;
          return (
            <button key={c.id} type="button" tabIndex={-1} className={"daw-chord-block" + (current?.id === c.id ? " is-now" : "")}
              style={{ left: (c.time / end) * 100 + "%", width: Math.max(0.5, ((to - c.time) / end) * 100) + "%" }}
              onClick={() => { api.seek(c.time); play(c); }}>
              {chordSymbol(c.root, c.quality, c.bass)}
            </button>
          );
        })}
        <i className="daw-chord-cursor" style={{ left: Math.min(100, (api.cursor / end) * 100) + "%" }} />
      </div>
      {chords.length > 0 && (
        <table className="daw-chord-table">
          <thead>
            <tr><th>{t("At")}</th><th>{t("Root")}</th><th>{t("Chord")}</th><th>{t("Bass")}</th><th /></tr>
          </thead>
          <tbody>
            {chords.map((c) => (
              <tr key={c.id} className={current?.id === c.id ? "is-now" : ""}>
                <td><button type="button" className="daw-mini" onClick={() => api.seek(c.time)} title={t("Move the playhead here")}>{formatBars(s, c.time)}</button></td>
                <td>
                  <select aria-label={t("Chord root")} value={c.root} onChange={(e) => edit(c.id, { root: Number(e.target.value) }, "Chord root")}>
                    {PITCH_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
                  </select>
                </td>
                <td>
                  <select aria-label={t("Chord quality")} value={c.quality} onChange={(e) => edit(c.id, { quality: e.target.value }, "Chord quality")}>
                    {CHORDS.map((q) => <option key={q.id} value={q.id}>{q.name}</option>)}
                  </select>
                </td>
                <td>
                  <select aria-label={t("Bass note")} value={c.bass ?? ""} onChange={(e) => {
                    const next = { ...c };
                    if (e.target.value === "") delete next.bass;
                    else next.bass = Number(e.target.value);
                    write(chords.map((x) => (x.id === c.id ? next : x)), "Chord bass");
                  }}>
                    <option value="">{t("Root")}</option>
                    {PITCH_NAMES.map((n, i) => <option key={n} value={i}>/{n}</option>)}
                  </select>
                </td>
                <td>
                  <button type="button" className="daw-mini" aria-label={t("Play chord")} onClick={() => play(c)}>▶</button>
                  <button type="button" className="daw-mini" aria-label={t("Remove chord")} onClick={() => write(chords.filter((x) => x.id !== c.id), "Remove chord")}>×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="studio-switches">
        <Button size="sm" onClick={() => write([...chords.filter((c) => Math.abs(c.time - barTime(s, cursorBar)) > 1e-6), { id: "chord-" + randomId(), time: barTime(s, cursorBar), root: current?.root ?? key, quality: current?.quality ?? "maj" }], "Add chord")}>
          {t("Add chord at bar")}{" "}{cursorBar + 1}
        </Button>
        <Button size="sm" disabled={!midi} onClick={detect} title={t("Name the chords the selected MIDI clip plays, every half bar")}>{t("Chords from the selected clip")}</Button>
        {chords.length > 0 && <Button size="sm" variant="ghost" onClick={() => write([], "Clear chord track")}>{t("Clear")}</Button>}
      </div>
      <details>
        <summary>{t("Write a progression")}</summary>
        <div className="studio-switches">
          <select aria-label={t("Key")} value={key} onChange={(e) => setKey(Number(e.target.value))}>
            {PITCH_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
          </select>
          <select aria-label={t("Progression")} value={progression} onChange={(e) => setProgression(e.target.value)}>
            {PROGRESSIONS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Button size="sm" onClick={() => {
            const made = progressionChords(progression, key, (b) => barTime(s, b), cursorBar, () => "chord-" + randomId());
            const until = barTime(s, cursorBar + (PROGRESSIONS.find((p) => p.id === progression)?.chords.reduce((n, c) => n + (c.bars ?? 1), 0) ?? 4));
            write([...chords.filter((c) => c.time < made[0].time - 1e-6 || c.time >= until - 1e-6), ...made], "Write progression");
          }}>
            {t("Write from bar")}{" "}{cursorBar + 1}
          </Button>
        </div>
      </details>
      <details>
        <summary>{t("Make a part from the chords")}</summary>
        <div className="studio-switches">
          <select aria-label={t("Part style")} value={voicing} onChange={(e) => setVoicing(e.target.value as ChordVoicing)}>
            {CHORD_VOICINGS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
          <Button size="sm" disabled={!chords.length} onClick={makePart}>{t("Add as a new MIDI track")}</Button>
        </div>
      </details>
      <p className="daw-hint">{t("Add the Follow chord track MIDI effect to a track to keep its notes on the chords, or have it transpose with each root.")}</p>
    </section>
  );
}
