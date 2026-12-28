/**
 * Next-track suggestions: ranks analysed tracks against what is playing by
 * key (Camelot wheel moves), tempo and energy. Pure functions.
 */
import { camelot, camelotName, type MusicalKey } from "./key";

export type KeyMove = { id: string; label: string; score: number };

/** How two keys relate on the Camelot wheel, or null when they clash. */
export function keyMove(from: MusicalKey, to: MusicalKey): KeyMove | null {
  const a = camelot(from);
  const b = camelot(to);
  const step = (b.number - a.number + 12) % 12;
  if (a.letter === b.letter) {
    if (step === 0) return { id: "same", label: "Same key", score: 1 };
    if (step === 1) return { id: "up", label: "One step up", score: 0.92 };
    if (step === 11) return { id: "down", label: "One step down", score: 0.9 };
    if (step === 2) return { id: "boost", label: "Energy boost (+2)", score: 0.62 };
    if (step === 7) return { id: "semitone", label: "Up a semitone (+7)", score: 0.55 };
    if (step === 10) return { id: "drop", label: "Two steps down", score: 0.45 };
    return null;
  }
  if (step === 0) return { id: "relative", label: a.letter === "A" ? "Relative major" : "Relative minor", score: 0.86 };
  // A to B one step up, or B to A one step down: the diagonal moves.
  if ((a.letter === "A" && step === 1) || (a.letter === "B" && step === 11)) return { id: "diagonal", label: "Diagonal mood change", score: 0.6 };
  return null;
}

export type SuggestMode = "best" | "harmonic" | "tempo" | "raise" | "lower" | "mashup";
export const SUGGEST_MODES: { id: SuggestMode; label: string; hint: string }[] = [
  { id: "best", label: "Best match", hint: "Compatible key, close tempo and similar energy" },
  { id: "harmonic", label: "Harmonic", hint: "Key first; any tempo within range" },
  { id: "tempo", label: "Tempo", hint: "Closest tempo, any key" },
  { id: "raise", label: "Raise energy", hint: "Compatible tracks one or two energy levels up" },
  { id: "lower", label: "Cool down", hint: "Compatible tracks one or two energy levels down" },
  { id: "mashup", label: "Mashup", hint: "Same or relative key and nearly the same tempo, to layer on top" },
];

export type Candidate = { key: string; name: string; bpm?: number | null; musicalKey?: MusicalKey | null; energy?: number | null; path?: string; plays?: number };
export type Playing = { bpm: number | null; musicalKey: MusicalKey | null; energy: number | null };
export type Suggestion = { track: Candidate; score: number; reasons: string[]; tempoRatio: number };

export type SuggestOptions = {
  mode: SuggestMode;
  /** Largest tempo change allowed, as a fraction (0.06 is ±6 %). */
  range: number;
  /** Allow half and double time matches. */
  halfDouble: boolean;
  /** Track keys to leave out, such as those already played in this set or loaded. */
  exclude: ReadonlySet<string>;
  limit: number;
};

export const DEFAULT_SUGGEST: SuggestOptions = { mode: "best", range: 0.08, halfDouble: true, exclude: new Set(), limit: 25 };

/** The tempo change needed (1 is none), trying half and double time when allowed. */
export function tempoRatio(from: number, to: number, halfDouble: boolean) {
  const ratios = halfDouble ? [from / to, from / (to * 2), from / (to / 2)] : [from / to];
  return ratios.reduce((best, ratio) => Math.abs(Math.log(ratio)) < Math.abs(Math.log(best)) ? ratio : best);
}

export function suggest(playing: Playing, candidates: readonly Candidate[], options: Partial<SuggestOptions> = {}): Suggestion[] {
  const settings = { ...DEFAULT_SUGGEST, ...options };
  const { mode } = settings;
  const range = mode === "mashup" ? Math.min(settings.range, 0.03) : settings.range;
  const results: Suggestion[] = [];
  for (const track of candidates) {
    if (settings.exclude.has(track.key)) continue;
    const reasons: string[] = [];
    let keyScore = 0.5;
    if (playing.musicalKey && track.musicalKey) {
      const move = keyMove(playing.musicalKey, track.musicalKey);
      if (!move) {
        if (mode !== "tempo") continue;
        keyScore = 0;
      } else {
        if (mode === "mashup" && !["same", "relative"].includes(move.id)) continue;
        keyScore = move.score;
        reasons.push(`${camelotName(track.musicalKey)} · ${move.label}`);
      }
    } else if (mode === "harmonic" || mode === "mashup") continue;

    let tempoScore = 0.5;
    let ratio = 1;
    if (playing.bpm && track.bpm) {
      ratio = tempoRatio(playing.bpm, track.bpm, settings.halfDouble);
      const change = Math.abs(ratio - 1);
      if (change > range) continue;
      tempoScore = 1 - change / (range || 1);
      const shown = Math.round(track.bpm * 10) / 10;
      reasons.push(change < 0.005 ? `${shown} BPM, no change` : `${shown} BPM, ${ratio > 1 ? "+" : "−"}${(change * 100).toFixed(1)} %`);
    } else if (mode === "tempo" || mode === "mashup") continue;

    let energyScore = 0.5;
    if (playing.energy && track.energy) {
      const delta = track.energy - playing.energy;
      if (mode === "raise") {
        if (delta < 1) continue;
        energyScore = delta <= 2 ? 1 : 0.5;
      } else if (mode === "lower") {
        if (delta > -1) continue;
        energyScore = delta >= -2 ? 1 : 0.5;
      } else energyScore = 1 - Math.min(1, Math.abs(delta) / 4);
      reasons.push(`Energy ${track.energy}${delta ? ` (${delta > 0 ? "+" : ""}${delta})` : ""}`);
    } else if (mode === "raise" || mode === "lower") continue;

    const weights = mode === "harmonic" ? [0.7, 0.2, 0.1]
      : mode === "tempo" ? [0.15, 0.75, 0.1]
      : mode === "raise" || mode === "lower" ? [0.35, 0.25, 0.4]
      : mode === "mashup" ? [0.5, 0.5, 0]
      : [0.45, 0.35, 0.2];
    const score = keyScore * weights[0] + tempoScore * weights[1] + energyScore * weights[2];
    results.push({ track, score, reasons, tempoRatio: ratio });
  }
  return results.sort((a, b) => b.score - a.score || (a.track.plays ?? 0) - (b.track.plays ?? 0) || a.track.name.localeCompare(b.track.name))
    .slice(0, settings.limit);
}
