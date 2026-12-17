/**
 * A user-arranged control surface: rows stacked top to bottom, each a line of
 * groups, each group one or more items that move together. Used by the DJ
 * stage and the Studio mixer. Every operation is pure and returns a new layout.
 */

export type LayoutGroup = {
  id: string;
  name?: string;
  items: string[];
  /** Shows only the group's header. */
  collapsed?: boolean;
  /** Smaller controls (the Studio mixer shows fader, meter, mute and solo only). */
  compact?: boolean;
};
export type LayoutRow = { id: string; groups: LayoutGroup[] };
export type SurfaceLayout = { rows: LayoutRow[] };

/** Where an item or group goes: a row, and a position in it. */
export type RowSpot = { row: number; index: number };

export const MAX_LAYOUT_ROWS = 8;
const MAX_NAME = 40;

let counter = 0;
/** A short id, unique within a layout. */
export function layoutId(prefix: "r" | "g", taken: Set<string>) {
  let id: string;
  do id = `${prefix}${(++counter).toString(36)}${Math.random().toString(36).slice(2, 6)}`; while (taken.has(id));
  return id;
}

/** `g:item` for a lone block when free, so a layout rebuilt from the same items keeps the same ids. */
function itemGroupId(item: string, taken: Set<string>) {
  const id = "g:" + item;
  return taken.has(id) ? layoutId("g", taken) : id;
}

function ids(layout: SurfaceLayout) {
  const taken = new Set<string>();
  for (const row of layout.rows) {
    taken.add(row.id);
    for (const group of row.groups) taken.add(group.id);
  }
  return taken;
}

/** One row with each item as its own block. */
export function simpleLayout(items: readonly string[]): SurfaceLayout {
  const taken = new Set<string>(["r:0"]);
  const row: LayoutRow = { id: "r:0", groups: [] };
  for (const item of items) {
    const id = itemGroupId(item, taken);
    taken.add(id);
    row.groups.push({ id, items: [item] });
  }
  return { rows: [row] };
}

/** Builds a layout from rows of groups of items, e.g. `[[["deck:A"], ["strip:A", "strip:B"]], [["crossfader"]]]`. */
export function layoutFrom(rows: readonly (readonly (readonly string[])[])[], names: Record<number, string> = {}): SurfaceLayout {
  const taken = new Set<string>();
  let n = 0;
  return {
    rows: rows.map((groups) => {
      const rowId = layoutId("r", taken);
      taken.add(rowId);
      return {
        id: rowId,
        groups: groups.map((items) => {
          const id = layoutId("g", taken);
          taken.add(id);
          const name = names[n++];
          return { id, items: [...items], ...(name ? { name } : {}) };
        }),
      };
    }),
  };
}

/**
 * Reads a layout from storage or a file, keeping only `items` that exist,
 * each once. Items not placed yet are added to the last row as lone blocks.
 */
export function normalizeLayout(value: unknown, items: readonly string[]): SurfaceLayout {
  const known = new Set(items);
  const placed = new Set<string>();
  const taken = new Set<string>();
  const rows: LayoutRow[] = [];
  const rawRows = value && typeof value === "object" && Array.isArray((value as SurfaceLayout).rows) ? (value as SurfaceLayout).rows : [];
  for (const rawRow of rawRows.slice(0, MAX_LAYOUT_ROWS)) {
    if (!rawRow || typeof rawRow !== "object" || !Array.isArray(rawRow.groups)) continue;
    const groups: LayoutGroup[] = [];
    for (const raw of rawRow.groups) {
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) continue;
      const kept = raw.items.filter((item: unknown): item is string =>
        typeof item === "string" && known.has(item) && !placed.has(item) && (placed.add(item), true));
      if (!kept.length) continue;
      const id = typeof raw.id === "string" && raw.id && !taken.has(raw.id) ? raw.id : layoutId("g", taken);
      taken.add(id);
      const group: LayoutGroup = { id, items: kept };
      const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_NAME) : "";
      if (name) group.name = name;
      if (raw.collapsed === true) group.collapsed = true;
      if (raw.compact === true) group.compact = true;
      groups.push(group);
    }
    if (!groups.length) continue;
    const id = typeof rawRow.id === "string" && rawRow.id && !taken.has(rawRow.id) ? rawRow.id : layoutId("r", taken);
    taken.add(id);
    rows.push({ id, groups });
  }
  const missing = items.filter((item) => !placed.has(item));
  if (missing.length) {
    if (!rows.length) {
      const id = taken.has("r:0") ? layoutId("r", taken) : "r:0";
      taken.add(id);
      rows.push({ id, groups: [] });
    }
    const last = rows[rows.length - 1];
    for (const item of missing) {
      const id = itemGroupId(item, taken);
      taken.add(id);
      last.groups.push({ id, items: [item] });
    }
  }
  return { rows };
}

/** Drops empty groups and rows. */
function tidy(layout: SurfaceLayout): SurfaceLayout {
  return {
    rows: layout.rows
      .map((row) => ({ ...row, groups: row.groups.filter((group) => group.items.length) }))
      .filter((row) => row.groups.length),
  };
}

export function findItem(layout: SurfaceLayout, item: string) {
  for (const [row, r] of layout.rows.entries()) {
    for (const [group, g] of r.groups.entries()) {
      const index = g.items.indexOf(item);
      if (index >= 0) return { row, group, index };
    }
  }
  return null;
}

export function findGroup(layout: SurfaceLayout, groupId: string) {
  for (const [row, r] of layout.rows.entries()) {
    const group = r.groups.findIndex((g) => g.id === groupId);
    if (group >= 0) return { row, group };
  }
  return null;
}

const clone = (layout: SurfaceLayout): SurfaceLayout => ({
  rows: layout.rows.map((row) => ({ ...row, groups: row.groups.map((group) => ({ ...group, items: [...group.items] })) })),
});

/** Adds a row at `row` (or the end) when the spot asks for one past the last row. */
function ensureRow(layout: SurfaceLayout, row: number) {
  if (row < layout.rows.length) return Math.max(0, row);
  if (layout.rows.length >= MAX_LAYOUT_ROWS) return layout.rows.length - 1;
  layout.rows.push({ id: layoutId("r", ids(layout)), groups: [] });
  return layout.rows.length - 1;
}

/** Inserts an empty row at `index`, unless the layout already has the most rows. */
export function insertRow(layout: SurfaceLayout, index: number): { layout: SurfaceLayout; row: number } {
  const next = clone(layout);
  if (next.rows.length >= MAX_LAYOUT_ROWS) return { layout: next, row: Math.min(index, next.rows.length - 1) };
  const at = Math.max(0, Math.min(index, next.rows.length));
  next.rows.splice(at, 0, { id: layoutId("r", ids(next)), groups: [] });
  return { layout: next, row: at };
}

/** Moves a whole group to a row and position. A row index equal to the row count makes a new row at the bottom. */
export function moveGroup(layout: SurfaceLayout, groupId: string, to: RowSpot): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const next = clone(layout);
  const [group] = next.rows[from.row].groups.splice(from.group, 1);
  const row = ensureRow(next, to.row);
  let index = to.index;
  if (row === from.row && from.group < index) index -= 1;
  const groups = next.rows[row].groups;
  groups.splice(Math.max(0, Math.min(index, groups.length)), 0, group);
  return tidy(next);
}

/** Takes an item out of its group and places it as its own block. `to.index` counts the row's groups before the move. */
export function moveItemToSpot(layout: SurfaceLayout, item: string, to: RowSpot): SurfaceLayout {
  const from = findItem(layout, item);
  if (!from) return layout;
  const next = clone(layout);
  const source = next.rows[from.row].groups[from.group];
  source.items.splice(from.index, 1);
  const placed: LayoutGroup = { id: layoutId("g", ids(next)), items: [item] };
  if (source.compact) placed.compact = true;
  // The emptied source group stays in place until tidy, so positions need no adjustment.
  const row = ensureRow(next, to.row);
  const groups = next.rows[row].groups;
  groups.splice(Math.max(0, Math.min(to.index, groups.length)), 0, placed);
  return tidy(next);
}

/** Moves an item into a group, before the item at `index` (or at the end). */
export function moveItemToGroup(layout: SurfaceLayout, item: string, groupId: string, index?: number): SurfaceLayout {
  const from = findItem(layout, item);
  const to = findGroup(layout, groupId);
  if (!from || !to) return layout;
  const next = clone(layout);
  const source = next.rows[from.row].groups[from.group];
  const target = next.rows[to.row].groups[to.group];
  source.items.splice(from.index, 1);
  let at = index ?? target.items.length;
  if (source === target && from.index < at) at -= 1;
  target.items.splice(Math.max(0, Math.min(at, target.items.length)), 0, item);
  return tidy(next);
}

/**
 * Moves an item one step left or right: within its group, out of the group at
 * its edge, or past the next block when it stands alone.
 */
export function nudgeItem(layout: SurfaceLayout, item: string, step: -1 | 1): SurfaceLayout {
  const from = findItem(layout, item);
  if (!from) return layout;
  const group = layout.rows[from.row].groups[from.group];
  if (group.items.length === 1) return nudgeGroup(layout, group.id, step);
  const index = from.index + step;
  if (index >= 0 && index < group.items.length) return moveItemToGroup(layout, item, group.id, step > 0 ? index + 1 : index);
  return moveItemToSpot(layout, item, { row: from.row, index: step > 0 ? from.group + 1 : from.group });
}

/** Moves a group one step left or right in its row. */
export function nudgeGroup(layout: SurfaceLayout, groupId: string, step: -1 | 1): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const index = from.group + (step > 0 ? 2 : -1);
  if (index < 0 || index > layout.rows[from.row].groups.length) return layout;
  return moveGroup(layout, groupId, { row: from.row, index });
}

/** Moves a group to the end of the row above or below, adding a row below the last one when needed. */
export function shiftGroupRow(layout: SurfaceLayout, groupId: string, step: -1 | 1): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const row = from.row + step;
  if (row < 0) {
    if (layout.rows[from.row].groups.length === 1) return layout;
    const added = insertRow(layout, 0);
    return moveGroup(added.layout, groupId, { row: 0, index: 0 });
  }
  if (row >= layout.rows.length && layout.rows[from.row].groups.length === 1) return layout;
  const target = layout.rows[row]?.groups.length ?? 0;
  return moveGroup(layout, groupId, { row, index: target });
}

/** Joins a group into the group next to it in the same row. */
export function mergeWithNext(layout: SurfaceLayout, groupId: string, step: -1 | 1): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const neighbour = layout.rows[from.row].groups[from.group + step];
  if (!neighbour) return layout;
  const next = clone(layout);
  const groups = next.rows[from.row].groups;
  const source = groups[from.group];
  const target = groups[from.group + step];
  target.items = step > 0 ? [...source.items, ...target.items] : [...target.items, ...source.items];
  if (!target.name && source.name) target.name = source.name;
  groups.splice(from.group, 1);
  return tidy(next);
}

/** Splits a group into one block per item, in place. */
export function ungroup(layout: SurfaceLayout, groupId: string): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const next = clone(layout);
  const taken = ids(next);
  const groups = next.rows[from.row].groups;
  const [group] = groups.splice(from.group, 1);
  const parts = group.items.map((item, n) => {
    const id = n === 0 ? group.id : layoutId("g", taken);
    taken.add(id);
    return { id, items: [item], ...(group.compact ? { compact: true } : {}) };
  });
  groups.splice(from.group, 0, ...parts);
  return next;
}

export function updateGroup(layout: SurfaceLayout, groupId: string, patch: Partial<Pick<LayoutGroup, "name" | "collapsed" | "compact">>): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const next = clone(layout);
  const group = next.rows[from.row].groups[from.group];
  if ("name" in patch) {
    const name = (patch.name ?? "").trim().slice(0, MAX_NAME);
    if (name) group.name = name;
    else delete group.name;
  }
  for (const key of ["collapsed", "compact"] as const) {
    if (key in patch) {
      if (patch[key]) group[key] = true;
      else delete group[key];
    }
  }
  return next;
}

/** Items in reading order: row by row, left to right. */
export const layoutItems = (layout: SurfaceLayout) => layout.rows.flatMap((row) => row.groups.flatMap((group) => group.items));
