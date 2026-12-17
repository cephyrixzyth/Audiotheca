/** Pure helpers for the bulk tag editor, kept apart from React so they can be tested. */

export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const tag = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

export function sameTags(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((tag, i) => tag === right[i]);
}

export interface TagRow {
  path: string;
  name: string;
  before: string[];
  text: string;
}

/** Rows whose tags change, grouped by their new tag list so each group is one request. */
export function tagChanges(rows: TagRow[]): Array<{ paths: string[]; tags: string[] }> {
  const groups = new Map<string, { paths: string[]; tags: string[] }>();
  for (const row of rows) {
    const after = parseTags(row.text);
    if (sameTags(after, row.before)) continue;
    const key = [...after].sort().join("\n");
    const group = groups.get(key) ?? { paths: [], tags: after };
    group.paths.push(row.path);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Add tags to every row's text (no duplicates) or remove them from it. */
export function editAll(rows: TagRow[], add: string[], remove: string[]): TagRow[] {
  const drop = new Set(remove);
  return rows.map((row) => {
    const tags = parseTags(row.text).filter((tag) => !drop.has(tag));
    for (const tag of add) if (!tags.includes(tag)) tags.push(tag);
    return { ...row, text: tags.join(", ") };
  });
}
