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
  /** Tint of the group's frame and header, as `#rrggbb`. */
  color?: string;
  /** Width as a percentage of the row. Without it the group takes the room its controls need. */
  width?: number;
  /**
   * Group fader, as linear gain on top of each member's own fader. Present
   * when the group has a group fader; mute and solo only count then.
   */
  gain?: number;
  mute?: boolean;
  solo?: boolean;
  /** Automation of the group fader ("volume") and group mute ("mute"), and how it is followed. */
  automation?: GroupLane[];
  automationMode?: GroupAutomationMode;
};
/** The same shapes as a track's automation lanes and modes. */
export type GroupLane = { id: string; param: string; points: { time: number; value: number }[]; show: boolean };
export type GroupAutomationMode = "off" | "read" | "touch" | "latch" | "write";
const GROUP_MODES: readonly GroupAutomationMode[] = ["off", "read", "touch", "latch", "write"];
/** What a group can automate. */
export const GROUP_PARAMS = ["volume", "mute"] as const;

function groupLanes(raw: unknown): GroupLane[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GroupLane[] = [];
  for (const lane of raw) {
    if (!lane || typeof lane !== "object" || !GROUP_PARAMS.includes(lane.param) || seen.has(lane.param)) continue;
    seen.add(lane.param);
    const top = lane.param === "mute" ? 1 : MAX_GROUP_GAIN;
    const points = (Array.isArray(lane.points) ? lane.points : [])
      .filter((p: unknown): p is { time: number; value: number } => !!p && typeof p === "object"
        && Number.isFinite((p as { time: number }).time) && Number.isFinite((p as { value: number }).value))
      .map((p: { time: number; value: number }) => ({ time: Math.max(0, p.time), value: Math.max(0, Math.min(top, p.value)) }))
      .sort((a: { time: number }, b: { time: number }) => a.time - b.time);
    out.push({ id: typeof lane.id === "string" && lane.id ? lane.id.slice(0, 80) : "lane-" + lane.param, param: lane.param, points, show: lane.show === true });
  }
  return out;
}
export type LayoutRow = { id: string; groups: LayoutGroup[] };
export type SurfaceLayout = { rows: LayoutRow[] };

/** Where an item or group goes: a row, and a position in it. */
export type RowSpot = { row: number; index: number };

export const MAX_LAYOUT_ROWS = 8;
const MAX_NAME = 40;
export const MIN_GROUP_WIDTH = 8;
export const MAX_GROUP_GAIN = 2;
/** Colours a group can be tinted with. */
export const GROUP_COLORS: readonly { id: string; name: string }[] = [
  { id: "#d9534f", name: "Red" },
  { id: "#e08a3c", name: "Orange" },
  { id: "#d4b93c", name: "Yellow" },
  { id: "#5cb85c", name: "Green" },
  { id: "#3cb4b4", name: "Teal" },
  { id: "#4a90d9", name: "Blue" },
  { id: "#9b6bd6", name: "Purple" },
  { id: "#d667a8", name: "Pink" },
];

type GroupProps = Omit<LayoutGroup, "id" | "items">;
const FLAGS = ["collapsed", "compact", "mute", "solo"] as const;

/** The optional settings of a group read from untrusted data, each within its range. */
function groupProps(raw: Record<string, unknown>, typing = false): GroupProps {
  const props: GroupProps = {};
  // While a name is typed its trailing space stays, so the next word can follow.
  const name = typeof raw.name === "string" ? (typing ? raw.name.trimStart() : raw.name.trim()).slice(0, MAX_NAME) : "";
  if (name) props.name = name;
  if (typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)) props.color = raw.color.toLowerCase();
  if (typeof raw.width === "number" && Number.isFinite(raw.width)) props.width = Math.round(Math.max(MIN_GROUP_WIDTH, Math.min(100, raw.width)) * 10) / 10;
  if (typeof raw.gain === "number" && Number.isFinite(raw.gain)) props.gain = Math.max(0, Math.min(MAX_GROUP_GAIN, raw.gain));
  for (const key of FLAGS) if (raw[key] === true) props[key] = true;
  if (props.gain === undefined) {
    delete props.mute;
    delete props.solo;
    return props;
  }
  // Automation belongs to the group fader, so it goes when the fader does.
  const lanes = groupLanes(raw.automation);
  if (lanes.length) props.automation = lanes;
  if (GROUP_MODES.includes(raw.automationMode as GroupAutomationMode) && raw.automationMode !== "read") props.automationMode = raw.automationMode as GroupAutomationMode;
  return props;
}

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
      groups.push({ id, items: kept, ...groupProps(raw as Record<string, unknown>) });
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
  if (source.color) placed.color = source.color;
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
  if (!target.color && source.color) target.color = source.color;
  if (target.gain === undefined && source.gain !== undefined) {
    target.gain = source.gain;
    if (source.mute) target.mute = true;
    if (source.solo) target.solo = true;
    if (source.automation) target.automation = source.automation;
    if (source.automationMode) target.automationMode = source.automationMode;
  }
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
    // The group fader, mute, solo and width belong to the group, so they end with it.
    return { id, items: [item], ...(group.compact ? { compact: true } : {}), ...(group.color ? { color: group.color } : {}) };
  });
  groups.splice(from.group, 0, ...parts);
  return next;
}

/** Changes a group's settings. A key set to `undefined`, `false` or an empty name clears it. */
export function updateGroup(layout: SurfaceLayout, groupId: string, patch: Partial<GroupProps>): SurfaceLayout {
  const from = findGroup(layout, groupId);
  if (!from) return layout;
  const next = clone(layout);
  const row = next.rows[from.row].groups;
  const { id, items, ...current } = row[from.group];
  row[from.group] = { id, items, ...groupProps({ ...current, ...patch }, true) };
  return next;
}

/** Turns a group's fader on (at unity) or off, which also clears its mute and solo. */
export const setGroupFader = (layout: SurfaceLayout, groupId: string, on: boolean) =>
  updateGroup(layout, groupId, on ? { gain: 1 } : { gain: undefined, mute: false, solo: false });

/** True when a group carries nothing but its items. */
export const isBareGroup = (group: LayoutGroup) => Object.keys(group).every((key) => key === "id" || key === "items");

/** Items in reading order: row by row, left to right. */
export const layoutItems = (layout: SurfaceLayout) => layout.rows.flatMap((row) => row.groups.flatMap((group) => group.items));
