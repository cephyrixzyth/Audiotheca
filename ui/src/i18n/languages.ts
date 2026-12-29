/**
 * The languages Audiotheca ships. `base` points a regional version at the
 * language it builds on; a regional catalog only holds what differs.
 * Keep the codes in step with api/server_settings.py.
 */
export type LanguageCode =
  | "en-US" | "en-GB"
  | "es-ES" | "es-MX"
  | "fr-FR" | "fr-CA"
  | "de-DE"
  | "it-IT"
  | "pt-BR" | "pt-PT"
  | "nl-NL"
  | "pl-PL"
  | "sv-SE"
  | "ja-JP"
  | "ko-KR"
  | "zh-CN" | "zh-TW";

export interface Language {
  code: LanguageCode;
  /** The name in English, for admins reading a list in another language. */
  english: string;
  /** The name as its speakers write it. */
  native: string;
  base?: LanguageCode;
}

export const DEFAULT_LANGUAGE: LanguageCode = "en-US";

export const LANGUAGES: readonly Language[] = [
  { code: "en-US", english: "English (United States)", native: "English (United States)" },
  { code: "en-GB", english: "English (United Kingdom)", native: "English (United Kingdom)", base: "en-US" },
  { code: "es-ES", english: "Spanish (Spain)", native: "Español (España)" },
  { code: "es-MX", english: "Spanish (Mexico)", native: "Español (México)", base: "es-ES" },
  { code: "fr-FR", english: "French (France)", native: "Français (France)" },
  { code: "fr-CA", english: "French (Canada)", native: "Français (Canada)", base: "fr-FR" },
  { code: "de-DE", english: "German", native: "Deutsch" },
  { code: "it-IT", english: "Italian", native: "Italiano" },
  { code: "pt-BR", english: "Portuguese (Brazil)", native: "Português (Brasil)" },
  { code: "pt-PT", english: "Portuguese (Portugal)", native: "Português (Portugal)" },
  { code: "nl-NL", english: "Dutch", native: "Nederlands" },
  { code: "pl-PL", english: "Polish", native: "Polski" },
  { code: "sv-SE", english: "Swedish", native: "Svenska" },
  { code: "ja-JP", english: "Japanese", native: "日本語" },
  { code: "ko-KR", english: "Korean", native: "한국어" },
  { code: "zh-CN", english: "Chinese (Simplified)", native: "简体中文" },
  { code: "zh-TW", english: "Chinese (Traditional)", native: "繁體中文" },
];

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code.toLowerCase(), language]));

/** Match "es-mx", "es_MX" and the like to a shipped language; null when there is none. */
export function normalizeLanguage(value: unknown): LanguageCode | null {
  const raw = String(value ?? "").trim().replace(/_/g, "-").toLowerCase();
  return raw ? BY_CODE.get(raw)?.code ?? null : null;
}

export function languageInfo(code: LanguageCode): Language {
  return BY_CODE.get(code.toLowerCase())!;
}
