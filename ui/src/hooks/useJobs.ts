import { useSyncExternalStore } from "react";
import { fetchJobs } from "../api/jobs";
import type { JobSnapshot } from "../types";
import { createJobsStore, isActiveJob } from "./jobsStore";

const store = createJobsStore(fetchJobs);

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => store.setPaused(document.hidden));
}

const subscribe = (listener: () => void) =>
  store.subscribe(listener, { paused: typeof document !== "undefined" && document.hidden });

/** The job list from the shared poll; `null` until the API has answered once. */
export function useJobs(): JobSnapshot[] | null {
  return useSyncExternalStore(subscribe, store.getSnapshot, store.getSnapshot);
}

/** The scan that is running or paused, if any. */
export function useActiveJob(): JobSnapshot | null {
  return useJobs()?.find(isActiveJob) ?? null;
}

export const refreshJobs = () => store.refresh();
