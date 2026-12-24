import { beforeEach, describe, expect, it } from "vitest";
import {
  WALKTHROUGH_STORAGE_KEY,
  WALKTHROUGH_VERSION,
  shouldOfferWalkthrough,
  storeWalkthroughOutcome,
  walkthroughSteps,
} from "./steps";

const base = { accounts: true, canSetUpSignIn: false, desktop: false };
const ids = (role: "admin" | "member", extra = {}) => walkthroughSteps({ ...base, role, ...extra }).map(s => s.id);

describe("walkthrough steps", () => {
  it("starts with the offer and ends in Help for everyone", () => {
    for (const role of ["admin", "member"] as const) {
      const list = ids(role);
      expect(list[0]).toBe("welcome");
      expect(list.at(-1)).toBe("done");
    }
  });

  it("gives admins setup, live changes and system steps, and members none of them", () => {
    const admin = ids("admin");
    const member = ids("member");
    for (const id of ["library-roots", "live-changes", "system"]) {
      expect(admin).toContain(id);
      expect(member).not.toContain(id);
    }
    expect(member).toContain("member-limits");
    expect(admin).not.toContain("member-limits");
  });

  it("shows the account step only with sign-in, and the sign-in setup step only to an admin who can turn it on", () => {
    expect(ids("member", { accounts: false })).not.toContain("account");
    expect(ids("admin", { accounts: false, canSetUpSignIn: true })).toContain("set-up-sign-in");
    expect(ids("admin", { accounts: false, canSetUpSignIn: true, desktop: true })).not.toContain("set-up-sign-in");
    expect(ids("admin")).not.toContain("set-up-sign-in");
  });

  it("has unique ids", () => {
    const list = ids("admin", { accounts: false, canSetUpSignIn: true });
    expect(new Set(list).size).toBe(list.length);
  });
});

describe("walkthrough offer", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  });

  it("is offered until finished or skipped", () => {
    expect(shouldOfferWalkthrough(false)).toBe(true);
    storeWalkthroughOutcome("skipped");
    expect(shouldOfferWalkthrough(false)).toBe(false);
    store.clear();
    storeWalkthroughOutcome("finished");
    expect(shouldOfferWalkthrough(false)).toBe(false);
  });

  it("is offered again after a newer version and never to automated browsers", () => {
    store.set(WALKTHROUGH_STORAGE_KEY, JSON.stringify({ version: WALKTHROUGH_VERSION - 1, outcome: "finished" }));
    expect(shouldOfferWalkthrough(false)).toBe(true);
    expect(shouldOfferWalkthrough(true)).toBe(false);
    store.set(WALKTHROUGH_STORAGE_KEY, "not json");
    expect(shouldOfferWalkthrough(false)).toBe(true);
  });
});
