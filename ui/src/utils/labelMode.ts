import { msg } from "../i18n";
/** How much label text the workspace shows: always, only on hover or focus, or never. */
export const LABEL_MODES = [
  { id: "shown", name: msg("Shown"), hint: msg("Panel descriptions and button text are always visible.") },
  { id: "hover", name: msg("On hover or focus"), hint: msg("They appear when you point at or tab to a panel or button.") },
  { id: "hidden", name: msg("Hidden"), hint: msg("Icons and titles only. Screen readers and tooltips still give every name.") },
] as const;
export type LabelMode = (typeof LABEL_MODES)[number]["id"];

const KEY = "audiotheca.labels.v1";
export const LABEL_MODE_EVENT = "audiotheca:label-mode";

export function readLabelMode(): LabelMode {
  try {
    const value = localStorage.getItem(KEY);
    return LABEL_MODES.some((mode) => mode.id === value) ? (value as LabelMode) : "shown";
  } catch {
    return "shown";
  }
}

export function applyLabelMode(mode: LabelMode = readLabelMode()): void {
  if (mode === "shown") delete document.documentElement.dataset.labels;
  else document.documentElement.dataset.labels = mode;
}

export function setLabelMode(mode: LabelMode): void {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Storage unavailable: the choice lasts for this visit.
  }
  applyLabelMode(mode);
  window.dispatchEvent(new CustomEvent(LABEL_MODE_EVENT, { detail: mode }));
}
