import { describe, expect, it } from "vitest";
import { projectUsageLabel } from "./projectUsage";

describe("projectUsageLabel", () => {
  it("is empty when no project uses the path", () => {
    expect(projectUsageLabel(undefined)).toBeUndefined();
    expect(projectUsageLabel(0, ["Song"])).toBeUndefined();
  });

  it("names the projects and counts the rest", () => {
    expect(projectUsageLabel(1)).toBe("Used by 1 project");
    expect(projectUsageLabel(2, ["Song A", "Song B"])).toBe("Used by 2 projects: Song A, Song B");
    expect(projectUsageLabel(7, ["A", "B"])).toBe("Used by 7 projects: A, B and 5 more");
  });
});
