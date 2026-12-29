import { useSyncExternalStore } from "react";
import { DEFAULT_LANGUAGE, normalizeLanguage, type LanguageCode } from "./languages";

/** English text to its translation. English itself needs no catalog: the text is the key. */
export type Catalog = Readonly<Record<string, string>>;
export type Vars = Readonly<Record<string, string | number>>;

/** The person's own choice; empty means "use the server's default". Synced per account like other prefs. */
export const LANGUAGE_KEY = "audiotheca.language";
export const LANGUAGE_EVENT = "audiotheca:language";

const loaders: Partial<Record<LanguageCode, () => Promise<{ default: Catalog }>>> = {
  "en-GB": () => import("./catalogs/en-GB"),
  "es-ES": () => import("./catalogs/es-ES"),
  "es-MX": () => import("./catalogs/es-MX"),
  "fr-FR": () => import("./catalogs/fr-FR"),
  "fr-CA": () => import("./catalogs/fr-CA"),
  "de-DE": () => import("./catalogs/de-DE"),
  "it-IT": () => import("./catalogs/it-IT"),
  "pt-BR": () => import("./catalogs/pt-BR"),
  "pt-PT": () => import("./catalogs/pt-PT"),
  "nl-NL": () => import("./catalogs/nl-NL"),
  "pl-PL": () => import("./catalogs/pl-PL"),
  "sv-SE": () => import("./catalogs/sv-SE"),
  "ja-JP": () => import("./catalogs/ja-JP"),
  "ko-KR": () => import("./catalogs/ko-KR"),
  "zh-CN": () => import("./catalogs/zh-CN"),
  "zh-TW": () => import("./catalogs/zh-TW"),
};

const ENGLISH: Catalog = {};
let active: LanguageCode = DEFAULT_LANGUAGE;
let catalog: Catalog = ENGLISH;

let serverDefault: LanguageCode = DEFAULT_LANGUAGE;
let version = 0;
let request = 0;
const listeners = new Set<() => void>();

function notify() {
  version += 1;
  for (const listener of listeners) listener();
  window.dispatchEvent(new CustomEvent(LANGUAGE_EVENT, { detail: active }));
}

/** Mark English text for translation where it is defined (menus, option lists); call t() on it where it is shown. */
export const msg = <T extends string>(text: T): T => text;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** Translate English text into the active language; untranslated text stays English. */
export function t(text: string, vars?: Vars): string {
  return fill(catalog[text] ?? text, vars);
}

export function currentLanguage(): LanguageCode {
  return active;
}

export function serverDefaultLanguage(): LanguageCode {
  return serverDefault;
}

export function readLanguagePref(): LanguageCode | null {
  try {
    return normalizeLanguage(localStorage.getItem(LANGUAGE_KEY));
  } catch {
    return null;
  }
}

/** The language to show: the person's own choice, else the server default. */
export function resolveLanguage(pref: LanguageCode | null = readLanguagePref(), fallback: LanguageCode = serverDefault): LanguageCode {
  return pref ?? fallback;
}

async function loadCatalog(code: LanguageCode): Promise<Catalog> {
  const loader = loaders[code];
  if (!loader) return ENGLISH;
  try {
    return (await loader()).default;
  } catch {
    // A catalog that fails to load leaves the app in English rather than broken.
    return ENGLISH;
  }
}

/** Load and show the resolved language. Safe to call often; the newest call wins. */
export async function applyLanguage(): Promise<LanguageCode> {
  const code = resolveLanguage();
  const ticket = ++request;
  const next = await loadCatalog(code);
  if (ticket !== request) return active;
  const changed = code !== active || next !== catalog;
  active = code;
  catalog = next;
  document.documentElement.lang = code;
  if (changed) notify();
  return code;
}

export function setServerDefaultLanguage(value: unknown): Promise<LanguageCode> {
  serverDefault = normalizeLanguage(value) ?? DEFAULT_LANGUAGE;
  return applyLanguage();
}

/** Save the person's own choice (null = follow the server default) and switch to it. */
export function setLanguagePref(code: LanguageCode | null): Promise<LanguageCode> {
  try {
    if (code) localStorage.setItem(LANGUAGE_KEY, code);
    else localStorage.removeItem(LANGUAGE_KEY);
  } catch {
    // Private mode: the choice still applies to this visit.
  }
  return applyLanguage();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** t() for components: re-renders the component when the language changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribe, () => version, () => version);
  return t;
}

export function useLanguage(): LanguageCode {
  useSyncExternalStore(subscribe, () => version, () => version);
  return active;
}

/** For tests: switch catalogs without a loader. */
export function _setCatalogForTests(code: LanguageCode, next: Catalog) {
  active = code;
  catalog = next;
  notify();
}
