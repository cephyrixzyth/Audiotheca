import { describe, expect, it } from "vitest";
import { readableErrorText } from "./apiError";

describe("readableErrorText", () => {
  it("returns a FastAPI string detail", () => {
    expect(readableErrorText('{"detail":"reference_root must be under a configured library root"}'))
      .toBe("reference_root must be under a configured library root");
  });

  it("joins validation errors with their field names", () => {
    const body = JSON.stringify({
      detail: [
        { loc: ["body", "paths"], msg: "field required" },
        { loc: ["query", "limit"], msg: "must be at most 500" },
      ],
    });
    expect(readableErrorText(body)).toBe("paths: field required; query.limit: must be at most 500");
  });

  it("reads a nested message and a top-level message", () => {
    expect(readableErrorText('{"detail":{"code":"x","message":"Library is read-only"}}')).toBe("Library is read-only");
    expect(readableErrorText('{"message":"Not allowed"}')).toBe("Not allowed");
  });

  it("falls back to the raw text", () => {
    expect(readableErrorText("  Internal Server Error \n")).toBe("Internal Server Error");
    expect(readableErrorText("")).toBe("");
    expect(readableErrorText('{"other":1}')).toBe('{"other":1}');
  });
});
