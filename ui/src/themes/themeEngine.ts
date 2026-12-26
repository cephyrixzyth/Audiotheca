import { BUILTIN_THEMES, DEFAULT_THEME_ID, themeArtwork } from "./presets";
import type { ThemeExportBundle, ThemePreset, ThemeTokens } from "./types";
import { THEME_TOKEN_KEYS, WORKSPACE_STYLES } from "./types";
import { applyGear, cleanGearSkins, loadGearOverrides, resolveGear } from "./gear";
import { applyCustomAccent } from "../utils/lookPrefs";

export const ACTIVE_THEME_KEY = "audiotheca.theme.active.v1";
export const CUSTOM_THEMES_KEY = "audiotheca.theme.custom.v1";

const CSS_VAR_MAP: Record<keyof ThemeTokens, string> = {
  bg: "--bg",
  bgElevated: "--bg-elevated",
  bgHover: "--bg-hover",
  bgPanel: "--bg-panel",
  border: "--border",
  borderBright: "--border-bright",
  text: "--text",
  textMuted: "--text-muted",
  textDim: "--text-dim",
  accent: "--accent",
  accentDim: "--accent-dim",
  accentSoft: "--accent-soft",
  accentGlow: "--accent-glow",
  accentContrast: "--accent-contrast",
  success: "--success",
  warning: "--warning",
  danger: "--danger",
  ready: "--ready",
  review: "--review",
  scrollbarTrack: "--scrollbar-track",
  scrollbarThumb: "--scrollbar-thumb",
  scrollbarThumbHover: "--scrollbar-thumb-hover",
  bodyGlow: "--body-glow",
  mono: "--mono",
  sans: "--sans",
};

export function applyTheme(theme: ThemePreset): void {
  const root = document.documentElement;
  for (const key of THEME_TOKEN_KEYS) {
    root.style.setProperty(CSS_VAR_MAP[key], theme.tokens[key]);
  }
  const style = WORKSPACE_STYLES.find((style) => style === theme.workspaceStyle);
  if (style) root.dataset.workspaceStyle = style;
  else delete root.dataset.workspaceStyle;

  // Old light presets and their exported copies predate the colorScheme field.
  const artwork = themeArtwork(theme);
  const legacyLight = artwork === "paper-archive" || artwork === "graphite-light";
  root.style.colorScheme = readColorScheme(theme.colorScheme) ?? (legacyLight ? "light" : "dark");
  root.dataset.theme = theme.id;
  applyGear(resolveGear(theme.gear, loadGearOverrides()), root);
  applyCustomAccent(root);
  if (theme.id === loadActiveThemeId()) rememberBootColors(theme, root.style.colorScheme);
}

/** public/boot-theme.js reads this before first paint, so the boot screen opens in the chosen theme. */
export const BOOT_COLORS_KEY = "audiotheca.theme.boot.v1";

function rememberBootColors(theme: ThemePreset, scheme: string): void {
  try {
    const { bg, text, textMuted: muted } = theme.tokens;
    localStorage.setItem(BOOT_COLORS_KEY, JSON.stringify({ bg, text, muted, scheme }));
  } catch {
    // Storage can be unavailable; the boot screen then keeps the default colors.
  }
}

export function loadActiveThemeId(): string {
  try {
    return localStorage.getItem(ACTIVE_THEME_KEY) || DEFAULT_THEME_ID;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function saveActiveThemeId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_THEME_KEY, id);
  } catch {
    /* quota */
  }
}

export function loadCustomThemes(): ThemePreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, ThemePreset>;
    if (!parsed || typeof parsed !== "object") return [];
    return Object.values(parsed).filter((t) => t?.id && t?.tokens);
  } catch {
    return [];
  }
}

export function saveCustomThemes(themes: ThemePreset[]): void {
  const store: Record<string, ThemePreset> = {};
  for (const theme of themes) {
    store[theme.id] = { ...theme, builtIn: false };
  }
  try {
    localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(store));
  } catch {
    /* quota */
  }
}

export function getAllThemes(): ThemePreset[] {
  const custom = loadCustomThemes();
  const customIds = new Set(custom.map((t) => t.id));
  const builtins = BUILTIN_THEMES.filter((t) => !customIds.has(t.id));
  return [...builtins, ...custom];
}

export function resolveTheme(id: string): ThemePreset | null {
  return getAllThemes().find((t) => t.id === id) ?? BUILTIN_THEMES[0] ?? null;
}

export function slugifyThemeName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `custom-${base || "theme"}-${Date.now().toString(36)}`;
}

export function duplicateTheme(source: ThemePreset, name: string): ThemePreset {
  return {
    id: slugifyThemeName(name),
    name,
    description: source.description ? `Based on ${source.name}` : `Custom theme based on ${source.name}`,
    builtIn: false,
    artwork: themeArtwork(source),
    workspaceStyle: source.workspaceStyle,
    colorScheme: source.colorScheme,
    gear: source.gear ? { ...source.gear } : undefined,
    tokens: { ...source.tokens },
  };
}

export function exportThemeBundle(theme: ThemePreset): ThemeExportBundle {
  return {
    format: "audiotheca-theme",
    version: 1,
    theme: { ...theme, builtIn: false },
  };
}

export function parseThemeImport(raw: string): ThemePreset {
  const parsed: unknown = JSON.parse(raw);
  if (isRecord(parsed)) {
    if (parsed.format === "audiotheca-theme" && isRecord(parsed.theme)) {
      if (parsed.version !== undefined && parsed.version !== 1) throw new Error("Unsupported theme file version.");
      return normalizeImportedTheme(parsed.theme);
    }
    if ("tokens" in parsed && "name" in parsed) return normalizeImportedTheme(parsed);
  }
  throw new Error("Unrecognized theme file — expected audiotheca-theme JSON");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThemeTokenValue(key: keyof ThemeTokens, value: unknown): value is string {
  const property = key === "mono" || key === "sans" ? "font-family" : "color";
  return typeof value === "string" && !!value.trim() &&
    (typeof CSS === "undefined" || CSS.supports(property, value));
}

function normalizeImportedTheme(theme: Record<string, unknown>): ThemePreset {
  if (typeof theme.name !== "string" || !theme.name.trim()) throw new Error("Theme name is required");
  if (!isRecord(theme.tokens)) throw new Error("Theme tokens must be an object.");
  const tokens = { ...BUILTIN_THEMES[0].tokens };
  for (const key of THEME_TOKEN_KEYS) {
    if (!Object.hasOwn(theme.tokens, key)) continue;
    const value = theme.tokens[key];
    if (!isThemeTokenValue(key, value)) {
      throw new Error(`Invalid theme token: ${key}`);
    }
    tokens[key] = value;
  }
  const sourceId = typeof theme.id === "string" ? theme.id : "";
  const artwork = typeof theme.artwork === "string" ? theme.artwork : undefined;
  return {
    id: sourceId.startsWith("custom-") ? sourceId : slugifyThemeName(theme.name),
    name: theme.name.trim(),
    description: (typeof theme.description === "string" && theme.description.trim()) || "Imported theme",
    builtIn: false,
    artwork: themeArtwork({ id: sourceId, artwork }),
    workspaceStyle: WORKSPACE_STYLES.find((style) => style === theme.workspaceStyle),
    colorScheme: readColorScheme(theme.colorScheme),
    gear: cleanGearSkins(theme.gear),
    tokens,
  };
}

function readColorScheme(value: unknown): ThemePreset["colorScheme"] {
  return value === "light" || value === "dark" ? value : undefined;
}

export function downloadThemeJson(theme: ThemePreset): void {
  const blob = new Blob([JSON.stringify(exportThemeBundle(theme), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `audiotheca-theme-${theme.id}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Apply saved theme before React mounts to reduce flash. */
export function bootstrapTheme(): void {
  const theme = resolveTheme(loadActiveThemeId());
  if (theme) applyTheme(theme);
}
