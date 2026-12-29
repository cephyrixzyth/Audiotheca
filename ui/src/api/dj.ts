import { getJson, postJson } from "./http";

export type DjTrackMarkers = {
  ok: boolean;
  source: "serato" | null;
  cues: { index: number; position: number; color: string; name: string }[];
  loops: { index: number; start: number; end: number; locked: boolean; name: string }[];
  grid: { first_beat: number; bpm: number; markers: number } | null;
  bpm_lock: boolean;
  error?: string;
};

/** Serato hot cues, saved loops and beat grid stored in a library file's tags. */
export const fetchDjTrackMarkers = (path: string) =>
  getJson<DjTrackMarkers>(`/dj/track-markers?path=${encodeURIComponent(path)}`);

export type DjResolvedPaths = { resolved: Record<string, string | null>; how: Record<string, string>; found: number; total: number };

/** Finds library files for track locations from another computer's DJ software. */
export const resolveDjPaths = (paths: string[]) => postJson<DjResolvedPaths>("/dj/resolve-paths", { paths });
