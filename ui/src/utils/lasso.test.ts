import { describe, expect, it } from "vitest";
import { insidePolygon, pathSpan } from "./lasso";

describe("lasso", () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  it("finds points inside a drawn shape", () => {
    expect(insidePolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(insidePolygon({ x: 15, y: 5 }, square)).toBe(false);
    const vee = [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 10, y: 0 }, { x: 5, y: 4 }];
    expect(insidePolygon({ x: 5, y: 2 }, vee)).toBe(false);
    expect(insidePolygon({ x: 5, y: 7 }, vee)).toBe(true);
    expect(insidePolygon({ x: 1, y: 1 }, [])).toBe(false);
  });
  it("measures a drag", () => {
    expect(pathSpan([{ x: 1, y: 1 }])).toBe(0);
    expect(pathSpan([{ x: 1, y: 1 }, { x: 4, y: 9 }, { x: 2, y: 3 }])).toBe(8);
  });
});
