import { describe, expect, it } from "vitest";
import type { JobSnapshot } from "../types";
import { createJobsStore } from "./jobsStore";

const job = (status: string) => ({ job_id: "j1", status }) as JobSnapshot;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(answers: Array<JobSnapshot[] | Error>) {
  let calls = 0;
  const pending: Array<{ fn: () => void; ms: number }> = [];
  const store = createJobsStore(
    () => {
      const answer = answers[Math.min(calls++, answers.length - 1)];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    { set: (fn, ms) => pending.push({ fn, ms }), clear: (h) => { if (typeof h === "number") pending[h - 1] = { fn: () => undefined, ms: -1 }; } },
  );
  return { store, pending, calls: () => calls };
}

describe("jobs store", () => {
  it("polls once for any number of subscribers and stops with the last", async () => {
    const { store, pending, calls } = harness([[job("running")]]);
    const off1 = store.subscribe(() => undefined);
    const off2 = store.subscribe(() => undefined);
    await settle();
    expect(calls()).toBe(1);
    expect(store.getSnapshot()?.[0].status).toBe("running");
    expect(pending.at(-1)?.ms).toBe(2500);
    off1();
    off2();
    pending.at(-1)?.fn(); // the queued tick was cancelled
    await settle();
    expect(calls()).toBe(1);
  });

  it("slows down when no scan is active", async () => {
    const { store, pending } = harness([[job("completed")]]);
    store.subscribe(() => undefined);
    await settle();
    expect(pending.at(-1)?.ms).toBe(5000);
  });

  it("keeps the last list when a request fails", async () => {
    const { store, pending } = harness([[job("running")], new Error("offline")]);
    let notified = 0;
    store.subscribe(() => notified++);
    await settle();
    pending.at(-1)?.fn();
    await settle();
    expect(store.getSnapshot()?.[0].status).toBe("running");
    expect(notified).toBe(1);
    expect(pending.at(-1)?.ms).toBe(2500);
  });

  it("is unknown until the first answer", () => {
    const { store } = harness([new Error("offline")]);
    store.subscribe(() => undefined);
    expect(store.getSnapshot()).toBeNull();
  });
});
