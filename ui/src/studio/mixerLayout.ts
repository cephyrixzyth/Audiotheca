import { MASTER, type Session } from "./model";
import { findGroup, layoutItems, moveGroup, normalizeLayout, simpleLayout, type SurfaceLayout } from "./surfaceLayout";

/** The mixer's strips as a layout: the saved one, or one row in track order with the master last. */
export function mixerLayoutOf(s: Pick<Session, "tracks" | "mixerLayout">): SurfaceLayout {
  const items = [...s.tracks.map((t) => t.id), MASTER];
  if (!s.mixerLayout) return simpleLayout(items);
  const known = new Set(layoutItems(s.mixerLayout));
  let layout = normalizeLayout(s.mixerLayout, items);
  // New tracks land at the end of the last row; keep a lone master after them.
  if (items.some((id) => !known.has(id))) {
    const last = layout.rows[layout.rows.length - 1];
    const master = last.groups.find((g) => g.items.length === 1 && g.items[0] === MASTER);
    if (master && findGroup(layout, master.id)) layout = moveGroup(layout, master.id, { row: layout.rows.length - 1, index: last.groups.length });
  }
  return layout;
}

/** True when the layout is the plain one row in track order, so the session need not store it. */
export function isPlainMixer(layout: SurfaceLayout, s: Pick<Session, "tracks">) {
  const plain = [...s.tracks.map((t) => t.id), MASTER];
  return layout.rows.length === 1 && layout.rows[0].groups.length === plain.length
    && layout.rows[0].groups.every((g, i) => g.items.length === 1 && g.items[0] === plain[i] && !g.name && !g.compact && !g.collapsed);
}
