import { describe, expect, it } from "vitest";
import { DEFAULT_LAYOUT, PANEL_IDS, PRESETS, SIDE_MAX, dockOf, hidePanel, movePanel, normalizeLayout, sameLayout, shiftPanel, showPanel, toggleCollapsed } from "./layout";

describe("studio layouts", () => {
  it("every preset is valid and keeps Arrange in the centre", () => {
    for (const p of PRESETS) {
      expect(dockOf(p.layout, "arrange")).toBe("center");
      expect(sameLayout(p.layout, normalizeLayout(p.layout))).toBe(true);
      const all = Object.values(p.layout.docks).flat();
      expect(new Set(all).size).toBe(all.length);
    }
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
  });
  it("repairs stored layouts", () => {
    const l = normalizeLayout({ docks: { left: ["room", "markers", "markers", "nope"], right: ["mixer"], bottom: [] }, collapsed: ["x", "markers"], left: 9999, right: "wide" });
    expect(l.docks.center).toEqual(["arrange"]);
    expect(l.docks.left).toEqual(["markers"]);
    expect(l.docks.right).toEqual(["mixer"]);
    expect(l.collapsed).toEqual(["markers"]);
    expect(l.left).toBe(SIDE_MAX);
    expect(l.right).toBe(340);
    expect(normalizeLayout(null).docks.center).toEqual(["arrange"]);
  });
  it("moves, orders, hides and shows panels", () => {
    let l = movePanel(DEFAULT_LAYOUT, "inspector", "left");
    expect(dockOf(l, "inspector")).toBe("left");
    expect(l.docks.right).not.toContain("inspector");
    expect(movePanel(l, "room", "left")).toBe(l);
    l = movePanel(l, "markers", "left", 0);
    expect(l.docks.left).toEqual(["markers", "inspector"]);
    l = shiftPanel(l, "markers", 1);
    expect(l.docks.left).toEqual(["inspector", "markers"]);
    l = hidePanel(l, "markers");
    expect(dockOf(l, "markers")).toBeNull();
    expect(hidePanel(l, "arrange")).toBe(l);
    l = showPanel(l, "markers");
    expect(dockOf(l, "markers")).toBe("left");
    l = toggleCollapsed(l, "markers");
    expect(l.collapsed).toContain("markers");
    l = movePanel(l, "markers", "right");
    expect(l.collapsed).not.toContain("markers");
    expect(PANEL_IDS.length).toBe(13);
  });
});
