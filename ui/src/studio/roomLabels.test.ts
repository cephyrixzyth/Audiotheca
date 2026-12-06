import { describe, expect, it } from "vitest";
import { fitRoomLabel } from "./roomLabels";

describe("equipment labels", () => {
  it("keeps short labels full size and clips long text at a readable size", () => {
    const width = (text: string, font: number) => Array.from(text).length * font;
    expect(fitRoomLabel("EQ", 89, 20, width)).toEqual({ text: "EQ", font: 20 });
    expect(fitRoomLabel("COMP", 72, 20, width)).toEqual({ text: "COMP", font: 18 });
    expect(fitRoomLabel("\u{1f39b} Controller", 50, 20, width)).toEqual({ text: "\u{1f39b} C\u2026", font: 12 });
  });
});
