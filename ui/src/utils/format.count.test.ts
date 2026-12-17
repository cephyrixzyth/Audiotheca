import { describe, expect, it } from "vitest";
import { count } from "./format";

describe("count", () => {
  it("uses the singular for one", () => expect(count(1, "group")).toBe("1 group"));
  it("uses the plural otherwise", () => {
    expect(count(0, "group")).toBe("0 groups");
    expect(count(3, "match")).toBe("3 matches");
    expect(count(2, "library file")).toBe("2 library files");
    expect(count(undefined, "item")).toBe("0 items");
    expect(count(2, "child", "children")).toBe("2 children");
  });
});
