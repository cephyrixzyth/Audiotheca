import { layoutFrom, normalizeLayout, type SurfaceLayout } from "../surfaceLayout";
import { clampDeckCount, DEFAULT_DECKS, decksFor, readSides, type CrossfaderSide, type DeckId } from "./decks";

/** Blocks on the DJ stage: each deck, each channel strip, the master section and the crossfader. */
export const deckItem = (id: DeckId) => `deck:${id}`;
export const stripItem = (id: DeckId) => `strip:${id}`;
export const djItems = (decks: readonly DeckId[]) => [...decks.map(deckItem), ...decks.map(stripItem), "master", "crossfader"];

export const MIXER_GROUP = "DJ mixer";
const mixer = (decks: readonly DeckId[]) => [...decks.map(stripItem), "master", "crossfader"];
const half = (decks: readonly DeckId[]) => Math.ceil(decks.length / 2);

/** Built-in arrangements. Each surface style starts from the one with its id. */
export const DJ_ARRANGEMENTS: { id: string; name: string; build: (decks: readonly DeckId[], sides: Record<DeckId, CrossfaderSide>) => SurfaceLayout }[] = [
  {
    id: "dual-decks",
    name: "Decks above the mixer",
    build: (decks) => layoutFrom([decks.map((id) => [deckItem(id)]), [mixer(decks)]], { [decks.length]: MIXER_GROUP }),
  },
  {
    id: "club-mixer",
    name: "Mixer between the decks",
    build: (decks, sides) => {
      const left = decks.filter((id) => sides[id] !== "right");
      const right = decks.filter((id) => sides[id] === "right");
      const groups = [left.map(deckItem), mixer(decks), right.map(deckItem)].filter((group) => group.length);
      const at = groups.findIndex((group) => group.includes("master"));
      return layoutFrom([groups], { [at]: MIXER_GROUP });
    },
  },
  {
    id: "performance-pads",
    name: "Mixer on top",
    build: (decks) => layoutFrom([[mixer(decks)], ...decks.map((id) => [[deckItem(id)]])], { 0: MIXER_GROUP }),
  },
  {
    id: "decks-around",
    name: "Decks above and below the mixer",
    build: (decks) => {
      const top = decks.slice(0, half(decks));
      const bottom = decks.slice(half(decks));
      return layoutFrom([top.map((id) => [deckItem(id)]), [mixer(decks)], ...(bottom.length ? [bottom.map((id) => [deckItem(id)])] : [])],
        { [top.length]: MIXER_GROUP });
    },
  },
  {
    id: "deck-with-strip",
    name: "Each deck beside its channel",
    build: (decks) => layoutFrom([
      ...Array.from({ length: half(decks) }, (_, row) => decks.slice(row * 2, row * 2 + 2).map((id) => [deckItem(id), stripItem(id)])),
      [["master", "crossfader"]],
    ]),
  },
];

export const arrangement = (id: string) => DJ_ARRANGEMENTS.find((preset) => preset.id === id) ?? DJ_ARRANGEMENTS[0];

export type SavedDjLayout = { name: string; decks: number; layout: SurfaceLayout };
export type DjSetup = {
  decks: number;
  sides: Record<DeckId, CrossfaderSide>;
  layout: SurfaceLayout;
  saved: SavedDjLayout[];
};

export const DJ_SETUP_KEY = "audiotheca.dj.setup.v1";
const MAX_SAVED = 24;

export function readDjSetup(raw: string | null, surface: string): DjSetup {
  let value: Partial<DjSetup> = {};
  try {
    value = raw ? JSON.parse(raw) ?? {} : {};
  } catch {
    value = {};
  }
  const decks = clampDeckCount(typeof value.decks === "number" ? value.decks : DEFAULT_DECKS);
  const sides = readSides(value.sides);
  const items = djItems(decksFor(decks));
  const layout = value.layout ? normalizeLayout(value.layout, items) : arrangement(surface).build(decksFor(decks), sides);
  const saved = (Array.isArray(value.saved) ? value.saved : []).slice(0, MAX_SAVED).flatMap((entry): SavedDjLayout[] => {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim() || !entry.layout) return [];
    const count = clampDeckCount(Number(entry.decks));
    return [{ name: entry.name.trim().slice(0, 40), decks: count, layout: normalizeLayout(entry.layout, djItems(decksFor(count))) }];
  });
  return { decks, sides, layout, saved };
}

/** Saves a layout under `name`, replacing one with the same name. */
export function saveDjLayout(setup: DjSetup, name: string): DjSetup {
  const clean = name.trim().slice(0, 40);
  if (!clean) return setup;
  const entry = { name: clean, decks: setup.decks, layout: setup.layout };
  const rest = setup.saved.filter((saved) => saved.name.toLowerCase() !== clean.toLowerCase());
  return { ...setup, saved: [...rest, entry].slice(-MAX_SAVED) };
}

/** Changes the deck count, keeping the arrangement and placing new decks and strips where they fit. */
export function withDeckCount(setup: DjSetup, count: number): DjSetup {
  const decks = clampDeckCount(count);
  if (decks === setup.decks) return setup;
  const visible = decksFor(decks);
  let layout = normalizeLayout(setup.layout, djItems(visible));
  // New strips join the group holding the other strips; new decks join the row of the last deck.
  const fresh = visible.slice(setup.decks);
  if (fresh.length) layout = placeNew(layout, fresh);
  return { ...setup, decks, layout };
}

function placeNew(layout: SurfaceLayout, fresh: readonly DeckId[]): SurfaceLayout {
  const rows = layout.rows.map((row) => ({ ...row, groups: row.groups.map((group) => ({ ...group, items: [...group.items] })) }));
  const take = (item: string) => {
    for (const row of rows) {
      for (const group of row.groups) {
        const index = group.items.indexOf(item);
        if (index >= 0) group.items.splice(index, 1);
      }
    }
  };
  const lastStrip = (previous: string) => {
    for (const row of rows) for (const group of row.groups) if (group.items.includes(previous)) return group;
    return null;
  };
  for (const id of fresh) {
    const index = "ABCDEFGH".indexOf(id);
    const before = "ABCDEFGH"[index - 1] as DeckId | undefined;
    if (!before) continue;
    const stripGroup = lastStrip(stripItem(before));
    if (stripGroup) {
      take(stripItem(id));
      stripGroup.items.splice(stripGroup.items.indexOf(stripItem(before)) + 1, 0, stripItem(id));
    }
    const deckGroup = lastStrip(deckItem(before));
    const deckRow = rows.find((row) => deckGroup && row.groups.includes(deckGroup));
    if (deckGroup && deckRow) {
      take(deckItem(id));
      if (deckGroup.items.length > 1) deckGroup.items.splice(deckGroup.items.indexOf(deckItem(before)) + 1, 0, deckItem(id));
      else deckRow.groups.splice(deckRow.groups.indexOf(deckGroup) + 1, 0, { id: `${deckGroup.id}-${id}`, items: [deckItem(id)] });
    }
  }
  return normalizeLayout({ rows }, rows.flatMap((row) => row.groups.flatMap((group) => group.items)));
}
