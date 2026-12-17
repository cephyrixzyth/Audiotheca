/**
 * Read tags out of file names with a pattern such as "{artist} - {title}" or
 * "{title}_{bpm}bpm_{key}". Each {field} takes some of the name; "{_}" skips
 * a part. Everything else in the pattern must appear in the name as written
 * (letter case aside). The extension is ignored.
 */

const FIELD = /\{([^{}]*)\}/g;
const MAX_FIELDS = 12;

export interface NamePattern {
  fields: string[];
  regex: RegExp;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Compiles a pattern, or explains what is wrong with it. */
export function compileNamePattern(pattern: string): NamePattern | { error: string } {
  const text = pattern.trim();
  if (!text) return { error: "Type a pattern, such as {artist} - {title}." };
  const fields: string[] = [];
  let source = "";
  let last = 0;
  let previousWasField = false;
  for (const match of text.matchAll(FIELD)) {
    const literal = text.slice(last, match.index);
    if (literal) previousWasField = false;
    if (previousWasField) return { error: "Put some text between two fields, such as a space or a dash." };
    source += escape(literal);
    const name = match[1].trim();
    if (!name) return { error: "A field needs a name, such as {title}, or {_} to skip a part." };
    if (name !== "_" && fields.includes(name)) return { error: `The field {${name}} appears twice.` };
    if (name !== "_") fields.push(name);
    source += name === "_" ? "(?:.+?)" : "(.+?)";
    previousWasField = true;
    last = (match.index ?? 0) + match[0].length;
  }
  source += escape(text.slice(last));
  if (!fields.length) return { error: "Add at least one field in braces, such as {title}." };
  if (fields.length > MAX_FIELDS) return { error: `Use at most ${MAX_FIELDS} fields.` };
  if (/[{}]/.test(text.replace(FIELD, ""))) return { error: "Each { needs a matching }." };
  return { fields, regex: new RegExp("^" + source + "$", "i") };
}

/** The file name without folders or extension. */
export function stemOf(path: string): string {
  const name = path.split(/[\\/]/).pop() || path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Tags read from one file name, or null when the name does not fit the pattern. */
export function tagsFromName(path: string, pattern: NamePattern): Record<string, string> | null {
  const hit = pattern.regex.exec(stemOf(path));
  if (!hit) return null;
  const tags: Record<string, string> = {};
  pattern.fields.forEach((field, i) => {
    const value = hit[i + 1].trim();
    if (value) tags[field] = value;
  });
  return Object.keys(tags).length ? tags : null;
}

export const NAME_PATTERN_EXAMPLES = ["{artist} - {title}", "{title}_{bpm}bpm_{key}", "{pack} - {title}", "{_} - {title}"];
