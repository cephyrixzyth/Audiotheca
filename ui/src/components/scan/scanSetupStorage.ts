import { FLOW_PRESET_STORAGE, FLOW_PRESETS } from "../../flows/scanFlow";

export const REFERENCE_ROOTS_STORAGE = "audiotheca.reference_roots";
export const REFERENCE_MODE_STORAGE = "audiotheca.reference_mode";

export function loadInitialReferenceRoots(): string {
  try {
    return localStorage.getItem(REFERENCE_ROOTS_STORAGE) || "";
  } catch {
    return "";
  }
}

export function loadInitialReferenceMode(): boolean {
  try {
    return localStorage.getItem(REFERENCE_MODE_STORAGE) === "keep_reference";
  } catch {
    return false;
  }
}
export function loadInitialSkipPhases(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem("audiotheca.scanFlowDraft.v1") ?? "null");
    if (Array.isArray(saved?.skipPhases) && saved.skipPhases.every((phase: unknown) => typeof phase === "string")) return saved.skipPhases;
    const presetId = localStorage.getItem(FLOW_PRESET_STORAGE) || "almost_full";
    return FLOW_PRESETS.find((p) => p.id === presetId)?.skipPhases ?? ["malware_scan"];
  } catch {
    return ["malware_scan"];
  }
}

export function loadInitialPauseBetweenPhases(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem("audiotheca.scanFlowDraft.v1") ?? "null");
    if (typeof saved?.pauseBetweenPhases === "boolean") return saved.pauseBetweenPhases;
    const presetId = localStorage.getItem(FLOW_PRESET_STORAGE) || "almost_full";
    return FLOW_PRESETS.find((p) => p.id === presetId)?.pauseBetweenPhases ?? false;
  } catch {
    return false;
  }
}
