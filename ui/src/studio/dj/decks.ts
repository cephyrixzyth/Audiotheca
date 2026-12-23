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

/** A crossfader for each pair of decks, at most. */
export const MAX_CROSSFADERS = MAX_DECKS / 2;
/** How many crossfaders a deck count can use: one, plus one per further pair of decks. */
export const maxCrossfaders = (decks: number) => Math.max(1, Math.min(MAX_CROSSFADERS, Math.floor(clampCount(decks) / 2)));
const clampCount = (decks: number) => Math.max(MIN_DECKS, Math.min(MAX_DECKS, Math.round(decks) || MIN_DECKS));
export const clampCrossfaders = (count: number, decks: number) =>
  Number.isFinite(count) ? Math.max(1, Math.min(maxCrossfaders(decks), Math.round(count))) : 1;
/** Stage blocks: `crossfader` for the first, then `crossfader:2` and on. */
export const crossfaderItem = (index: number) => index ? `crossfader:${index + 1}` : "crossfader";
export const crossfaderItems = (count: number) => Array.from({ length: Math.max(1, count) }, (_, index) => crossfaderItem(index));
/** The crossfader a stage block stands for, or -1 when the block is something else. */
export const crossfaderIndex = (item: string) =>
  item === "crossfader" ? 0 : /^crossfader:[2-9]$/.test(item) ? Number(item.slice(11)) - 1 : -1;
/** Decks pair up in order: A and B on the first crossfader, C and D on the second, and round again. */
export const defaultFader = (id: DeckId, count: number) => Math.floor(DECK_SLOTS.indexOf(id) / 2) % Math.max(1, count);

/** Reads each deck's crossfader, falling back to its pair's when the saved one is missing or out of range. */
export function readFaders(value: unknown, count: number): Record<DeckId, number> {
  const saved = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return perDeck((id) => {
    const fader = saved[id];
    return typeof fader === "number" && Number.isInteger(fader) && fader >= 0 && fader < count ? fader : defaultFader(id, count);
  });
}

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

/**
 * The decks either side of a crossfader for the phase meter: the first on the
 * left and the first on the right of the lowest crossfader that has both.
 */
export function phasePair(visible: readonly DeckId[], sides: Record<DeckId, CrossfaderSide>, faders?: Record<DeckId, number>): [DeckId, DeckId] | null {
  const used = [...new Set(visible.map((id) => faders?.[id] ?? 0))].sort((a, b) => a - b);
  for (const fader of used) {
    const on = visible.filter((id) => (faders?.[id] ?? 0) === fader);
    const left = on.find((id) => sides[id] === "left");
    const right = on.find((id) => sides[id] === "right");
    if (left && right) return [left, right];
  }
  return visible.length >= 2 ? [visible[0], visible[1]] : null;
}
