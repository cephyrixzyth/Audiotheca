import { describe, expect, it } from "vitest";
import { appendPathLine, isUnderAnyRoot } from "./folderPicker";

describe("isUnderAnyRoot", () => {
  it("accepts a root and its descendants, case- and separator-insensitively", () => {
    expect(isUnderAnyRoot("D:\\Audio", ["d:/audio"])).toBe(true);
    expect(isUnderAnyRoot("D:\\Audio\\Drums", ["D:\\Audio\\"])).toBe(true);
    expect(isUnderAnyRoot("/mnt/user/library/a", ["/mnt/user/library"])).toBe(true);
  });
  it("keeps POSIX paths case-sensitive", () => {
    expect(isUnderAnyRoot("/Music/Drums", ["/music"])).toBe(false);
    expect(isUnderAnyRoot("/music/Drums", ["/music"])).toBe(true);
  });
  it("rejects siblings that share a prefix and unrelated folders", () => {
    expect(isUnderAnyRoot("D:\\Audio2", ["D:\\Audio"])).toBe(false);
    expect(isUnderAnyRoot("E:\\Other", ["D:\\Audio"])).toBe(false);
    expect(isUnderAnyRoot("D:\\Audio", [])).toBe(false);
  });
});

describe("appendPathLine", () => {
  it("appends on a new line without duplicating an existing entry", () => {
    expect(appendPathLine("", "D:\\A")).toBe("D:\\A");
    expect(appendPathLine("X:\\one\n", "D:\\A")).toBe("X:\\one\nD:\\A");
    expect(appendPathLine("D:\\A", "d:/a")).toBe("D:\\A");
  });
});
