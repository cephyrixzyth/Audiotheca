/**
 * Metronome sounds and patterns, and the input tuner. The click follows the
 * tempo map; each beat can be silent, normal or accented, and beats can be
 * split into 2, 3 or 4 softer subdivision clicks.
 */
import type { ClickSettings, ClickSound, Session } from "./model";
import { DEFAULT_CLICK, beatGrid, tempoSections } from "./model";
import { yinPitch } from "./audioToMidi";

export type ClickEvent = { time: number; /** 0 subdivision, 1 beat, 2 accent */ weight: 0 | 1 | 2 };

export const clickOf = (s: Pick<Session, "click">): ClickSettings => s.click ?? DEFAULT_CLICK;

/** Weight of a beat in the bar under a pattern (empty: beat 1 accented). */
export function beatWeight(pattern: number[], beat: number): 0 | 1 | 2 {
  if (!pattern.length) return beat === 0 ? 2 : 1;
  return (Math.round(pattern[beat % pattern.length]) as 0 | 1 | 2) ?? 1;
}

/** Click events in [from, to), following tempo and meter changes. */
export function clickEvents(s: Pick<Session, "tempo" | "meter" | "tempoMap" | "click">, from: number, to: number): ClickEvent[] {
  const c = clickOf(s);
  const out: ClickEvent[] = [];
  const sections = tempoSections(s);
  for (const g of beatGrid(s, from, to)) {
    const weight = beatWeight(c.pattern, g.beat);
    if (weight > 0) out.push({ time: g.time, weight });
    if (c.subdivision > 1) {
      const sec = [...sections].reverse().find((x) => x.time <= g.time + 1e-9) ?? sections[0];
      for (let k = 1; k < c.subdivision; k++) {
        const t = g.time + (sec.beat * k) / c.subdivision;
        if (t >= from && t < to) out.push({ time: t, weight: 0 });
      }
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Count-in events: `bars` bars before `at` in the tempo and meter there, as offsets in seconds from the first click. */
export function countInEvents(s: Pick<Session, "tempo" | "meter" | "tempoMap" | "click">, beat: number, meter: number, bars: number): ClickEvent[] {
  const c = clickOf(s);
  const out: ClickEvent[] = [];
  for (let i = 0; i < bars * meter; i++) out.push({ time: i * beat, weight: i % meter === 0 ? 2 : beatWeight(c.pattern, i % meter) || 1 });
  return out;
}

/** Schedules one click sound. */
export function playClick(ctx: BaseAudioContext, at: number, weight: 0 | 1 | 2, sound: ClickSound, level: number, dest: AudioNode): AudioScheduledSourceNode[] {
  const vol = level * (weight === 2 ? 0.7 : weight === 1 ? 0.45 : 0.22);
  if (vol <= 0) return [];
  const env = ctx.createGain();
  env.connect(dest);
  const nodes: AudioScheduledSourceNode[] = [];
  const tone = (freq: number, type: OscillatorType, decay: number, gain = 1) => {
    const osc = new OscillatorNode(ctx, { frequency: freq, type });
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol * gain, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    osc.connect(g).connect(env);
    osc.start(at);
    osc.stop(at + decay + 0.01);
    nodes.push(osc);
  };
  const noise = (decay: number, highpass: number, gain = 1) => {
    const len = Math.max(1, Math.ceil(ctx.sampleRate * (decay + 0.01)));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      d[i] = (seed / 0xffffffff) * 2 - 1;
    }
    const src = new AudioBufferSourceNode(ctx, { buffer: buf });
    const f = new BiquadFilterNode(ctx, { type: "highpass", frequency: highpass });
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol * gain, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    src.connect(f).connect(g).connect(env);
    src.start(at);
    nodes.push(src);
  };
  const hi = weight === 2;
  switch (sound) {
    case "beep":
      tone(hi ? 1760 : weight === 1 ? 1180 : 940, "triangle", 0.06);
      break;
    case "wood":
      tone(hi ? 1400 : 950, "sine", 0.05, 1.2);
      tone(hi ? 2900 : 2100, "sine", 0.02, 0.4);
      break;
    case "stick":
      noise(0.03, hi ? 2500 : 1800, 1.1);
      tone(hi ? 3200 : 2600, "square", 0.015, 0.15);
      break;
    case "cowbell":
      tone(hi ? 800 : 560, "square", 0.12, 0.5);
      tone(hi ? 1200 : 845, "square", 0.12, 0.35);
      break;
    case "hat":
      noise(hi ? 0.08 : 0.04, 7000);
      break;
    case "low":
      tone(hi ? 110 : 80, "sine", 0.12, 1.6);
      break;
  }
  nodes[nodes.length - 1].onended = () => env.disconnect();
  return nodes;
}

/* ---------------- Tuner ---------------- */

export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

export type TunerReading = { hz: number; note: string; octave: number; midi: number; cents: number };

/** The nearest note to a frequency and how far off it is, against an A4 reference. */
export function noteOf(hz: number, a4 = 440): TunerReading | null {
  if (!(hz > 0) || !Number.isFinite(hz)) return null;
  const exact = 69 + 12 * Math.log2(hz / a4);
  const midi = Math.round(exact);
  return { hz, midi, note: NOTE_NAMES[((midi % 12) + 12) % 12], octave: Math.floor(midi / 12) - 1, cents: Math.round((exact - midi) * 100) };
}

/** Pitch of a frame of input, or 0 when there is no clear pitch (too quiet or noisy). */
export function detectPitch(frame: Float32Array, rate: number): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  if (Math.sqrt(sum / Math.max(1, frame.length)) < 0.01) return 0;
  return yinPitch(frame, rate);
}

/** Strobe-style smoothing of readings so the needle does not jitter. */
export function smoothHz(previous: number, next: number, amount = 0.6) {
  if (!next) return previous * 0.9 > 20 ? previous : 0;
  if (!previous || Math.abs(12 * Math.log2(next / previous)) > 0.7) return next;
  return previous * amount + next * (1 - amount);
}

/** Common tunings, string by string from low to high, as MIDI notes. */
export const TUNINGS: { id: string; label: string; notes: number[] }[] = [
  { id: "chromatic", label: "Chromatic", notes: [] },
  { id: "guitar", label: "Guitar, standard", notes: [40, 45, 50, 55, 59, 64] },
  { id: "drop-d", label: "Guitar, drop D", notes: [38, 45, 50, 55, 59, 64] },
  { id: "dadgad", label: "Guitar, DADGAD", notes: [38, 45, 50, 55, 57, 62] },
  { id: "bass", label: "Bass, 4 string", notes: [28, 33, 38, 43] },
  { id: "bass5", label: "Bass, 5 string", notes: [23, 28, 33, 38, 43] },
  { id: "ukulele", label: "Ukulele", notes: [67, 60, 64, 69] },
  { id: "violin", label: "Violin", notes: [55, 62, 69, 76] },
  { id: "cello", label: "Cello", notes: [36, 43, 50, 57] },
];

/** For an instrument tuning, the string nearest to the pitch and the cents off it. */
export function nearestString(hz: number, notes: number[], a4 = 440) {
  if (!notes.length || !(hz > 0)) return null;
  const exact = 69 + 12 * Math.log2(hz / a4);
  let best = notes[0];
  for (const n of notes) if (Math.abs(n - exact) < Math.abs(best - exact)) best = n;
  return { string: notes.indexOf(best), midi: best, cents: Math.round((exact - best) * 100) };
}
