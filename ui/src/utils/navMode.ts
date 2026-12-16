/** How the left navigation is shown on a desktop-sized window. */
export type NavMode = "expanded" | "icons" | "hidden";

/** Ask the workspace frame to switch the navigation mode (detail: a NavMode, or "toggle-hidden"). */
export const NAV_MODE_EVENT = "audiotheca:nav-mode";

const MODE_KEY = "audiotheca.nav.mode";
const VISIBLE_KEY = "audiotheca.nav.lastVisible";
/** Older builds stored only collapsed ("1") or not. */
const LEGACY_KEY = "audiotheca.nav.collapsed";

function isMode(value: unknown): value is NavMode {
  return value === "expanded" || value === "icons" || value === "hidden";
}

export function readNavMode(): NavMode {
  try {
    const stored = localStorage.getItem(MODE_KEY);
    if (isMode(stored)) return stored;
    return localStorage.getItem(LEGACY_KEY) === "1" ? "icons" : "expanded";
  } catch { return "expanded"; }
}

/** The visible mode to return to when the hidden navigation is shown again. */
export function readLastVisible(): Exclude<NavMode, "hidden"> {
  try {
    const stored = localStorage.getItem(VISIBLE_KEY);
    if (stored === "expanded" || stored === "icons") return stored;
  } catch { /* storage unavailable */ }
  const mode = readNavMode();
  return mode === "hidden" ? "expanded" : mode;
}

export function storeNavMode(mode: NavMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
    if (mode !== "hidden") localStorage.setItem(VISIBLE_KEY, mode);
    localStorage.removeItem(LEGACY_KEY);
  } catch { /* storage unavailable */ }
}

export function requestNavMode(mode: NavMode | "toggle-hidden") {
  window.dispatchEvent(new CustomEvent(NAV_MODE_EVENT, { detail: mode }));
}
