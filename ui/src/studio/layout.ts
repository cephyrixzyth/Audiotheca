/**
 * The Studio workspace: which panels are shown, in which dock and in what
 * order, plus the built-in layouts for common kinds of work and the ones the
 * person saves. The centre dock shows its panels as tabs; the side and
 * bottom docks stack theirs.
 */

export type PanelId = "arrange" | "mixer" | "room" | "inspector" | "recording" | "library" | "markers" | "meters" | "history" | "tempo" | "export" | "shortcuts" | "video";
export type Dock = "center" | "left" | "right" | "bottom";
export const DOCKS: Dock[] = ["left", "center", "right", "bottom"];

export type Layout = {
  docks: Record<Dock, PanelId[]>;
  /** Panels shown folded to their header. */
  collapsed: PanelId[];
  /** Side dock widths in pixels. */
  left: number;
  right: number;
  /** Hides the help lines under the arrangement. */
  compact?: boolean;
};
export type NamedLayout = { id: string; name: string; description?: string; layout: Layout };

type PanelInfo = { title: string; docks: Dock[]; home: Dock; description: string };
export const PANELS: Record<PanelId, PanelInfo> = {
  arrange: { title: "Arrange", docks: ["center"], home: "center", description: "Tracks and clips on the timeline" },
  mixer: { title: "Mix", docks: ["center", "bottom", "left", "right"], home: "center", description: "Channel strips, inserts and sends" },
  room: { title: "Room", docks: ["center"], home: "center", description: "The 3D listening room" },
  inspector: { title: "Inspector", docks: ["left", "right", "bottom"], home: "right", description: "The selected track and clip" },
  recording: { title: "Recording", docks: ["left", "right", "bottom"], home: "right", description: "Input, count-in, monitoring and MIDI controllers" },
  library: { title: "Library", docks: ["left", "right", "bottom"], home: "left", description: "Find audio in your library and add it" },
  markers: { title: "Markers", docks: ["left", "right", "bottom"], home: "left", description: "Jump to, rename and remove markers" },
  meters: { title: "Meters", docks: ["left", "right", "bottom"], home: "right", description: "Live levels for the master and every track" },
  history: { title: "History", docks: ["left", "right", "bottom"], home: "left", description: "Every edit, to step back to any point" },
  tempo: { title: "Tempo map", docks: ["left", "right", "bottom"], home: "bottom", description: "Tempo and meter changes" },
  export: { title: "Export", docks: ["left", "right", "bottom"], home: "bottom", description: "Bounce the mix or stems" },
  shortcuts: { title: "Shortcuts", docks: ["left", "right", "bottom"], home: "bottom", description: "Change keyboard shortcuts" },
  video: { title: "Video", docks: ["left", "right", "bottom"], home: "right", description: "The session's video, when it has one" },
};
export const PANEL_IDS = Object.keys(PANELS) as PanelId[];

export const SIDE_MIN = 220;
export const SIDE_MAX = 640;
const clampWidth = (w: unknown, fallback: number) => (typeof w === "number" && Number.isFinite(w) ? Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, w))) : fallback);

const make = (docks: Partial<Record<Dock, PanelId[]>>, extra: Partial<Layout> = {}): Layout =>
  normalizeLayout({ docks: { center: [], left: [], right: [], bottom: [], ...docks }, collapsed: [], left: 280, right: 340, ...extra });

export const PRESETS: NamedLayout[] = [
  {
    id: "standard",
    name: "Standard",
    description: "Timeline with the inspector beside it and everything else below",
    layout: make({ center: ["arrange", "mixer", "room"], right: ["video", "inspector", "recording"], bottom: ["tempo", "library", "export", "shortcuts"] }, { collapsed: ["recording"] }),
  },
  {
    id: "tracking",
    name: "Tracking",
    description: "Recording controls, input and meters up front for laying down takes",
    layout: make({ center: ["arrange", "mixer", "room"], right: ["recording", "meters", "inspector"], bottom: ["library"] }, { right: 320 }),
  },
  {
    id: "editing",
    name: "Editing",
    description: "A wide timeline with markers, edit history and the clip inspector",
    layout: make({ center: ["arrange", "mixer", "room"], left: ["markers", "history"], right: ["inspector", "video"], bottom: ["tempo"] }, { left: 240 }),
  },
  {
    id: "mixing",
    name: "Mixing",
    description: "The mixer first, with meters and the inspector for automation",
    layout: make({ center: ["mixer", "arrange", "room"], right: ["meters", "inspector"], bottom: ["export"] }),
  },
  {
    id: "mastering",
    name: "Mastering",
    description: "Meters and export with loudness, the mixer under the timeline",
    layout: make({ center: ["arrange", "room"], right: ["meters", "export", "inspector"], bottom: ["mixer"] }, { right: 380, collapsed: ["inspector"] }),
  },
  {
    id: "sound-design",
    name: "Sound design",
    description: "Library on the left, a roomy clip inspector and the 3D room a tab away",
    layout: make({ center: ["arrange", "room", "mixer"], left: ["library", "history"], right: ["inspector", "video"], bottom: ["meters"] }, { right: 400 }),
  },
  {
    id: "podcast",
    name: "Podcast",
    description: "Recording, chapter markers and export for spoken word",
    layout: make({ center: ["arrange", "mixer"], left: ["markers", "library"], right: ["recording", "inspector", "meters"], bottom: ["export"] }, { collapsed: ["meters"] }),
  },
  {
    id: "live",
    name: "Live",
    description: "Big transport and timeline, meters and the mixer always in view, no help text",
    layout: make({ center: ["arrange", "room"], right: ["meters", "recording"], bottom: ["mixer"] }, { compact: true, collapsed: ["recording"] }),
  },
];
export const DEFAULT_LAYOUT = PRESETS[0].layout;

/** Every panel at most once, in a dock it may use, with Arrange always in the centre. */
export function normalizeLayout(raw: unknown): Layout {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Layout>;
  const seen = new Set<PanelId>();
  const docks = { center: [], left: [], right: [], bottom: [] } as Record<Dock, PanelId[]>;
  for (const dock of ["center", "left", "right", "bottom"] as Dock[]) {
    const list = Array.isArray(r.docks?.[dock]) ? r.docks![dock] : [];
    for (const id of list) {
      if (!(id in PANELS) || seen.has(id) || !PANELS[id].docks.includes(dock)) continue;
      seen.add(id);
      docks[dock].push(id);
    }
  }
  if (!seen.has("arrange")) docks.center.unshift("arrange");
  return {
    docks,
    collapsed: Array.isArray(r.collapsed) ? r.collapsed.filter((id, i, a) => id in PANELS && a.indexOf(id) === i) : [],
    left: clampWidth(r.left, 280),
    right: clampWidth(r.right, 340),
    ...(r.compact ? { compact: true } : {}),
  };
}

export function dockOf(layout: Layout, id: PanelId): Dock | null {
  for (const d of DOCKS) if (layout.docks[d].includes(id)) return d;
  return null;
}

const without = (layout: Layout, id: PanelId): Layout["docks"] => ({
  center: layout.docks.center.filter((p) => p !== id),
  left: layout.docks.left.filter((p) => p !== id),
  right: layout.docks.right.filter((p) => p !== id),
  bottom: layout.docks.bottom.filter((p) => p !== id),
});

/** Moves (or shows) a panel into `dock` at `index` (the end when left out). */
export function movePanel(layout: Layout, id: PanelId, dock: Dock, index?: number): Layout {
  if (!PANELS[id].docks.includes(dock)) return layout;
  const docks = without(layout, id);
  const list = [...docks[dock]];
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(list.length, index)), 0, id);
  docks[dock] = list;
  return { ...layout, docks, collapsed: layout.collapsed.filter((p) => p !== id) };
}

/** Moves a panel one place up (-1) or down (+1) within its dock. */
export function shiftPanel(layout: Layout, id: PanelId, by: -1 | 1): Layout {
  const dock = dockOf(layout, id);
  if (!dock) return layout;
  const i = layout.docks[dock].indexOf(id);
  return movePanel(layout, id, dock, i + by);
}

export function hidePanel(layout: Layout, id: PanelId): Layout {
  if (id === "arrange") return layout;
  return { ...layout, docks: without(layout, id) };
}

export function showPanel(layout: Layout, id: PanelId): Layout {
  return dockOf(layout, id) ? layout : movePanel(layout, id, PANELS[id].home);
}

export function toggleCollapsed(layout: Layout, id: PanelId, collapsed = !layout.collapsed.includes(id)): Layout {
  const rest = layout.collapsed.filter((p) => p !== id);
  return { ...layout, collapsed: collapsed ? [...rest, id] : rest };
}

export function sameLayout(a: Layout, b: Layout) {
  return JSON.stringify(normalizeLayout(a)) === JSON.stringify(normalizeLayout(b));
}

/* ---------------- Storage ---------------- */

const CURRENT = "audiotheca.studio.layout";
const SAVED = "audiotheca.studio.layouts";

export function readLayout(): Layout {
  try {
    const raw = localStorage.getItem(CURRENT);
    return raw ? normalizeLayout(JSON.parse(raw)) : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}
export function writeLayout(layout: Layout) {
  try {
    localStorage.setItem(CURRENT, JSON.stringify(layout));
  } catch {
    /* layouts are a convenience */
  }
}
export function readSavedLayouts(): NamedLayout[] {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED) || "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter((l) => l && typeof l.id === "string" && typeof l.name === "string")
      .slice(0, 30)
      .map((l) => ({ id: l.id, name: l.name.slice(0, 60), layout: normalizeLayout(l.layout) }));
  } catch {
    return [];
  }
}
export function writeSavedLayouts(list: NamedLayout[]) {
  try {
    localStorage.setItem(SAVED, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}
