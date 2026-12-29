/**
 * Studio keyboard shortcuts: every action has default keys, and people can
 * rebind them. Overrides are kept in this browser and can be exported.
 */

export type KeyAction = { id: string; label: string; keys: string[] };

export const KEY_ACTIONS: KeyAction[] = [
  { id: "play", label: "Play / pause", keys: ["Space"] },
  { id: "start", label: "Return to start", keys: ["Enter", "Home"] },
  { id: "end", label: "Go to end", keys: ["End"] },
  { id: "record", label: "Record", keys: ["R"] },
  { id: "loop", label: "Loop on / off", keys: ["L"] },
  { id: "metronome", label: "Metronome", keys: ["K"] },
  { id: "split", label: "Split at playhead", keys: ["S"] },
  { id: "crossfade", label: "Crossfade", keys: ["F"] },
  { id: "marker", label: "Add marker", keys: ["M"] },
  { id: "delete", label: "Delete clips", keys: ["Delete", "Backspace"] },
  { id: "copy", label: "Copy", keys: ["Ctrl+C"] },
  { id: "cut", label: "Cut", keys: ["Ctrl+X"] },
  { id: "paste", label: "Paste", keys: ["Ctrl+V"] },
  { id: "duplicate", label: "Duplicate", keys: ["Ctrl+D"] },
  { id: "duplicateLinked", label: "Linked copy", keys: ["Ctrl+Shift+D"] },
  { id: "unlink", label: "Unlink clips", keys: [] },
  { id: "reverse", label: "Reverse clips", keys: [] },
  { id: "selectAll", label: "Select the track's clips", keys: ["Ctrl+A"] },
  { id: "undo", label: "Undo", keys: ["Ctrl+Z"] },
  { id: "redo", label: "Redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"] },
  { id: "save", label: "Save project", keys: ["Ctrl+S"] },
  { id: "saveAs", label: "Save project as", keys: ["Ctrl+Shift+S"] },
  { id: "open", label: "Open project", keys: ["Ctrl+O"] },
  { id: "nudgeLeft", label: "Nudge left by grid", keys: ["ArrowLeft"] },
  { id: "nudgeRight", label: "Nudge right by grid", keys: ["ArrowRight"] },
  { id: "previous", label: "Previous track", keys: ["ArrowUp"] },
  { id: "next", label: "Next track", keys: ["ArrowDown"] },
  { id: "zoomIn", label: "Zoom in", keys: ["=", "+"] },
  { id: "zoomOut", label: "Zoom out", keys: ["-"] },
  { id: "insertBar", label: "Insert a bar", keys: [] },
  { id: "removeRange", label: "Remove loop range", keys: [] },
  { id: "bounceTrack", label: "Bounce track in place", keys: [] },
  { id: "sampleClip", label: "Play clip on a sampler", keys: [] },
  { id: "sliceMode", label: "Slice tool (click clips to cut, Escape ends)", keys: ["C"] },
  { id: "stampMode", label: "Stamp tool (click to place copies, Escape ends)", keys: ["P"] },
  { id: "scrub", label: "Hold to scrub at the pointer", keys: ["Tab"] },
  { id: "shiftLeft", label: "Pull everything after the playhead left", keys: ["G"] },
  { id: "shiftRight", label: "Push everything after the playhead right", keys: ["H"] },
  { id: "shiftTrackLeft", label: "Pull the track after the playhead left", keys: ["Shift+G"] },
  { id: "shiftTrackRight", label: "Push the track after the playhead right", keys: ["Shift+H"] },
  { id: "group", label: "Group clips", keys: ["Ctrl+G"] },
  { id: "ungroup", label: "Ungroup clips", keys: ["Ctrl+Shift+G"] },
  { id: "comment", label: "Comment at playhead", keys: [] },
  { id: "viewArrange", label: "Arrange view", keys: ["1"] },
  { id: "viewMix", label: "Mix view", keys: ["2"] },
  { id: "viewRoom", label: "Room view", keys: ["3"] },
];

export const KEYMAP_STORAGE = "audiotheca.studio.keys";
export type KeyOverrides = Record<string, string[]>;

const NAMES: Record<string, string> = { " ": "Space", Esc: "Escape", Del: "Delete" };

/** The combination a key event stands for, such as "Ctrl+Shift+D", or "" for a lone modifier. */
export function comboOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): string {
  if (["Control", "Shift", "Alt", "Meta", "OS"].includes(e.key)) return "";
  let key = NAMES[e.key] ?? e.key;
  const letter = /^[a-z]$/i.test(key);
  if (key.length === 1) key = key.toUpperCase();
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // Shift is part of a printed symbol such as "+", so it only counts for letters and named keys.
  if (e.shiftKey && (letter || key.length > 1)) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

/** The keys for each action after the person's overrides. */
export function resolveKeys(overrides: KeyOverrides = {}): Map<string, string[]> {
  return new Map(KEY_ACTIONS.map((a) => [a.id, overrides[a.id] ?? a.keys]));
}

/** The action a combination triggers, if any. */
export function actionFor(keys: Map<string, string[]>, combo: string): string | undefined {
  if (!combo) return undefined;
  for (const [id, list] of keys) if (list.includes(combo)) return id;
  return undefined;
}

/**
 * Binds a combination to an action, taking it away from any other action.
 * Returns the new overrides and the action that lost it.
 */
export function bindKey(overrides: KeyOverrides, id: string, combo: string, replace = true): { overrides: KeyOverrides; took?: string } {
  const keys = resolveKeys(overrides);
  const next: KeyOverrides = { ...overrides };
  let took: string | undefined;
  for (const [other, list] of keys)
    if (other !== id && list.includes(combo)) {
      next[other] = list.filter((k) => k !== combo);
      took = other;
    }
  const own = keys.get(id) ?? [];
  next[id] = replace ? [combo] : [...own.filter((k) => k !== combo), combo];
  return { overrides: tidy(next), took };
}

export function clearKeys(overrides: KeyOverrides, id: string): KeyOverrides {
  return tidy({ ...overrides, [id]: [] });
}

export function resetKeys(overrides: KeyOverrides, id: string): KeyOverrides {
  const next = { ...overrides };
  delete next[id];
  return next;
}

/** Drops overrides that match the defaults. */
function tidy(o: KeyOverrides): KeyOverrides {
  const out: KeyOverrides = {};
  for (const a of KEY_ACTIONS) {
    const v = o[a.id];
    if (v && JSON.stringify(v) !== JSON.stringify(a.keys)) out[a.id] = v;
  }
  return out;
}

/** Reads overrides from an exported file or storage, keeping only known actions and sane keys. */
export function parseOverrides(raw: unknown): KeyOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("This is not a shortcuts file.");
  const out: KeyOverrides = {};
  const known = new Set(KEY_ACTIONS.map((a) => a.id));
  for (const [id, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(id) || !Array.isArray(keys)) continue;
    out[id] = keys.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 40).slice(0, 4);
  }
  return tidy(out);
}

export function readOverrides(): KeyOverrides {
  try {
    return parseOverrides(JSON.parse(localStorage.getItem(KEYMAP_STORAGE) || "{}"));
  } catch {
    return {};
  }
}

export function writeOverrides(o: KeyOverrides) {
  try {
    if (Object.keys(o).length) localStorage.setItem(KEYMAP_STORAGE, JSON.stringify(o));
    else localStorage.removeItem(KEYMAP_STORAGE);
  } catch {
    /* storage unavailable */
  }
}

/** A readable form of a combination: "Ctrl+Shift+D", "←", "Space". */
export function showCombo(combo: string) {
  return combo.replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("ArrowUp", "↑").replace("ArrowDown", "↓").replace("Backspace", "⌫");
}
