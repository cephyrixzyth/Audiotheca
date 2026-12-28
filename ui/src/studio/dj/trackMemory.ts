import { CUE_SLOTS } from "./controls";
const storageKey = "audiotheca.dj.tracks";
type Memory = { cues: (number | null)[]; grid?: { bpm: number; firstBeat: number }; at: number };

function read(): Record<string, Memory> {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

export function recallTrack(key: string, duration: number) {
  const saved = read()[key];
  const cues = Array.from({ length: CUE_SLOTS.length }, (_, index) => {
    const cue = saved?.cues?.[index];
    return typeof cue === "number" && cue >= 0 && cue < duration ? cue : null;
  });
  const grid = saved?.grid;
  return { cues, grid: grid && grid.bpm >= 30 && grid.bpm <= 300 &&
    Number.isFinite(grid.firstBeat) && grid.firstBeat >= 0 && grid.firstBeat < duration ? grid : undefined };
}

export function rememberTrack(key: string, cues: Memory["cues"], grid: Memory["grid"]) {
  try {
    const all = { ...read(), [key]: { cues, grid, at: Date.now() } };
    const newest = Object.entries(all).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, 500);
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // Storage is optional. The loaded decks remain usable.
  }
}
