import { describe, expect, it } from "vitest";
import { storageKeyFor } from "./prefsSync";

describe("storageKeyFor", () => {
  it("keeps the first account and the local workspace on the shared settings", () => {
    expect(storageKeyFor({ kind: "local", id: null, username: "", display_name: "", role: "admin", owner: true })).toBe("local");
    expect(storageKeyFor({ kind: "user", id: 1, username: "chris", display_name: "Chris", role: "admin", owner: true })).toBe("local");
  });
  it("gives every other account its own settings", () => {
    expect(storageKeyFor({ kind: "user", id: 7, username: "sam", display_name: "Sam", role: "member", owner: false })).toBe("u7");
  });
});
