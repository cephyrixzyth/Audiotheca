import type { Marker } from "./model";

/** Quote a CSV cell when it holds a comma, quote or line break. */
function cell(text: string): string {
  const flat = text.replace(/\r?\n/g, " ");
  return /[",]/.test(flat) ? `"${flat.replace(/"/g, '""')}"` : flat;
}

/**
 * Session markers as a two-column CSV (time in seconds, name), sorted by time.
 * Eidolarium's cue list reads this with "Import markers", making one cue per
 * song section, and most DAWs and spreadsheets read it too.
 */
export function markersCsv(markers: readonly Marker[]): string {
  const rows = [...markers]
    .filter((marker) => Number.isFinite(marker.time) && marker.time >= 0)
    .sort((a, b) => a.time - b.time)
    .map((marker) => `${Number(marker.time.toFixed(3))},${cell(marker.name)}`);
  return ["time,name", ...rows].join("\n") + "\n";
}

/** Audacity label track text: start, end and name separated by tabs. */
export function markersAudacity(markers: readonly Marker[]): string {
  return [...markers]
    .filter((marker) => Number.isFinite(marker.time) && marker.time >= 0)
    .sort((a, b) => a.time - b.time)
    .map((marker) => {
      const t = marker.time.toFixed(6);
      return `${t}\t${t}\t${marker.name.replace(/[\t\r\n]+/g, " ")}`;
    })
    .join("\n") + "\n";
}

/** A file name for a session's marker export. */
export function markerFileName(sessionName: string, ext: "csv" | "txt"): string {
  const base = sessionName.replace(/[^\p{L}\p{N} ._-]/gu, "_").trim() || "session";
  return `${base} markers.${ext}`;
}

/** A DJ deck's hot cues as markers named "Cue 1" to "Cue 4", skipping empty slots. */
export function hotCueMarkers(cues: readonly (number | null)[]): Marker[] {
  return cues.flatMap((time, index) => time === null ? [] : [{ id: `cue-${index + 1}`, time, name: `Cue ${index + 1}` }]);
}
