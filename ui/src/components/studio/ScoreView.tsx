import { useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { noteName } from "../../studio/instrument";
import { playedClipNotes } from "../../studio/midiFx";
import { barTime, isMidi } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { KEYS, SCORE_DIVISIONS, accidentals, clipScore, guessKey, noteValue, scoreToMusicXml, spell } from "../../studio/notation";
import type { Score, ScoreEvent, ScoreMeasure, Staff } from "../../studio/notation";
import { download } from "./studioPrefs";
import "./sequencing.css";

import { t as tl } from "../../i18n";
export type ScoreViewApi = {
  session: Session;
  track?: Track;
  clip?: Clip;
  cursor: number;
  seek: (time: number) => void;
};

/* Engraving geometry, in pixels. */
const HALF = 4; // half a staff space: one diatonic step
const STAFF_GAP = 72; // top line of the treble staff to top line of the bass staff
const SYSTEM = STAFF_GAP + 8 * HALF + 64; // one system's height
const TOP = 36;
const TREBLE_TOP = 38; // F5
const BASS_TOP = 26; // A3
const MIDDLE: Record<Staff, number> = { treble: 34, bass: 22 }; // B4, D3
const SHARPS = [38, 35, 39, 36, 33, 37, 34];
const FLATS = [34, 37, 33, 36, 32, 35, 31];
const ACC_GLYPH: Record<string, string> = { "-1": "♭", "0": "♮", "1": "♯", "-2": "𝄫", "2": "𝄪" };

const staffY = (staff: Staff, sys: number) => TOP + sys * SYSTEM + (staff === "treble" ? 0 : STAFF_GAP);
const stepY = (staff: Staff, sys: number, step: number) => staffY(staff, sys) + ((staff === "treble" ? TREBLE_TOP : BASS_TOP) - step) * HALF;

type Placed = { m: ScoreMeasure; index: number; sys: number; x: number; w: number; head: number };

/** Lays measures out in systems that fit `width`. Each system starts with the clef and key; the first adds the time signature. */
function layout(score: Score, width: number): { placed: Placed[]; systems: number } {
  const key = Math.abs(score.fifths) * 9;
  const placed: Placed[] = [];
  let sys = 0, x = 0;
  let meter = "";
  score.measures.forEach((m, index) => {
    const busiest = Math.max(m.staves.treble.length, m.staves.bass.length);
    const shortest = Math.min(...[...m.staves.treble, ...m.staves.bass].map((e) => e.dur), m.length);
    const body = Math.max(90, busiest * 24, (m.length / shortest) * 18) + 26;
    const newMeter = m.meter.join("/") !== meter;
    meter = m.meter.join("/");
    let head = (x === 0 ? 34 + key : 0) + (newMeter ? 22 : 0);
    if (x > 0 && x + head + body > width - 12) {
      sys++;
      x = 0;
      head = 34 + key + (newMeter ? 22 : 0);
    }
    placed.push({ m, index, sys, x: x + 8, w: head + body, head });
    x += head + body;
  });
  return { placed, systems: sys + 1 };
}

function Rest({ x, staff, sys, e, measure }: { x: number; staff: Staff; sys: number; e: ScoreEvent; measure: ScoreMeasure }) {
  const top = staffY(staff, sys);
  const whole = e.dur === measure.length;
  const v = whole ? { type: "whole" as const, dots: 0 } : noteValue(e.dur / (measure.length / ((measure.meter[0] * 4) / measure.meter[1])));
  const mid = top + 4 * HALF;
  const shape = (() => {
    switch (v.type) {
      case "whole":
        return <rect x={x - 5} y={top + 2 * HALF} width={10} height={HALF} />;
      case "half":
        return <rect x={x - 5} y={mid - HALF} width={10} height={HALF} />;
      case "quarter":
        return <path d={`M${x - 2},${mid - 10} l5,6 l-5,5 l5,6 l-4,0 l-1,4`} className="score-stroke" />;
      default: {
        const flags = v.type === "eighth" ? 1 : v.type === "16th" ? 2 : 3;
        return (
          <g>
            <line x1={x + 4} y1={mid - 6} x2={x - 1} y2={mid + 10} className="score-stroke" />
            {Array.from({ length: flags }, (_, i) => (
              <circle key={i} cx={x - 1 - i * 1.3} cy={mid - 5 + i * 6} r={2.2} />
            ))}
          </g>
        );
      }
    }
  })();
  return (
    <g className="score-rest">
      {shape}
      {v.dots ? <circle cx={x + 8} cy={mid - HALF} r={1.6} /> : null}
    </g>
  );
}

function Chord({ x, staff, sys, e, acc, fifths, division, nextX }: {
  x: number; staff: Staff; sys: number; e: ScoreEvent; acc: (number | null)[]; fifths: number; division: number; nextX: number;
}) {
  const v = noteValue(e.dur / division);
  const spelled = e.pitches.map((p) => spell(p, fifths));
  const steps = spelled.map((s) => s.step);
  const lo = Math.min(...steps), hi = Math.max(...steps);
  const up = (lo + hi) / 2 < MIDDLE[staff];
  const top = staff === "treble" ? TREBLE_TOP : BASS_TOP;
  const bottom = top - 8;
  const open = v.type === "whole" || v.type === "half";
  const ledgers: number[] = [];
  for (let s = top + 2; s <= hi; s += 2) ledgers.push(s);
  for (let s = bottom - 2; s >= lo; s -= 2) ledgers.push(s);
  const stemX = up ? x + 4.6 : x - 4.6;
  const stemFrom = stepY(staff, sys, up ? lo : hi);
  const stemTo = stepY(staff, sys, up ? hi : lo) + (up ? -28 : 28);
  const flags = v.type === "eighth" ? 1 : v.type === "16th" ? 2 : v.type === "32nd" ? 3 : 0;
  // Seconds a step apart sit on either side of the stem.
  const sorted = [...steps].sort((a, b) => a - b);
  const shifted = new Set<number>();
  for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] === 1 && !shifted.has(sorted[i - 1])) shifted.add(up ? sorted[i] : sorted[i - 1]);
  return (
    <g className="score-chord">
      {ledgers.map((s) => (
        <line key={"l" + s} x1={x - 8} x2={x + 8} y1={stepY(staff, sys, s)} y2={stepY(staff, sys, s)} className="score-line" />
      ))}
      {spelled.map((s, i) => {
        const hx = x + (shifted.has(s.step) ? (up ? 9 : -9) : 0);
        const y = stepY(staff, sys, s.step);
        const a = acc[i];
        return (
          <g key={i}>
            <ellipse cx={hx} cy={y} rx={4.8} ry={3.5} transform={`rotate(-20 ${hx} ${y})`} className={open ? "score-open" : undefined} />
            {a !== null && <text x={x - 15} y={y + 4} className="score-acc">{ACC_GLYPH[String(a)]}</text>}
            {v.dots ? <circle cx={x + 9} cy={y - (s.step % 2 === 0 ? 0 : HALF)} r={1.6} /> : null}
            {e.tieStart[i] && <path d={`M${hx + 3},${y + (up ? 6 : -6)} Q${(hx + nextX) / 2},${y + (up ? 13 : -13)} ${nextX - 3},${y + (up ? 6 : -6)}`} className="score-tie" />}
            <title>{noteName(e.pitches[i])}</title>
          </g>
        );
      })}
      {v.type !== "whole" && <line x1={stemX} x2={stemX} y1={stemFrom} y2={stemTo} className="score-stroke" />}
      {Array.from({ length: flags }, (_, i) => {
        const y = stemTo + (up ? i * 6 : -i * 6);
        return <path key={i} d={`M${stemX},${y} q8,${up ? 6 : -6} 6,${up ? 16 : -16}`} className="score-flag" />;
      })}
    </g>
  );
}

function ScoreSvg({ score, width, cursorBar, onBar }: { score: Score; width: number; cursorBar: number; onBar: (bar: number) => void }) {
  const { placed, systems } = useMemo(() => layout(score, width), [score, width]);
  const height = TOP + systems * SYSTEM;
  const acc = useMemo(
    () => placed.map((p) => ({ treble: accidentals(p.m.staves.treble, score.fifths), bass: accidentals(p.m.staves.bass, score.fifths) })),
    [placed, score.fifths],
  );
  return (
    <svg className="score-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Score of ${score.title}, ${score.measures.length} bars`} xmlns="http://www.w3.org/2000/svg">
      <text x={width / 2} y={18} className="score-title">{score.title}</text>
      {Array.from({ length: systems }, (_, sys) => {
        const row = placed.filter((p) => p.sys === sys);
        const end = row.length ? row[row.length - 1].x + row[row.length - 1].w : 8;
        return (
          <g key={sys}>
            {(["treble", "bass"] as Staff[]).map((staff) => (
              <g key={staff}>
                {[0, 1, 2, 3, 4].map((l) => (
                  <line key={l} x1={8} x2={end} y1={staffY(staff, sys) + l * 2 * HALF} y2={staffY(staff, sys) + l * 2 * HALF} className="score-line" />
                ))}
              </g>
            ))}
            <line x1={8} x2={8} y1={staffY("treble", sys)} y2={staffY("bass", sys) + 8 * HALF} className="score-bar" />
            {row[0] && <text x={10} y={staffY("treble", sys) - 8} className="score-number">{row[0].index + 1}</text>}
          </g>
        );
      })}
      {placed.map((p, pi) => {
        const { m, sys } = p;
        const first = pi === 0 || placed[pi - 1].sys !== sys;
        const meterChange = pi === 0 || placed[pi - 1].m.meter.join("/") !== m.meter.join("/");
        let hx = p.x + 2;
        const parts: ReactElement[] = [];
        if (first) {
          parts.push(
            <text key="gc" x={hx} y={stepY("treble", sys, 30) + 2} className="score-clef">𝄞</text>,
            <text key="fc" x={hx} y={stepY("bass", sys, 24) + 1} className="score-clef score-clef-f">𝄢</text>,
          );
          hx += 28;
          const list = score.fifths > 0 ? SHARPS.slice(0, score.fifths) : FLATS.slice(0, -score.fifths);
          list.forEach((s, i) => {
            const glyph = score.fifths > 0 ? "♯" : "♭";
            parts.push(
              <text key={"kt" + i} x={hx + i * 9} y={stepY("treble", sys, s) + 4} className="score-acc">{glyph}</text>,
              <text key={"kb" + i} x={hx + i * 9} y={stepY("bass", sys, s - 14) + 4} className="score-acc">{glyph}</text>,
            );
          });
          hx += list.length * 9 + 4;
        }
        if (meterChange) {
          for (const staff of ["treble", "bass"] as Staff[]) {
            parts.push(
              <text key={"tn" + staff} x={hx + 6} y={staffY(staff, sys) + 2 * HALF + 4} className="score-time">{m.meter[0]}</text>,
              <text key={"td" + staff} x={hx + 6} y={staffY(staff, sys) + 6 * HALF + 4} className="score-time">{m.meter[1]}</text>,
            );
          }
        }
        const bodyX = p.x + p.head + 24;
        const bodyW = p.w - p.head - 34;
        const xAt = (at: number) => bodyX + (at / m.length) * bodyW;
        const right = p.x + p.w;
        const here = cursorBar === m.bar;
        return (
          <g key={pi} className={"score-measure" + (here ? " is-current" : "")} onClick={() => onBar(m.bar)}>
            <rect x={p.x + p.head} y={staffY("treble", sys) - 14} width={p.w - p.head} height={STAFF_GAP + 8 * HALF + 28} className="score-hit" />
            {parts}
            {(["treble", "bass"] as Staff[]).map((staff) =>
              m.staves[staff].map((e, ei) => {
                const whole = !e.pitches.length && e.dur === m.length;
                const x = whole ? bodyX + bodyW / 2 : xAt(e.at);
                const next = m.staves[staff][ei + 1];
                const nextX = next ? xAt(next.at) : right + 8;
                return e.pitches.length ? (
                  <Chord key={staff + ei} x={x} staff={staff} sys={sys} e={e} acc={acc[pi][staff][ei]} fifths={score.fifths} division={score.division} nextX={nextX} />
                ) : (
                  <Rest key={staff + ei} x={x} staff={staff} sys={sys} e={e} measure={m} />
                );
              }),
            )}
            <line x1={right} x2={right} y1={staffY("treble", sys)} y2={staffY("bass", sys) + 8 * HALF} className={pi === placed.length - 1 ? "score-bar score-final" : "score-bar"} />
          </g>
        );
      })}
    </svg>
  );
}

const SPLITS = [48, 53, 55, 57, 59, 60, 62, 64, 65, 67];
const fileName = (name: string, ext: string) => (name.replace(/[^\p{L}\p{N} ._-]/gu, "_") || "score") + ext;

/** Shows the selected MIDI clip as a grand-staff score, with MusicXML export and printing. */
export function ScoreView({ api }: { api: ScoreViewApi }) {
  const { session: s, track: t, clip: c } = api;
  const [keyChoice, setKeyChoice] = useState<"auto" | number>("auto");
  const [division, setDivision] = useState(4);
  const [split, setSplit] = useState(60);
  const [width, setWidth] = useState(900);
  const box = useRef<HTMLDivElement>(null);
  const midi = c && isMidi(c) && t?.kind === "midi" ? c : undefined;

  const score = useMemo(() => {
    if (!midi || !t) return null;
    // The score shows what the clip plays: its notes, step pattern and the track's MIDI effects.
    const played = playedClipNotes(s, t, midi);
    const flat: Clip = { ...midi, offset: 0, notes: played, pattern: undefined, gain: 1, envelope: undefined };
    const fifths = keyChoice === "auto" ? guessKey(played) : keyChoice;
    return clipScore(flat, s, { division, fifths, split, title: midi.name });
  }, [midi, t, s, keyChoice, division, split]);

  const cursorBar = useMemo(() => {
    if (!score) return -1;
    let bar = -1;
    for (const m of score.measures) if (barTime(s, m.bar) <= api.cursor + 1e-9) bar = m.bar;
    return bar;
  }, [score, s, api.cursor]);

  if (!midi || !score) {
    return (
      <section className="seq-panel score-panel" aria-label={tl("Score")}>
        <p className="daw-hint">{tl("Select a MIDI clip to see it as a score. Notes from middle C up go on the treble staff, the rest on the bass staff.")}</p>
      </section>
    );
  }

  const svgText = () => {
    const el = box.current?.querySelector("svg.score-svg");
    if (!el) return "";
    const clone = el.cloneNode(true) as SVGSVGElement;
    const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
    style.textContent = PRINT_CSS;
    clone.insertBefore(style, clone.firstChild);
    return new XMLSerializer().serializeToString(clone);
  };

  function print() {
    const svg = svgText();
    const w = window.open("", "_blank");
    if (!w) return;
    const doc = w.document;
    doc.title = score!.title;
    const holder = doc.createElement("div");
    holder.innerHTML = svg;
    doc.body.style.margin = "0";
    doc.body.appendChild(holder);
    w.setTimeout(() => w.print(), 100);
  }

  return (
    <section className="seq-panel score-panel" aria-label={"Score · " + midi.name}>
      <header className="seq-bar">
        <b>{midi.name}</b>
        <small>{score.measures.length} bars</small>
        <label className="daw-field">
          <span>{tl("Key")}</span>
          <select aria-label={tl("Score key")} value={String(keyChoice)} onChange={(e) => setKeyChoice(e.currentTarget.value === "auto" ? "auto" : Number(e.currentTarget.value))}>
            <option value="auto">{tl("Auto (")}{KEYS.find((k) => k.fifths === score.fifths)?.name.split(" / ")[0]})</option>
            {KEYS.map((k) => (
              <option key={k.fifths} value={k.fifths}>{k.name}</option>
            ))}
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Shortest note")}</span>
          <select aria-label={tl("Score grid")} value={division} onChange={(e) => setDivision(Number(e.currentTarget.value))}>
            {SCORE_DIVISIONS.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Treble from")}</span>
          <select aria-label={tl("Staff split")} value={split} onChange={(e) => setSplit(Number(e.currentTarget.value))}>
            {SPLITS.map((p) => (
              <option key={p} value={p}>{noteName(p)}</option>
            ))}
          </select>
        </label>
        <label className="daw-field">
          <span>{tl("Width")}</span>
          <select aria-label={tl("Score width")} value={width} onChange={(e) => setWidth(Number(e.currentTarget.value))}>
            {[600, 900, 1200, 1600].map((w) => (
              <option key={w} value={w}>{w}px</option>
            ))}
          </select>
        </label>
        <span className="daw-edit-buttons">
          <button type="button" className="daw-button" title={tl("MusicXML opens in score editors and notation apps")} onClick={() => download(new Blob([scoreToMusicXml(score)], { type: "application/vnd.recordare.musicxml+xml" }), fileName(midi.name, ".musicxml"))}>
            {tl("Export MusicXML")}
          </button>
          <button type="button" className="daw-button" onClick={() => download(new Blob([svgText()], { type: "image/svg+xml" }), fileName(midi.name, ".svg"))}>
            {tl("Export SVG")}
          </button>
          <button type="button" className="daw-button" onClick={print}>
            {tl("Print")}
          </button>
        </span>
      </header>
      <div className="score-scroll" ref={box}>
        <ScoreSvg score={score} width={width} cursorBar={cursorBar} onBar={(bar) => api.seek(barTime(s, bar))} />
      </div>
      <p className="daw-hint">{tl("Click a bar to move the playhead there. The score follows the clip's notes, step pattern and MIDI effects; change the notes in the piano roll.")}</p>
    </section>
  );
}

/** Colours for the exported and printed score, which has no page theme. */
const PRINT_CSS = `
svg { background: #fff; }
text { fill: #000; font-family: "Bravura Text", "Noto Music", "Segoe UI Symbol", serif; }
.score-title { font-size: 15px; text-anchor: middle; font-family: serif; }
.score-number { font-size: 9px; }
.score-line, .score-bar { stroke: #000; stroke-width: 1; }
.score-final { stroke-width: 3; }
.score-stroke, .score-flag, .score-tie { stroke: #000; fill: none; stroke-width: 1.2; }
.score-clef { font-size: 34px; }
.score-clef-f { font-size: 26px; }
.score-acc { font-size: 13px; }
.score-time { font-size: 14px; font-weight: 700; text-anchor: middle; font-family: serif; }
ellipse, circle, rect { fill: #000; }
.score-open { fill: #fff; stroke: #000; stroke-width: 1.3; }
.score-hit { fill: transparent; }
`;
