import { crossfadeGains } from "./math";

/** Every deck slot DJ mode can show, in order. */
export const DECK_SLOTS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type DeckId = typeof DECK_SLOTS[number];
export const MIN_DECKS = 1;
export const MAX_DECKS = DECK_SLOTS.length;
export const DEFAULT_DECKS = 2;

/** Which side of the crossfader a channel is on; "thru" skips the crossfader. */
export type CrossfaderSide = "left" | "right" | "thru";
export const CROSSFADER_SIDES: readonly { id: CrossfaderSide; label: string; short: string }[] = [
  { id: "left", label: "Crossfader left", short: "L" },
  { id: "thru", label: "Not on the crossfader", short: "Thru" },
  { id: "right", label: "Crossfader right", short: "R" },
];

export const isDeckId = (value: unknown): value is DeckId => DECK_SLOTS.includes(value as DeckId);
export const clampDeckCount = (count: number) =>
  Number.isFinite(count) ? Math.max(MIN_DECKS, Math.min(MAX_DECKS, Math.round(count))) : DEFAULT_DECKS;
/** The decks shown for a deck count: A, B, C… */
export const decksFor = (count: number): DeckId[] => DECK_SLOTS.slice(0, clampDeckCount(count));

/** A, C, E and G start on the left; B, D, F and H on the right. */
export const defaultSide = (id: DeckId): CrossfaderSide => DECK_SLOTS.indexOf(id) % 2 ? "right" : "left";

/** One record entry per deck slot. */
export const perDeck = <T,>(make: (id: DeckId) => T) =>
  Object.fromEntries(DECK_SLOTS.map((id) => [id, make(id)])) as Record<DeckId, T>;

/** The gain the crossfader applies to a channel on `side`. */
export function crossfaderGain(side: CrossfaderSide, position: number, sharp = false) {
  if (side === "thru") return 1;
  const [left, right] = crossfadeGains(position, sharp);
  return side === "left" ? left : right;
}

/** Reads saved sides, falling back to the default side for each deck. */
export function readSides(value: unknown): Record<DeckId, CrossfaderSide> {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return perDeck((id) => {
    const side = saved[id];
    return side === "left" || side === "right" || side === "thru" ? side : defaultSide(id);
  });
}

/**
 * The deck another deck syncs to: a playing deck with a tempo, then any loaded
 * deck with a tempo, preferring the opposite crossfader side.
 */
export function syncPartner<T extends { bpm: number | null; track: unknown }>(
  id: DeckId,
  visible: readonly DeckId[],
  decks: Record<DeckId, T>,
  playing: (id: DeckId) => boolean,
  sides: Record<DeckId, CrossfaderSide>,
): DeckId | null {
  const others = visible.filter((other) => other !== id && decks[other].track && decks[other].bpm);
  const opposite = (other: DeckId) => sides[other] !== sides[id] && sides[other] !== "thru";
  const rank = (other: DeckId) => (playing(other) ? 0 : 2) + (opposite(other) ? 0 : 1);
  return [...others].sort((a, b) => rank(a) - rank(b) || visible.indexOf(a) - visible.indexOf(b))[0] ?? null;
}

/** The decks either side of the crossfader for the phase meter: the first on the left and the first on the right. */
export function phasePair(visible: readonly DeckId[], sides: Record<DeckId, CrossfaderSide>): [DeckId, DeckId] | null {
  const left = visible.find((id) => sides[id] === "left");
  const right = visible.find((id) => sides[id] === "right");
  if (left && right) return [left, right];
  return visible.length >= 2 ? [visible[0], visible[1]] : null;
}
