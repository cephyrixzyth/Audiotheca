/**
 * Notation: turns a MIDI clip into measures of notes and rests on a grand
 * staff (treble above middle C, bass below), spelled in a key, and writes
 * them as MusicXML for score editors. Times follow the tempo map, so bars
 * line up with the timeline's bars.
 */
import { barAt, barTime, clipEnd, quartersAt, sectionAt } from "./model";
import type { Clip, Note, TempoSource } from "./model";
import { clipNotes } from "./midi";

/** One chord or rest. `at` and `dur` are in grid steps from the measure start. */
export type ScoreEvent = {
  at: number;
  dur: number;
  /** Empty for a rest. */
  pitches: number[];
  tieStart: boolean[];
  tieStop: boolean[];
};
export type Staff = "treble" | "bass";
export type ScoreMeasure = { bar: number; meter: [number, number]; length: number; staves: Record<Staff, ScoreEvent[]> };
export type Score = { measures: ScoreMeasure[]; fifths: number; division: number; tempo: number; title: string };

/** Grid steps per quarter note: 4 is sixteenths, 8 thirty-seconds. */
export const SCORE_DIVISIONS = [
  { value: 2, label: "Eighth notes" },
  { value: 4, label: "Sixteenth notes" },
  { value: 8, label: "Thirty-second notes" },
];

/** Major keys by sharps (+) or flats (−), and their tonic pitch class. */
export const KEYS = [
  { fifths: -6, name: "G♭ major / E♭ minor", tonic: 6 },
  { fifths: -5, name: "D♭ major / B♭ minor", tonic: 1 },
  { fifths: -4, name: "A♭ major / F minor", tonic: 8 },
  { fifths: -3, name: "E♭ major / C minor", tonic: 3 },
  { fifths: -2, name: "B♭ major / G minor", tonic: 10 },
  { fifths: -1, name: "F major / D minor", tonic: 5 },
  { fifths: 0, name: "C major / A minor", tonic: 0 },
  { fifths: 1, name: "G major / E minor", tonic: 7 },
  { fifths: 2, name: "D major / B minor", tonic: 2 },
  { fifths: 3, name: "A major / F♯ minor", tonic: 9 },
  { fifths: 4, name: "E major / C♯ minor", tonic: 4 },
  { fifths: 5, name: "B major / G♯ minor", tonic: 11 },
  { fifths: 6, name: "F♯ major / D♯ minor", tonic: 6 },
];

const MAJOR = [0, 2, 4, 5, 7, 9, 11];

/** Picks the key whose major scale holds most of the notes (weighted by length); C on a tie. */
export function guessKey(notes: Pick<Note, "pitch" | "length">[]): number {
  const weight = new Array(12).fill(0);
  for (const n of notes) weight[n.pitch % 12] += n.length;
  let best = 0, score = -1;
  for (const k of KEYS) {
    if (k.fifths === -6) continue; // F♯ covers the same scale
    const s = MAJOR.reduce((a, step) => a + weight[(k.tonic + step) % 12], 0) + (k.fifths === 0 ? 1e-6 : 0);
    if (s > score + 1e-9) {
      score = s;
      best = k.fifths;
    }
  }
  return best;
}

/* ---------------- Spelling ---------------- */

const LETTERS = ["C", "D", "E", "F", "G", "A", "B"] as const;
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B as letter indexes
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F

/** The alteration the key signature gives each letter (C..B). */
export function keyAlterations(fifths: number): number[] {
  const alter = new Array(7).fill(0);
  if (fifths > 0) for (const l of SHARP_ORDER.slice(0, fifths)) alter[l] = 1;
  if (fifths < 0) for (const l of FLAT_ORDER.slice(0, -fifths)) alter[l] = -1;
  return alter;
}

export type Spelled = { letter: number; alter: number; octave: number; /** Diatonic step: octave * 7 + letter. */ step: number };

/** Spells a MIDI pitch in a key: in-key notes as the key has them, others as sharps in sharp keys and flats in flat keys. */
export function spell(pitch: number, fifths: number): Spelled {
  const pc = ((pitch % 12) + 12) % 12;
  const keyAlter = keyAlterations(fifths);
  for (let l = 0; l < 7; l++) {
    if ((LETTER_PC[l] + keyAlter[l] + 12) % 12 === pc) return at(pitch, l, keyAlter[l]);
  }
  for (let l = 0; l < 7; l++) if (LETTER_PC[l] === pc) return at(pitch, l, 0);
  const alter = fifths < 0 ? -1 : 1;
  for (let l = 0; l < 7; l++) if ((LETTER_PC[l] + alter + 12) % 12 === pc) return at(pitch, l, alter);
  return at(pitch, 0, 0);
}

function at(pitch: number, letter: number, alter: number): Spelled {
  const octave = Math.floor((pitch - alter) / 12) - 1;
  return { letter, alter, octave, step: octave * 7 + letter };
}

export const letterName = (s: Spelled) => LETTERS[s.letter];

/* ---------------- Building measures ---------------- */

/** Note values a duration can be written with, in quarter notes, longest first (dotted ones included). */
const VALUES = [4, 3, 2, 1.5, 1, 0.75, 0.5, 0.375, 0.25, 0.1875, 0.125];

export type NoteValue = { type: "whole" | "half" | "quarter" | "eighth" | "16th" | "32nd"; dots: number };
export function noteValue(quarters: number): NoteValue {
  const base: [number, NoteValue["type"]][] = [[4, "whole"], [2, "half"], [1, "quarter"], [0.5, "eighth"], [0.25, "16th"], [0.125, "32nd"]];
  for (const [q, type] of base) {
    if (Math.abs(quarters - q) < 1e-9) return { type, dots: 0 };
    if (Math.abs(quarters - q * 1.5) < 1e-9) return { type, dots: 1 };
  }
  return { type: "32nd", dots: 0 };
}

/** Splits a span of grid steps into writable values, keeping longer values on the beat. */
export function splitDuration(start: number, dur: number, division: number, measureLength: number, beat: number): number[] {
  const out: number[] = [];
  let p = start, left = dur;
  while (left > 0) {
    let pick = 1;
    for (const q of VALUES) {
      const v = Math.round(q * division);
      if (v < 1 || Math.abs(v - q * division) > 1e-9 || v > left) continue;
      // A value of a beat or more starts on a beat; a whole-bar value only at the bar start.
      const dotted = Math.abs(Math.log2(v / division) - Math.round(Math.log2(v / division))) > 1e-9;
      const align = v >= measureLength ? measureLength : v >= beat || dotted ? beat : v;
      if (p % align !== 0) continue;
      pick = v;
      break;
    }
    out.push(pick);
    p += pick;
    left -= pick;
  }
  return out;
}

type Span = { start: number; end: number; pitches: number[] };

/** Builds the score for a clip. `division` is grid steps per quarter note; `split` is the lowest treble pitch. */
export function clipScore(
  clip: Clip,
  map: TempoSource,
  opts: { division?: number; fifths?: number; split?: number; title?: string } = {},
): Score {
  const division = opts.division ?? 4;
  const split = opts.split ?? 60;
  const notes = clipNotes(clip, map);
  const fifths = opts.fifths ?? guessKey(notes);
  const grid = (t: number) => Math.round(quartersAt(map, t) * division);
  const first = barAt(map, clip.start + 1e-9).bar;
  const last = Math.max(first, barAt(map, clipEnd(clip) - 1e-6).bar);
  const measures: ScoreMeasure[] = [];
  for (let bar = first; bar <= last && measures.length < 2000; bar++) {
    const start = barTime(map, bar);
    const sec = sectionAt(map, start + 1e-9);
    measures.push({ bar, meter: sec.meter, length: Math.round(sec.meter[0] * (4 / sec.meter[1]) * division), staves: { treble: [], bass: [] } });
  }
  const starts = measures.map((m) => grid(barTime(map, m.bar)));
  const total = starts.length ? starts[starts.length - 1] + measures[measures.length - 1].length : 0;

  for (const staff of ["treble", "bass"] as Staff[]) {
    const mine = notes.filter((n) => (staff === "treble" ? n.pitch >= split : n.pitch < split));
    // Chords: notes starting on the same grid step. Each lasts to its longest note or the next onset, whichever is first.
    const byStart = new Map<number, { end: number; pitches: number[] }>();
    for (const n of mine) {
      const s = Math.max(starts[0] ?? 0, grid(n.start));
      const e = Math.min(total, Math.max(s + 1, grid(n.start + n.length)));
      const chord = byStart.get(s) ?? { end: s + 1, pitches: [] };
      chord.end = Math.max(chord.end, e);
      if (!chord.pitches.includes(n.pitch)) chord.pitches.push(n.pitch);
      byStart.set(s, chord);
    }
    const onsets = [...byStart.keys()].sort((a, b) => a - b);
    const spans: Span[] = [];
    let cursor = starts[0] ?? 0;
    onsets.forEach((s, i) => {
      if (s >= total) return;
      if (s > cursor) spans.push({ start: cursor, end: s, pitches: [] });
      const c = byStart.get(s)!;
      const end = Math.min(c.end, onsets[i + 1] ?? total);
      spans.push({ start: s, end, pitches: c.pitches.sort((a, b) => a - b) });
      cursor = end;
    });
    if (cursor < total) spans.push({ start: cursor, end: total, pitches: [] });

    // Cut spans at bar lines and into writable values; notes carry ties across the cuts.
    for (const span of spans) {
      let p = span.start;
      while (p < span.end) {
        let mi = starts.length - 1;
        while (mi > 0 && starts[mi] > p) mi--;
        const m = measures[mi];
        const mEnd = starts[mi] + m.length;
        const pieceEnd = Math.min(span.end, mEnd);
        const beat = Math.round((4 / m.meter[1]) * division);
        let q = p - starts[mi];
        const parts = span.pitches.length || pieceEnd - p !== m.length ? splitDuration(q, pieceEnd - p, division, m.length, beat) : [m.length];
        for (const dur of parts) {
          const isFirst = p === span.start;
          const isLast = p + dur === span.end;
          const k = span.pitches.length;
          m.staves[staff].push({
            at: q,
            dur,
            pitches: span.pitches,
            tieStop: new Array(k).fill(!isFirst),
            tieStart: new Array(k).fill(!isLast),
          });
          q += dur;
          p += dur;
        }
      }
    }
  }
  return { measures, fifths, division, tempo: map.tempo, title: opts.title ?? clip.name };
}

/* ---------------- Accidentals ---------------- */

/** The accidental to print on each pitch of each event, following the key and earlier notes in the bar (null: none). */
export function accidentals(events: ScoreEvent[], fifths: number): (number | null)[][] {
  const key = keyAlterations(fifths);
  const shown = new Map<number, number>(); // diatonic step -> alteration in force this bar
  return events.map((e) =>
    e.pitches.map((p, i) => {
      const s = spell(p, fifths);
      const current = shown.has(s.step) ? shown.get(s.step)! : key[s.letter];
      // A tied continuation keeps what the first note showed.
      if (e.tieStop[i]) {
        shown.set(s.step, s.alter);
        return null;
      }
      if (current === s.alter) return null;
      shown.set(s.step, s.alter);
      return s.alter;
    }),
  );
}

/* ---------------- MusicXML ---------------- */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const ACC_NAME: Record<string, string> = { "-2": "flat-flat", "-1": "flat", "0": "natural", "1": "sharp", "2": "double-sharp" };

/** A MusicXML 4.0 score-partwise document: one part on a grand staff. */
export function scoreToMusicXml(score: Score): string {
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  out.push(`  <work><work-title>${esc(score.title)}</work-title></work>`);
  out.push('  <identification><encoding><software>Audiotheca Studio</software></encoding></identification>');
  out.push('  <part-list><score-part id="P1"><part-name>' + esc(score.title) + "</part-name></score-part></part-list>");
  out.push('  <part id="P1">');
  let meter = "";
  score.measures.forEach((m, mi) => {
    out.push(`    <measure number="${mi + 1}">`);
    const thisMeter = m.meter.join("/");
    if (mi === 0 || thisMeter !== meter) {
      out.push("      <attributes>");
      if (mi === 0) out.push(`        <divisions>${score.division}</divisions>`, `        <key><fifths>${score.fifths}</fifths></key>`);
      out.push(`        <time><beats>${m.meter[0]}</beats><beat-type>${m.meter[1]}</beat-type></time>`);
      if (mi === 0) {
        out.push("        <staves>2</staves>");
        out.push('        <clef number="1"><sign>G</sign><line>2</line></clef>');
        out.push('        <clef number="2"><sign>F</sign><line>4</line></clef>');
      }
      out.push("      </attributes>");
      meter = thisMeter;
    }
    if (mi === 0) out.push(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(score.tempo)}</per-minute></metronome></direction-type><sound tempo="${Math.round(score.tempo)}"/></direction>`);
    (["treble", "bass"] as Staff[]).forEach((staff, si) => {
      if (si === 1) out.push(`      <backup><duration>${m.length}</duration></backup>`);
      const events = m.staves[staff];
      const acc = accidentals(events, score.fifths);
      events.forEach((e, ei) => {
        const v = noteValue(e.dur / score.division);
        const tail = `<duration>${e.dur}</duration><voice>${si + 1}</voice><type>${v.type}</type>${"<dot/>".repeat(v.dots)}`;
        if (!e.pitches.length) {
          const whole = e.dur === m.length;
          out.push(`      <note><rest${whole ? ' measure="yes"' : ""}/><duration>${e.dur}</duration><voice>${si + 1}</voice>${whole ? "" : `<type>${v.type}</type>${"<dot/>".repeat(v.dots)}`}<staff>${si + 1}</staff></note>`);
          return;
        }
        e.pitches.forEach((p, pi) => {
          const s = spell(p, score.fifths);
          const ties = (e.tieStop[pi] ? '<tie type="stop"/>' : "") + (e.tieStart[pi] ? '<tie type="start"/>' : "");
          const tied = (e.tieStop[pi] ? '<tied type="stop"/>' : "") + (e.tieStart[pi] ? '<tied type="start"/>' : "");
          const a = acc[ei][pi];
          out.push(
            "      <note>" + (pi ? "<chord/>" : "") +
              `<pitch><step>${LETTERS[s.letter]}</step>${s.alter ? `<alter>${s.alter}</alter>` : ""}<octave>${s.octave}</octave></pitch>` +
              tail.replace("<voice>", ties + "<voice>") +
              (a !== null ? `<accidental>${ACC_NAME[String(a)]}</accidental>` : "") +
              `<staff>${si + 1}</staff>` +
              (tied ? `<notations>${tied}</notations>` : "") +
              "</note>",
          );
        });
      });
    });
    out.push("    </measure>");
  });
  out.push("  </part>");
  out.push("</score-partwise>");
  return out.join("\n") + "\n";
}
