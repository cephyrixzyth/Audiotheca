import { describe, expect, it } from "vitest";
import { describeAutoRun, describeInterval } from "./importAuto";

describe("import auto-apply text", () => {
  it("describes intervals", () => {
    expect(describeInterval(300)).toBe("5 minutes");
    expect(describeInterval(60)).toBe("1 minute");
    expect(describeInterval(3600)).toBe("1 hour");
    expect(describeInterval(45)).toBe("45 seconds");
  });

  it("summarises the last pass", () => {
    const at = "2026-12-10T07:00:00Z";
    expect(describeAutoRun({ at, applied: 0, failed: 0 })).toContain("nothing confident enough to file");
    expect(describeAutoRun({ at, applied: 2, failed: 0, items: ["A.zip", "B.exe"] })).toContain("filed 2 items (A.zip, B.exe)");
    expect(describeAutoRun({ at, applied: 1, failed: 1, first_error: "Destination already exists" }))
      .toContain("filed 1 item; 1 failed: Destination already exists");
    expect(describeAutoRun({ at, applied: 0, failed: 0, skipped: "No library root configured" }))
      .toContain(": No library root configured.");
  });
});
