import { describe, expect, it } from "vitest";
import { viewName, viewRoute } from "./pinnedViews";

describe("pinned view names and routes", () => {
  it("names a view after its page and filters", () => {
    expect(viewName("/review/duplicates", "?confidence=HIGH&run=20260704_1600")).toBe(
      "Duplicates (confidence HIGH, run 20260704_1600)",
    );
    expect(viewName("/library", "?path=D%3A%5CSamples%5CKicks")).toBe("Library (Kicks)");
    expect(viewName("/help", "")).toBe("Help");
  });

  it("drops paging and studio mode from the stored location", () => {
    expect(viewRoute("/review/duplicates", "?confidence=LOW&offset=200")).toBe("/review/duplicates?confidence=LOW");
    expect(viewRoute("/studio", "?studioMode=dj")).toBe("/studio");
  });

  it("keeps long names short", () => {
    expect(viewName("/scan", `?q=${"x".repeat(200)}`).length).toBeLessThanOrEqual(80);
  });
});
