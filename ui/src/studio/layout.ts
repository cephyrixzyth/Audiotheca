import { clamp } from "./model";

export const STUDIO_PANELS = {
  arrangement: "Timeline",
  mixer: "Mixer",
  room: "3D room",
  inspector: "Inspector",
  piano: "Note editor",
  tempo: "Tempo",
  video: "Video",
  recording: "Input and MIDI",
  library: "Library",
  export: "Export",
  keys: "Shortcuts",
  markers: "Markers",
  meters: "Meters",
  history: "History",
  restore: "Restore and clean",
  sounds: "Sound designer",
  steps: "Step sequencer",
  chords: "Chord track",
  score: "Score",
  field: "Texture field",
  kits: "Sample kits",
  launcher: "Clip launcher",
  setlist: "Setlist",
  generate: "Generate sounds",
  blocks: "Timeline blocks",
  modulators: "Modulators",
  mastering: "Mastering assistant",
  analyser: "Analyser",
  snapshots: "Snapshots and templates",
  cliptools: "Clip tools",
  arrangetools: "Sections and scenes",
  speech: "Speech",
  pitch: "Pitch editor",
  capture: "Click and capture",
  post: "Post-production",
  collab: "Comments and versions",
};

export const STUDIO_DOCKS = { left: "Left", center: "Center", right: "Right", bottom: "Bottom" };
export type PanelId = keyof typeof STUDIO_PANELS;
export type Dock = keyof typeof STUDIO_DOCKS;
export type StudioView = "arrange" | "mix" | "room";
export type PanelPlacement = { id: PanelId; dock: Dock; folded?: boolean; hidden?: boolean; height?: number };
export type StudioLayout = PanelPlacement[];
export type SideDock = "left" | "right";
type LayoutDisplay = { sideWidths?: Partial<Record<SideDock, number>>; showTips?: boolean };
export type SavedStudioLayout = { name: string; view: StudioView; panels: StudioLayout } & LayoutDisplay;
export type StudioLayouts = { views: Partial<Record<StudioView, StudioLayout>>; saved: SavedStudioLayout[] } & LayoutDisplay;

export const PANEL_MIN_HEIGHT = 100;
export const PANEL_MAX_HEIGHT = 900;
export const panelHeight = (value: number) => clamp(Math.round(value), PANEL_MIN_HEIGHT, PANEL_MAX_HEIGHT);
export const SIDE_DOCK_MIN = 180;
export const SIDE_DOCK_MAX = 640;
export const SIDE_DOCK_DEFAULTS = { left: 224, right: 304 };
export const sideDockWidth = (value: number) => clamp(Math.round(value), SIDE_DOCK_MIN, SIDE_DOCK_MAX);

export const STUDIO_LAYOUT_STORAGE = "audiotheca.studio.layouts.v1";
const views = ["arrange", "mix", "room"] as const;
const panelIds = Object.keys(STUDIO_PANELS) as PanelId[];
export const studioDocks = Object.keys(STUDIO_DOCKS) as Dock[];

function layout(docks: Partial<Record<Dock, readonly PanelId[]>>, folded: readonly PanelId[] = []): StudioLayout {
  const placed = studioDocks.flatMap((dock) => (docks[dock] ?? []).map((id): PanelPlacement => (folded.includes(id) ? { id, dock, folded: true } : { id, dock })));
  return [
    ...placed,
    ...panelIds.filter((id) => !placed.some((panel) => panel.id === id))
      .map((id): PanelPlacement => ({ id, dock: "center", hidden: true })),
  ];
}

const bottom = ["export", "keys"] as const;
export const DEFAULT_LAYOUTS: Record<StudioView, StudioLayout> = {
  arrange: layout({ center: ["arrangement", "library", "piano", "steps", "chords", "score", "field", "kits", "launcher", "tempo", "restore", "sounds", "generate", "cliptools"], right: ["video", "inspector", "recording", "setlist"], bottom }, ["steps", "chords", "score", "field", "kits", "launcher", "restore", "sounds", "setlist", "generate", "cliptools"]),
  mix: layout({ center: ["mixer"], bottom }),
  room: layout({ center: ["room"], bottom }),
};

export const STUDIO_PRESETS: { id: string; label: string; view: StudioView; panels: StudioLayout }[] = [
  { id: "default", label: "Default", view: "arrange", panels: DEFAULT_LAYOUTS.arrange },
  { id: "tracking", label: "Tracking", view: "arrange", panels: layout({ center: ["arrangement", "piano"], right: ["recording", "capture", "meters", "inspector"], bottom: ["mixer"] }, ["capture"]) },
  { id: "editing", label: "Editing", view: "arrange", panels: layout({ center: ["arrangement", "cliptools", "arrangetools", "piano", "tempo", "restore", "pitch"], left: ["history"], right: ["video", "inspector", "markers"], bottom }, ["restore", "arrangetools", "pitch"]) },
  { id: "restoration", label: "Restoration", view: "arrange", panels: layout({ center: ["arrangement", "restore"], left: ["history"], right: ["inspector", "meters", "markers"], bottom: ["export"] }) },
  { id: "mixing", label: "Mixing", view: "mix", panels: layout({ center: ["mixer", "arrangement", "blocks"], right: ["meters", "inspector", "modulators", "snapshots"], bottom }, ["blocks", "modulators", "snapshots"]) },
  { id: "mastering", label: "Mastering", view: "mix", panels: layout({ center: ["mixer", "mastering", "export"], right: ["analyser", "meters", "history"] }) },
  { id: "sound-design", label: "Sound design", view: "arrange", panels: layout({ center: ["arrangement", "sounds", "generate", "field", "kits", "piano", "mixer"], left: ["library"], right: ["inspector", "history"], bottom: ["export"] }) },
  { id: "podcast", label: "Podcast", view: "arrange", panels: layout({ center: ["arrangement", "speech", "restore"], right: ["markers", "recording", "inspector", "collab"], bottom: ["export", "history"] }, ["restore", "collab"]) },
  { id: "post", label: "Post-production", view: "arrange", panels: layout({ center: ["arrangement", "post", "speech", "restore"], left: ["markers"], right: ["video", "inspector", "collab"], bottom: ["mixer", "export"] }, ["speech", "restore"]) },
  { id: "beats", label: "Beats and sequencing", view: "arrange", panels: layout({ center: ["arrangement", "steps", "piano", "chords", "score"], left: ["library"], right: ["inspector", "recording"], bottom: ["mixer"] }) },
  { id: "live", label: "Live", view: "mix", panels: layout({ center: ["launcher", "mixer"], left: ["setlist", "markers"], right: ["meters", "recording"] }) },
];

function savedPanels(value: unknown, view: StudioView): StudioLayout {
  const result: StudioLayout = [];
  if (!Array.isArray(value)) return DEFAULT_LAYOUTS[view];
  for (const raw of value) {
    if (!raw || !panelIds.includes(raw.id) || !studioDocks.includes(raw.dock) || result.some((panel) => panel.id === raw.id)) continue;
    result.push({
      id: raw.id,
      dock: raw.dock,
      folded: raw.folded === true,
      hidden: raw.hidden === true,
      height: Number.isFinite(raw.height) ? panelHeight(raw.height) : undefined,
    });
  }
  return [...result, ...DEFAULT_LAYOUTS[view].filter((panel) => !result.some((current) => current.id === panel.id))];
}

function displaySettings(value: LayoutDisplay): LayoutDisplay {
  const widths = value.sideWidths;
  return {
    sideWidths: {
      left: typeof widths?.left === "number" && Number.isFinite(widths.left) ? sideDockWidth(widths.left) : undefined,
      right: typeof widths?.right === "number" && Number.isFinite(widths.right) ? sideDockWidth(widths.right) : undefined,
    },
    showTips: typeof value.showTips === "boolean" ? value.showTips : undefined,
  };
}

function savedLayouts(list: unknown[]): SavedStudioLayout[] {
  const result: SavedStudioLayout[] = [];
  for (const saved of list as Record<string, unknown>[]) {
    if (saved && views.includes(saved.view as StudioView) && typeof saved.name === "string" && saved.name.trim()) {
      const view = saved.view as StudioView;
      result.push({ name: saved.name.trim().slice(0, 60), view, panels: savedPanels(saved.panels, view), ...displaySettings(saved as LayoutDisplay) });
    }
  }
  return result;
}

export const STUDIO_LAYOUT_FILE_KIND = "audiotheca-studio-layouts";

/** A layouts file holds named layouts only; the screen's current arrangement stays on this device. */
export function exportStudioLayoutFile(saved: SavedStudioLayout[]): string {
  return JSON.stringify({ kind: STUDIO_LAYOUT_FILE_KIND, version: 1, layouts: saved }, null, 2);
}

/**
 * Reads a layouts file. Panels this version does not know are dropped and new panels join in
 * their default places, so older files keep working. A file with nothing usable is refused.
 */
export function parseStudioLayoutFile(text: string): SavedStudioLayout[] {
  let raw: { kind?: unknown; layouts?: unknown };
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("This file is not a Studio layouts file. Nothing was changed.");
  }
  if (!raw || raw.kind !== STUDIO_LAYOUT_FILE_KIND || !Array.isArray(raw.layouts)) {
    throw new Error("This file is not a Studio layouts file. Nothing was changed.");
  }
  const layouts = savedLayouts(raw.layouts);
  if (!layouts.length) throw new Error("The file has no layouts that can be read. Nothing was changed.");
  return layouts;
}

export function readStudioLayouts(): StudioLayouts {
  const state: StudioLayouts = { views: {}, saved: [] };
  try {
    const raw = JSON.parse(localStorage.getItem(STUDIO_LAYOUT_STORAGE) ?? "{}");
    Object.assign(state, displaySettings(raw));
    for (const view of views) {
      if (raw.views?.[view]) state.views[view] = savedPanels(raw.views[view], view);
    }
    if (Array.isArray(raw.saved)) state.saved = savedLayouts(raw.saved);
  } catch {
    // A blocked or invalid store falls back to the built-in layouts.
  }
  return state;
}

export function writeStudioLayouts(state: StudioLayouts): boolean {
  try {
    localStorage.setItem(STUDIO_LAYOUT_STORAGE, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
