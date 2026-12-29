/** Saved Studio preferences and small file helpers shared by the Studio screen. */
import type { GridSize } from "../../studio/model";
import type { StudioView as View } from "../../studio/layout";
import { ROOM_CONSOLE_IDS, type RoomConsoleId } from "../../studio/roomGear";
import { DEFAULT_BOUNCE } from "./ExportPanel";
import type { BounceSettings } from "./ExportPanel";
import { TRACK_HEIGHTS } from "./Timeline";

export const audioName = /\.(wav|wave|mp3|flac|ogg|aif|aiff|m4a|opus)$/i;
export const midiName = /\.(mid|midi|smf)$/i;
export const videoName = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;
export const projectName = /\.audiotheca$/i;
export const isVideoFile = (f: { name: string; type?: string }) => videoName.test(f.name) || !!f.type?.startsWith("video/");
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const supportedFiles = "audio/*,.aif,.aiff,.flac,.ogg,.wav,.mp3,.m4a,.opus,.mid,.midi";
export const PREFS = "audiotheca.studio.prefs";

export type EditMode = "slip" | "grid" | "shuffle" | "magnet";
export type TrackHeight = keyof typeof TRACK_HEIGHTS;
export type Prefs = { view: View; editMode: EditMode; grid: GridSize; rulerMode: "bars" | "clock"; bounce: BounceSettings; inputId: string; roomConsole: RoomConsoleId; trackHeight: TrackHeight; showWaveforms: boolean };

/**
 * Saved as `rowSize` since rows learned to fit the window. An older saved "standard" was the
 * old default, so it moves to "fit"; a size someone picked on purpose is kept.
 */
export function readTrackHeight(raw: { rowSize?: unknown; trackHeight?: unknown }, fallback: TrackHeight): TrackHeight {
  const valid = (v: unknown): v is TrackHeight => typeof v === "string" && Object.hasOwn(TRACK_HEIGHTS, v);
  if (valid(raw.rowSize)) return raw.rowSize;
  if (valid(raw.trackHeight) && raw.trackHeight !== "standard") return raw.trackHeight;
  return fallback;
}

export function readPrefs(): Prefs {
  const base: Prefs = { view: "arrange", editMode: "grid", grid: "beat", rulerMode: "bars", bounce: DEFAULT_BOUNCE, inputId: "", roomConsole: "classic", trackHeight: "fit", showWaveforms: true };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS) || "{}");
    const view = raw.view === "mix" || raw.view === "room" ? raw.view : "arrange";
    return { ...base, ...raw, view, inputId: typeof raw.inputId === "string" ? raw.inputId : "",
      roomConsole: ROOM_CONSOLE_IDS.includes(raw.roomConsole) ? raw.roomConsole : base.roomConsole,
      trackHeight: readTrackHeight(raw, base.trackHeight),
      showWaveforms: typeof raw.showWaveforms === "boolean" ? raw.showWaveforms : base.showWaveforms,
      bounce: { ...DEFAULT_BOUNCE, ...(raw.bounce || {}) } };
  } catch {
    return base;
  }
}

export function downloadUrl(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  downloadUrl(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
