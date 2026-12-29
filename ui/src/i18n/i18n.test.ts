import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { LANGUAGES, normalizeLanguage } from "./languages";
import { resolveLanguage } from "./index";

const SRC = join(__dirname, "..");
const CATALOGS = join(__dirname, "catalogs");

/** Every English text passed to t("…") or msg("…") in a file that imports the translation layer. */
function sourceKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "catalogs") walk(path);
        continue;
      }
      if (!/\.tsx?$/.test(name) || name.includes(".test.")) continue;
      const text = readFileSync(path, "utf8");
      if (!/from "[./]*\/?i18n"/.test(text)) continue;
      for (const match of text.matchAll(/(?<![\w.])(?:t|tl|msg)\(\s*("(?:[^"\\]|\\.)*")/g)) {
        const key = JSON.parse(match[1]) as string;
        if (!keys.has(key)) keys.set(key, relative(SRC, path));
      }
    }
  };
  walk(SRC);
  return keys;
}

async function catalog(code: string): Promise<Record<string, string>> {
  return (await import(`./catalogs/${code}.ts`)).default as Record<string, string>;
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
// Regional versions that only hold what differs from the language they build on.
const PARTIAL = new Set(LANGUAGES.filter((language) => language.base).map((language) => language.code));

describe("translations", () => {
  const keys = sourceKeys();

  it("finds the marked text", () => {
    expect(keys.size).toBeGreaterThan(300);
  });

  it("ships a catalog for every language but American English, and nothing else", () => {
    const files = readdirSync(CATALOGS).map((name) => name.replace(/\.ts$/, "")).sort();
    expect(files).toEqual(LANGUAGES.map((language) => language.code).filter((code) => code !== "en-US").sort());
  });

  for (const language of LANGUAGES.filter((item) => item.code !== "en-US")) {
    it(`${language.code} translates every marked text and keeps its placeholders`, async () => {
      const entries = await catalog(language.code);
      const stale = Object.keys(entries).filter((key) => !keys.has(key));
      expect(stale, "text no longer in the app").toEqual([]);
      if (!PARTIAL.has(language.code)) {
        const missing = [...keys.keys()].filter((key) => !(key in entries));
        expect(missing, "text with no translation").toEqual([]);
      }
      const broken = Object.entries(entries).filter(([key, value]) => placeholders(key).join() !== placeholders(value).join());
      expect(broken, "placeholders must match the English").toEqual([]);
    });
  }
});

describe("language choice", () => {
  it("matches tags loosely", () => {
    expect(normalizeLanguage("es_mx")).toBe("es-MX");
    expect(normalizeLanguage("ZH-tw")).toBe("zh-TW");
    expect(normalizeLanguage("xx-YY")).toBeNull();
    expect(normalizeLanguage("")).toBeNull();
  });

  it("uses the person's own choice, else the server default", () => {
    expect(resolveLanguage("de-DE", "fr-FR")).toBe("de-DE");
    expect(resolveLanguage(null, "fr-FR")).toBe("fr-FR");
  });
});
