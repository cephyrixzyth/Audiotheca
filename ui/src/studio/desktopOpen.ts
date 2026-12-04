/**
 * Files the desktop app was asked to open. Kept apart from the rest of Studio so the
 * app shell can listen without loading Studio.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../platform";

/** Window event sent when the desktop app is asked to open a project (the paths wait in the queue). */
export const STUDIO_OPEN_EVENT = "audiotheca:studio-open";
const queued: string[] = [];

/** Studio calls this when it is ready, to open whatever arrived before it mounted. */
export function takeQueuedOpens(): string[] {
  return queued.splice(0);
}

/**
 * Desktop only: collects files passed on the command line, by a double-click or by
 * "Open with", and calls `show` so the app can switch to Studio.
 */
export function watchDesktopOpens(show: () => void): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | undefined,
    gone = false;
  const arrive = (paths: string[]) => {
    const fresh = paths.filter((p) => typeof p === "string" && p);
    if (!fresh.length) return;
    queued.push(...fresh);
    show();
    window.dispatchEvent(new Event(STUDIO_OPEN_EVENT));
  };
  void (async () => {
    // The event only says that something arrived; the list is taken from the app so nothing opens twice.
    const unlisten = await listen("studio-open-files", () => void invoke<string[]>("take_pending_opens").then(arrive));
    if (gone) return unlisten();
    stop = unlisten;
    arrive(await invoke<string[]>("take_pending_opens"));
  })().catch(() => undefined);
  return () => {
    gone = true;
    stop?.();
  };
}
