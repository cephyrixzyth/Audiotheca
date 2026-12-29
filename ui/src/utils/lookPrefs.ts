import { msg } from "../i18n";
/** Text size, density, motion and a custom accent: the look choices that sit on top of a theme. */

export const TEXT_SIZES = [
  { id: "small", name: msg("Small"), scale: 0.9 },
  { id: "default", name: msg("Default"), scale: 1 },
  { id: "large", name: msg("Large"), scale: 1.125 },
  { id: "larger", name: msg("Larger"), scale: 1.25 },
] as const;
export type TextSize = (typeof TEXT_SIZES)[number]["id"];

export const DENSITIES = [
  { id: "comfortable", name: msg("Comfortable"), hint: msg("The usual spacing.") },
  { id: "compact", name: msg("Compact"), hint: msg("Tighter spacing, so more fits on screen.") },
] as const;
export type Density = (typeof DENSITIES)[number]["id"];

export const MOTIONS = [
  { id: "system", name: msg("Follow the system"), hint: msg("Animations run unless your system asks for less motion.") },
  { id: "reduced", name: msg("Reduce motion"), hint: msg("Panels, menus and notices appear without sliding or fading.") },
] as const;
export type Motion = (typeof MOTIONS)[number]["id"];

const KEYS = {
  textSize: "audiotheca.look.textSize.v1",
  density: "audiotheca.look.density.v1",
  motion: "audiotheca.look.motion.v1",
  accent: "audiotheca.look.accent.v1",
} as const;
export const LOOK_EVENT = "audiotheca:look";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: the choice lasts for this visit.
  }
}

function pick<T extends { id: string }>(list: readonly T[], value: string | null, fallback: T["id"]): T["id"] {
  return list.some((item) => item.id === value) ? (value as T["id"]) : fallback;
}

export const readTextSize = (): TextSize => pick(TEXT_SIZES, read(KEYS.textSize), "default");
export const readDensity = (): Density => pick(DENSITIES, read(KEYS.density), "comfortable");
export const readMotion = (): Motion => pick(MOTIONS, read(KEYS.motion), "system");
export function readAccent(): string | null {
  const value = read(KEYS.accent);
  return value && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

export function applyLookPrefs(): void {
  const root = document.documentElement;
  const scale = TEXT_SIZES.find((size) => size.id === readTextSize())?.scale ?? 1;
  if (scale === 1) root.style.removeProperty("font-size");
  else root.style.fontSize = `${scale * 100}%`;
  if (readDensity() === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;
  if (readMotion() === "reduced") root.dataset.motion = "reduced";
  else delete root.dataset.motion;
}

function changed(): void {
  applyLookPrefs();
  window.dispatchEvent(new CustomEvent(LOOK_EVENT));
}

export function setTextSize(size: TextSize): void {
  write(KEYS.textSize, size === "default" ? null : size);
  changed();
}
export function setDensity(density: Density): void {
  write(KEYS.density, density === "comfortable" ? null : density);
  changed();
}
export function setMotion(motion: Motion): void {
  write(KEYS.motion, motion === "system" ? null : motion);
  changed();
}

/* ---- Custom accent ---- */

type Rgb = [number, number, number];

export function parseColor(value: string): Rgb | null {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  // Computed color-mix() values come back in this form.
  const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i);
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
  return null;
}

export function toHex([r, g, b]: Rgb): string {
  return "#" + [r, g, b].map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, "0")).join("");
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The contrast an accent needs against the theme's surfaces to be read as text. */
export const ACCENT_MIN_CONTRAST = 4.5;

export type AccentFit = { color: string; adjusted: boolean; ratio: number };

/**
 * Moves a chosen accent toward white on dark surfaces (or black on light ones) only as far
 * as it takes to read clearly on every surface given.
 */
export function fitAccent(chosen: string, surfaces: Rgb[]): AccentFit {
  const start = parseColor(chosen) ?? [255, 255, 255];
  const worst = (color: Rgb) => Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));
  if (!surfaces.length || worst(start) >= ACCENT_MIN_CONTRAST) return { color: toHex(start), adjusted: false, ratio: surfaces.length ? worst(start) : 21 };
  const dark = surfaces.reduce((sum, surface) => sum + luminance(surface), 0) / surfaces.length < 0.4;
  const target: Rgb = dark ? [255, 255, 255] : [0, 0, 0];
  let best = start;
  for (let step = 1; step <= 40; step += 1) {
    const t = step / 40;
    // Checked as the hex it will be written as, so rounding cannot drop it under the line.
    best = parseColor(toHex(start.map((c, i) => c + (target[i] - c) * t) as Rgb))!;
    if (worst(best) >= ACCENT_MIN_CONTRAST) break;
  }
  return { color: toHex(best), adjusted: true, ratio: worst(best) };
}

function resolvedColor(root: HTMLElement, variable: string): Rgb | null {
  const probe = document.createElement("span");
  probe.style.color = `var(${variable})`;
  probe.style.display = "none";
  root.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return parseColor(value);
}

/**
 * Puts the custom accent over the theme's own, after the theme has set its colors.
 * Returns how it fit, or null when the theme's own accent is in use.
 */
export function applyCustomAccent(root: HTMLElement = document.documentElement): AccentFit | null {
  const chosen = readAccent();
  if (!chosen) return null;
  const surfaces = ["--bg", "--bg-panel", "--bg-elevated"]
    .map((variable) => resolvedColor(root, variable))
    .filter((color): color is Rgb => color !== null);
  const fit = fitAccent(chosen, surfaces);
  const { color } = fit;
  root.style.setProperty("--accent", color);
  root.style.setProperty("--accent-dim", `color-mix(in srgb, ${color} 76%, var(--bg))`);
  root.style.setProperty("--accent-soft", `color-mix(in srgb, ${color} 14%, var(--bg-panel))`);
  root.style.setProperty("--accent-glow", `color-mix(in srgb, ${color} 24%, transparent)`);
  root.style.setProperty("--body-glow", `color-mix(in srgb, ${color} 6%, transparent)`);
  // Text on the accent uses the page background, which the accent already reads against.
  root.style.setProperty("--accent-contrast", "var(--bg)");
  return fit;
}

/** The accent on screen now, as a hex color (for the color picker). */
export function resolvedAccent(): string {
  const color = resolvedColor(document.documentElement, "--accent");
  return color ? toHex(color) : "#ffffff";
}

export function setCustomAccent(color: string | null): void {
  write(KEYS.accent, color);
  window.dispatchEvent(new CustomEvent(LOOK_EVENT, { detail: "accent" }));
}
