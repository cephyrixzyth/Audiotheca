import { describe, expect, it } from "vitest";
import { GEAR_CATALOG, GEAR_PIECES } from "../themes/gear";
import { roomFinish } from "./roomFinish";
import { paintSurface, type Brush } from "./roomTexture";

/** A brush that only counts what is drawn with it. */
function countingBrush() {
  const calls: Record<string, number> = {};
  const stops: number[] = [];
  const count = (name: string) => () => { calls[name] = (calls[name] ?? 0) + 1; };
  const gradient = () => ({ addColorStop: (at: number) => { stops.push(at); } }) as CanvasGradient;
  const brush = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
    fillRect: count("fillRect"), beginPath: count("beginPath"), moveTo: count("moveTo"), lineTo: count("lineTo"),
    arc: count("arc"), stroke: count("stroke"), fill: count("fill"),
    createLinearGradient: gradient, createRadialGradient: gradient,
  } as unknown as Brush;
  return { brush, calls, stops };
}

describe("room textures", () => {
  it("paints every surface of every skin, leaving the brush opaque", () => {
    let painted = 0;
    for (const piece of GEAR_PIECES) {
      for (const skin of GEAR_CATALOG[piece]) {
        for (const surface of Object.values(roomFinish({ [piece]: skin.id }).surfaces)) {
          if (!surface) continue;
          const { brush, calls, stops } = countingBrush();
          paintSurface(brush, surface, 64);
          expect(calls.fillRect, skin.id).toBeGreaterThan(0);
          expect(brush.globalAlpha).toBe(1);
          for (const at of stops) expect(at >= 0 && at <= 1, `${skin.id}: stop at ${at}`).toBe(true);
          painted++;
        }
      }
    }
    expect(painted).toBeGreaterThan(40);
  });

  it("draws the same grain every time", () => {
    const [surface] = Object.values(roomFinish({ rack: "kalamazoo-burst" }).surfaces);
    const first = countingBrush(), second = countingBrush();
    paintSurface(first.brush, surface!, 64);
    paintSurface(second.brush, surface!, 64);
    expect(second.calls).toEqual(first.calls);
    expect(first.calls.stroke).toBeGreaterThan(50);
  });
});
