import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUTS,
  PANEL_MAX_HEIGHT,
  PANEL_MIN_HEIGHT,
  SIDE_DOCK_MAX,
  SIDE_DOCK_MIN,
  STUDIO_LAYOUT_STORAGE,
  STUDIO_PANELS,
  STUDIO_PRESETS,
  panelHeight,
  readStudioLayouts,
  sideDockWidth,
  studioDocks,
  writeStudioLayouts,
  type StudioLayout,
} from "./layout";

const panelIds = Object.keys(STUDIO_PANELS);

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
}

function expectComplete(layout: StudioLayout) {
  const ids = layout.map((panel) => panel.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...panelIds].sort());
  for (const panel of layout) expect(studioDocks).toContain(panel.dock);
}

const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
});
afterEach(() => {
  if (original) Object.defineProperty(globalThis, "localStorage", original);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("studio layouts", () => {
  it("places every panel exactly once in each default layout and preset", () => {
    for (const layout of Object.values(DEFAULT_LAYOUTS)) expectComplete(layout);
    for (const preset of STUDIO_PRESETS) {
      expectComplete(preset.panels);
      expect(preset.panels.some((panel) => panel.dock === "center" && !panel.hidden)).toBe(true);
    }
    expect(new Set(STUDIO_PRESETS.map((preset) => preset.id)).size).toBe(STUDIO_PRESETS.length);
  });

  it("keeps each view's main panel visible in its default layout", () => {
    const visible = (layout: StudioLayout, id: string) => layout.some((panel) => panel.id === id && !panel.hidden);
    expect(visible(DEFAULT_LAYOUTS.arrange, "arrangement")).toBe(true);
    expect(visible(DEFAULT_LAYOUTS.mix, "mixer")).toBe(true);
    expect(visible(DEFAULT_LAYOUTS.room, "room")).toBe(true);
  });

  it("clamps panel heights and side dock widths", () => {
    expect(panelHeight(5)).toBe(PANEL_MIN_HEIGHT);
    expect(panelHeight(99999)).toBe(PANEL_MAX_HEIGHT);
    expect(panelHeight(250.4)).toBe(250);
    expect(sideDockWidth(0)).toBe(SIDE_DOCK_MIN);
    expect(sideDockWidth(5000)).toBe(SIDE_DOCK_MAX);
  });

  it("falls back to built-in layouts when storage is empty, invalid or blocked", () => {
    expect(readStudioLayouts()).toMatchObject({ views: {}, saved: [] });
    localStorage.setItem(STUDIO_LAYOUT_STORAGE, "{not json");
    expect(readStudioLayouts()).toMatchObject({ views: {}, saved: [] });
    localStorage.setItem(STUDIO_LAYOUT_STORAGE, "null");
    expect(readStudioLayouts()).toMatchObject({ views: {}, saved: [] });
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } },
      configurable: true,
    });
    expect(readStudioLayouts()).toMatchObject({ views: {}, saved: [] });
    expect(writeStudioLayouts({ views: {}, saved: [] })).toBe(false);
  });

  it("repairs stored layouts: drops unknown and duplicate panels, clamps sizes, restores missing panels", () => {
    localStorage.setItem(STUDIO_LAYOUT_STORAGE, JSON.stringify({
      sideWidths: { left: 9999, right: "wide" },
      showTips: "yes",
      views: {
        arrange: [
          { id: "markers", dock: "left", height: 5 },
          { id: "markers", dock: "right" },
          { id: "nope", dock: "left" },
          { id: "mixer", dock: "attic" },
          { id: "inspector", dock: "bottom", folded: true, hidden: "true" },
        ],
      },
      saved: [
        { name: "  ", view: "arrange", panels: [] },
        { name: "Mine", view: "elsewhere", panels: [] },
        { name: "Mine", view: "mix", panels: "broken", sideWidths: { left: 10 } },
      ],
    }));
    const state = readStudioLayouts();
    expect(state.sideWidths).toEqual({ left: SIDE_DOCK_MAX, right: undefined });
    expect(state.showTips).toBeUndefined();
    const arrange = state.views.arrange!;
    expectComplete(arrange);
    expect(arrange[0]).toEqual({ id: "markers", dock: "left", folded: false, hidden: false, height: PANEL_MIN_HEIGHT });
    expect(arrange[1]).toMatchObject({ id: "inspector", dock: "bottom", folded: true, hidden: false });
    expect(arrange.find((panel) => panel.id === "mixer")).toEqual(DEFAULT_LAYOUTS.arrange.find((panel) => panel.id === "mixer"));
    expect(state.saved).toHaveLength(1);
    expect(state.saved[0]).toMatchObject({ name: "Mine", view: "mix", panels: DEFAULT_LAYOUTS.mix });
    expect(state.saved[0].sideWidths?.left).toBe(SIDE_DOCK_MIN);
  });

  it("round-trips a saved layout", () => {
    const panels = DEFAULT_LAYOUTS.mix.map((panel) => panel.id === "meters"
      ? { ...panel, dock: "right" as const, hidden: false, folded: true, height: 320 }
      : { ...panel, folded: false, hidden: !!panel.hidden });
    expect(writeStudioLayouts({
      views: { mix: panels },
      saved: [{ name: "Live mix", view: "mix", panels, sideWidths: { right: 400 }, showTips: false }],
      sideWidths: { left: 200 },
      showTips: true,
    })).toBe(true);
    const state = readStudioLayouts();
    expect(state.views.mix?.find((panel) => panel.id === "meters")).toMatchObject({ dock: "right", folded: true, height: 320 });
    expect(state.saved[0]).toMatchObject({ name: "Live mix", view: "mix", sideWidths: { right: 400 }, showTips: false });
    expect(state.sideWidths?.left).toBe(200);
    expect(state.showTips).toBe(true);
  });
});

describe("Studio layout files", () => {
  it("round-trips saved layouts and refuses anything else", async () => {
    const { exportStudioLayoutFile, parseStudioLayoutFile } = await import("./layout");
    const saved = [{ name: "Vocals", view: "arrange" as const, panels: DEFAULT_LAYOUTS.arrange, sideWidths: { left: 240 } }];
    const back = parseStudioLayoutFile(exportStudioLayoutFile(saved));
    expect(back).toHaveLength(1);
    expect(back[0].name).toBe("Vocals");
    expect(back[0].sideWidths?.left).toBe(240);
    expect(() => parseStudioLayoutFile("not json")).toThrow(/not a Studio layouts file/);
    expect(() => parseStudioLayoutFile(JSON.stringify({ layoutId: "dashboard", presets: {} }))).toThrow(/not a Studio layouts file/);
    expect(() => parseStudioLayoutFile(JSON.stringify({ kind: "audiotheca-studio-layouts", layouts: [{ name: "" }] }))).toThrow(/no layouts/);
  });

  it("adds panels from a newer version in their default places and drops unknown ones", async () => {
    const { parseStudioLayoutFile } = await import("./layout");
    const [layout] = parseStudioLayoutFile(JSON.stringify({
      kind: "audiotheca-studio-layouts",
      layouts: [{ name: "Old", view: "mix", panels: [{ id: "mixer", dock: "left" }, { id: "laser-show", dock: "center" }] }],
    }));
    expect(layout.panels[0]).toMatchObject({ id: "mixer", dock: "left" });
    expect(layout.panels.map((panel) => panel.id)).not.toContain("laser-show");
    expect(new Set(layout.panels.map((panel) => panel.id)).size).toBe(panelIds.length);
  });
});
