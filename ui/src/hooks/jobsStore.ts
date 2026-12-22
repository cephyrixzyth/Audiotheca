import type { JobSnapshot } from "../types";

export const ACTIVE_JOB_STATUSES = ["running", "paused", "pause_pending", "stop_pending"];
export const isActiveJob = (job: JobSnapshot) => ACTIVE_JOB_STATUSES.includes(job.status);

const ACTIVE_MS = 2500;
const IDLE_MS = 5000;

type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

/**
 * One poll of the job list shared by every component that needs it.
 *
 * Polling runs only while something is subscribed, faster while a scan is
 * active. The list is `null` until the first answer; a failed request keeps
 * the last known list, because "could not ask" does not mean "no scan".
 */
export function createJobsStore(
  fetchJobs: () => Promise<JobSnapshot[]>,
  timers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
) {
  let jobs: JobSnapshot[] | null = null;
  let timer: unknown;
  let running = false;
  let generation = 0;
  const listeners = new Set<() => void>();

  const schedule = () => {
    timers.clear(timer);
    timer = running ? timers.set(() => void poll(), jobs?.some(isActiveJob) ? ACTIVE_MS : IDLE_MS) : undefined;
  };

  async function poll(): Promise<void> {
    const mine = ++generation;
    timers.clear(timer);
    try {
      const next = await fetchJobs();
      if (mine !== generation) return;
      jobs = next;
      listeners.forEach((listener) => listener());
    } catch {
      // Keep the last known list.
    }
    if (mine === generation) schedule();
  }

  const setRunning = (next: boolean) => {
    if (running === next) return;
    running = next;
    if (running) void poll();
    else {
      generation++;
      timers.clear(timer);
    }
  };

  return {
    getSnapshot: () => jobs,
    /** Ask now, for example right after starting or stopping a scan. */
    refresh: () => (running ? poll() : Promise.resolve()),
    /** Stop while the tab is hidden, resume (and ask at once) when it is shown. */
    setPaused: (paused: boolean) => setRunning(!paused && listeners.size > 0),
    subscribe: (listener: () => void, { paused = false } = {}) => {
      listeners.add(listener);
      setRunning(!paused);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) setRunning(false);
      };
    },
  };
}
