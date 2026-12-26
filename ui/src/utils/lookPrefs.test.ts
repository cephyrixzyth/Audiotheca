import { describe, expect, it } from "vitest";
import { ACCENT_MIN_CONTRAST, contrastRatio, fitAccent, parseColor } from "./lookPrefs";

const dark = parseColor("#181817")!;
const paper = parseColor("#f3ecdf")!;

describe("fitAccent", () => {
  it("keeps an accent that already reads clearly", () => {
    expect(fitAccent("#ff9a63", [dark])).toMatchObject({ color: "#ff9a63", adjusted: false });
  });

  it("lightens a dark accent on a dark theme and darkens a pale one on a light theme", () => {
    const onDark = fitAccent("#202020", [dark]);
    expect(onDark.adjusted).toBe(true);
    expect(contrastRatio(parseColor(onDark.color)!, dark)).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
    const onPaper = fitAccent("#ffd166", [paper]);
    expect(onPaper.adjusted).toBe(true);
    expect(contrastRatio(parseColor(onPaper.color)!, paper)).toBeGreaterThanOrEqual(ACCENT_MIN_CONTRAST);
  });

  it("reads computed color-mix values", () => {
    expect(parseColor("color(srgb 1 0.5 0)")).toEqual([255, 127.5, 0]);
    expect(parseColor("rgb(10, 20, 30)")).toEqual([10, 20, 30]);
  });
});
