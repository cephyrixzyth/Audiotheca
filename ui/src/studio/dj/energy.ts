/**
 * Energy level and phrase analysis for DJ tracks, from the three-band peak
 * envelope the deck already computes for its waveform. Pure functions.
 *
 * Energy is a 1 to 10 score from loudness, onset density and brightness.
 * Phrases split the track into 8-bar blocks on its beat grid, merged into
 * labelled sections: intro, verse, build, drop, breakdown and outro.
 */
import type { BandPeaks } from "./bands";

export type PhraseLabel = "intro" | "verse" | "build" | "drop" | "breakdown" | "outro";
export type Phrase = { start: number; end: number; label: PhraseLabel; energy: number; bars: number };

export const PHRASE_LABELS: Record<PhraseLabel, string> = {
  intro: "Intro", verse: "Verse", build: "Build", drop: "Drop", breakdown: "Breakdown", outro: "Outro",
};

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

type Window = { level: number; low: number; onsets: number; bright: number };

/** Mean level, low-band share, onsets per second and brightness of bins [from, to). */
function measure(bands: BandPeaks, from: number, to: number): Window {
  const start = Math.max(0, Math.floor(from));
  const end = Math.min(bands.low.length, Math.ceil(to));
  if (end <= start) return { level: 0, low: 0, onsets: 0, bright: 0 };
  let sum = 0, low = 0, high = 0, onsets = 0;
  let previous = bands.mid[start] + bands.high[start];
  let threshold = 0;
  for (let i = start; i < end; i++) {
    const total = bands.low[i] + bands.mid[i] + bands.high[i];
    sum += total;
    low += bands.low[i];
    high += bands.high[i];
    const flux = bands.mid[i] + bands.high[i] + bands.low[i] * 0.5;
    const rise = flux - previous;
    previous = flux;
    // A rise well above the recent average counts as one onset.
    threshold = threshold * 0.95 + Math.abs(rise) * 0.05;
    if (rise > 0.05 && rise > threshold * 3) {
      onsets++;
      threshold = Math.max(threshold, rise);
    }
  }
  const seconds = (end - start) / (bands.rate || 1);
  return { level: sum / (end - start), low: sum ? low / sum : 0, onsets: onsets / (seconds || 1), bright: sum ? high / sum : 0 };
}

const score = (window: Window) => {
  const loud = clamp01((20 * Math.log10(Math.max(window.level, 1e-6)) + 30) / 24);
  const density = clamp01(window.onsets / 8);
  const bright = clamp01(window.bright / 0.35);
  return loud * 0.5 + density * 0.3 + bright * 0.2;
};

const level = (value: number) => Math.max(1, Math.min(10, 1 + Math.round(9 * clamp01(value))));

/** A 1 to 10 energy level for the whole track, from its middle 80 %, or null for silence. */
export function energyLevel(bands: BandPeaks): number | null {
  const bins = bands.low.length;
  if (!bins) return null;
  const window = measure(bands, bins * 0.1, bins * 0.9 || bins);
  if (window.level < 1e-4) return null;
  return level(score(window));
}

/**
 * Splits a gridded track into phrases of `barsPerPhrase` bars (4 beats a bar),
 * then names each from its energy against the rest of the track.
 */
export function detectPhrases(bands: BandPeaks, duration: number, bpm: number | null, firstBeat: number | null, barsPerPhrase = 8): Phrase[] {
  if (!bpm || bpm <= 0 || !duration || !bands.low.length) return [];
  const bar = 240 / bpm;
  const phrase = bar * barsPerPhrase;
  const origin = Math.max(0, firstBeat ?? 0) % phrase;
  const blocks: { start: number; end: number; window: Window }[] = [];
  const toBin = (seconds: number) => seconds * bands.rate;
  if (origin > bar / 2) blocks.push({ start: 0, end: origin, window: measure(bands, 0, toBin(origin)) });
  for (let start = origin > bar / 2 ? origin : 0; start < duration - bar / 2; start += phrase) {
    const end = Math.min(duration, start + phrase);
    blocks.push({ start, end, window: measure(bands, toBin(start), toBin(end)) });
  }
  if (!blocks.length) return [];
  const scores = blocks.map((block) => score(block.window));
  const lows = blocks.map((block) => block.window.low);
  const peak = Math.max(...scores) || 1;
  const lowMean = lows.reduce((sum, value) => sum + value, 0) / lows.length;
  const relative = scores.map((value) => value / peak);
  const high = (i: number) => relative[i] >= 0.82 && lows[i] >= lowMean * 0.8;
  const firstHigh = relative.findIndex((_, i) => high(i));
  const lastHigh = relative.length - 1 - [...relative].reverse().findIndex((_, i) => high(relative.length - 1 - i));
  const labels: PhraseLabel[] = relative.map((value, i) => {
    if (firstHigh < 0) return i === 0 ? "intro" : i === relative.length - 1 && relative.length > 2 ? "outro" : "verse";
    if (i < firstHigh) return i === firstHigh - 1 && value > relative[Math.max(0, i - 1)] * 1.05 && i > 0 ? "build" : "intro";
    if (i > lastHigh) return "outro";
    if (high(i)) return "drop";
    if (lows[i] < lowMean * 0.8 || value < 0.6) return high(i + 1) && value > relative[i - 1] ? "build" : "breakdown";
    return high(i + 1) && value > relative[i - 1] * 1.05 ? "build" : "verse";
  });
  const merged: Phrase[] = [];
  blocks.forEach((block, i) => {
    const bars = Math.max(1, Math.round((block.end - block.start) / bar));
    const last = merged[merged.length - 1];
    const energy = level(scores[i]);
    if (last && last.label === labels[i]) {
      last.energy = Math.round((last.energy * last.bars + energy * bars) / (last.bars + bars));
      last.end = block.end;
      last.bars += bars;
    } else merged.push({ start: block.start, end: block.end, label: labels[i], energy, bars });
  });
  return merged;
}

/** The phrase playing at `position`, if any. */
export const phraseAt = (phrases: readonly Phrase[], position: number) =>
  phrases.find((phrase) => position >= phrase.start && position < phrase.end) ?? null;

/** Where the outro starts (the last drop's end), for timing an automatic transition. */
export function outroStart(phrases: readonly Phrase[]): number | null {
  const outro = [...phrases].reverse().find((phrase) => phrase.label === "outro");
  return outro && outro.start > 0 ? outro.start : null;
}

/** Where the first full-energy section starts after the intro, for mixing in over an intro. */
export function introEnd(phrases: readonly Phrase[]): number | null {
  const first = phrases.find((phrase) => phrase.label !== "intro");
  return first && first.start > 0 ? first.start : null;
}
