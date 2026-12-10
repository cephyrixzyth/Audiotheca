import type { DjControlCommand } from "./controls";

/** Fraction of the way through the current beat, 0 up to 1. */
export function beatPhase(position: number, bpm: number, origin: number) {
  const beats = (position - origin) * bpm / 60;
  return beats - Math.floor(beats);
}

/** Bar and beat (both counted from 1) on a 4/4 grid, or null before the first downbeat. */
export function barBeat(position: number, bpm: number, origin: number) {
  const beats = Math.floor((position - origin) * bpm / 60 + 1e-6);
  if (beats < 0) return null;
  return { bar: Math.floor(beats / 4) + 1, beat: (beats % 4) + 1 };
}

/**
 * How far deck B's beats sit from deck A's, in beats from −0.5 to 0.5. Positive means B is
 * ahead. Null unless both decks have a beat grid.
 */
export function phaseOffset(a: { position: number; bpm: number | null; origin: number | null },
  b: { position: number; bpm: number | null; origin: number | null }) {
  if (!a.bpm || !b.bpm || a.origin === null || b.origin === null) return null;
  const offset = beatPhase(b.position, b.bpm, b.origin) - beatPhase(a.position, a.bpm, a.origin);
  return offset - Math.round(offset);
}

/** Single-key deck shortcuts: Deck A on the left of the keyboard, Deck B on the right. */
export const DJ_KEYS: Record<string, DjControlCommand> = {
  q: { type: "toggle-play", deck: "A" },
  w: { type: "transport-cue", deck: "A" },
  e: { type: "toggle-loop", deck: "A" },
  "1": { type: "hot-cue", deck: "A", slot: 1 },
  "2": { type: "hot-cue", deck: "A", slot: 2 },
  "3": { type: "hot-cue", deck: "A", slot: 3 },
  "4": { type: "hot-cue", deck: "A", slot: 4 },
  p: { type: "toggle-play", deck: "B" },
  o: { type: "transport-cue", deck: "B" },
  i: { type: "toggle-loop", deck: "B" },
  "7": { type: "hot-cue", deck: "B", slot: 1 },
  "8": { type: "hot-cue", deck: "B", slot: 2 },
  "9": { type: "hot-cue", deck: "B", slot: 3 },
  "0": { type: "hot-cue", deck: "B", slot: 4 },
};

/** The command for a key press, or null when it belongs to a text field or carries a modifier. */
export function shortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "target">) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return null;
  const target = event.target as HTMLElement | null;
  if (target && typeof target.closest === "function"
    && target.closest("input:not([type=range]):not([type=checkbox]):not([type=file]), textarea, select, [contenteditable=''], [contenteditable=true]")) return null;
  return DJ_KEYS[event.key.toLowerCase()] ?? null;
}
