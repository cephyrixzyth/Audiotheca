import type { CueSlot, DjControlCommand } from "./controls";
import { DECK_SLOTS, type DeckId } from "./decks";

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

/** What a deck key does to the deck on its side of the keyboard. */
type DeckKey = { side: 0 | 1; type: "toggle-play" | "transport-cue" | "toggle-loop" } | { side: 0 | 1; type: "hot-cue"; slot: 1 | 2 | 3 | 4 };

/** Single-key deck shortcuts: the left deck of the pair on the left of the keyboard, the right deck on the right. */
export const DJ_KEYS: Record<string, DeckKey> = {
  q: { side: 0, type: "toggle-play" },
  w: { side: 0, type: "transport-cue" },
  e: { side: 0, type: "toggle-loop" },
  "1": { side: 0, type: "hot-cue", slot: 1 },
  "2": { side: 0, type: "hot-cue", slot: 2 },
  "3": { side: 0, type: "hot-cue", slot: 3 },
  "4": { side: 0, type: "hot-cue", slot: 4 },
  p: { side: 1, type: "toggle-play" },
  o: { side: 1, type: "transport-cue" },
  i: { side: 1, type: "toggle-loop" },
  "7": { side: 1, type: "hot-cue", slot: 1 },
  "8": { side: 1, type: "hot-cue", slot: 2 },
  "9": { side: 1, type: "hot-cue", slot: 3 },
  "0": { side: 1, type: "hot-cue", slot: 4 },
};

/** The keys that point the deck keys at a pair of decks: Z for A and B, X for C and D, and on. */
export const DJ_PAIR_KEYS = ["z", "x", "c", "v"] as const;
/** How many pairs a deck count has; a last deck without a partner still gets one. */
export const keyPairs = (decks: number) => Math.max(1, Math.min(DJ_PAIR_KEYS.length, Math.ceil(decks / 2)));
/** The pair the deck keys play: the chosen one, or the last when the deck count has shrunk below it. */
export const clampKeyPair = (pair: number, decks: number) => Math.max(0, Math.min(keyPairs(decks) - 1, pair));
/** The decks of a pair, left then right; the right one is missing when the deck count is odd. */
export const keyPairDecks = (pair: number, decks: number): DeckId[] => DECK_SLOTS.slice(pair * 2, Math.min(pair * 2 + 2, decks));

export type DjShortcut = DjControlCommand | { type: "key-pair"; pair: number };

/**
 * The command for a key press, or null when it belongs to a text field or carries a modifier.
 * Deck keys play the given pair of decks; with more than two decks, the pair keys choose the pair.
 * Shift with a hot cue digit plays cues 5 to 8.
 */
export function shortcutFor(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "target">
  & Partial<Pick<KeyboardEvent, "shiftKey" | "code">>, pair = 0, decks = 2): DjShortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return null;
  const target = event.target as HTMLElement | null;
  if (target && typeof target.closest === "function"
    && target.closest("input:not([type=range]):not([type=checkbox]):not([type=file]), textarea, select, [contenteditable=''], [contenteditable=true]")) return null;
  // Shift turns a digit into a symbol on most layouts, so read the physical key for cues 5 to 8.
  const digit = event.shiftKey && /^Digit\d$/.test(event.code ?? "") ? event.code!.slice(5) : null;
  const key = digit ?? event.key.toLowerCase();
  const chosen = DJ_PAIR_KEYS.indexOf(key as typeof DJ_PAIR_KEYS[number]);
  if (chosen >= 0) return decks > 2 && chosen < keyPairs(decks) ? { type: "key-pair", pair: chosen } : null;
  const bound = DJ_KEYS[key];
  const deck = bound && keyPairDecks(clampKeyPair(pair, decks), decks)[bound.side];
  if (!deck) return null;
  if (bound.type === "hot-cue") return { type: "hot-cue", deck, slot: (bound.slot + (digit ? 4 : 0)) as CueSlot };
  return digit ? null : { type: bound.type, deck };
}
