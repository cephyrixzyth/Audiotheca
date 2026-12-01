import { pathKey } from "./pathKey";

function trimmedKey(path: string): string {
  return pathKey(path).replace(/\/+$/, "");
}

/** True when `path` is one of `roots` or inside one (separator- and case-insensitive). */
export function isUnderAnyRoot(path: string, roots: string[]): boolean {
  const key = trimmedKey(path);
  return roots.some((root) => {
    const base = trimmedKey(root);
    return Boolean(base) && (key === base || key.startsWith(base + "/"));
  });
}

/** Add `path` as a new line of a newline-separated path list unless it is already listed. */
export function appendPathLine(list: string, path: string): string {
  const lines = list.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.some((line) => trimmedKey(line) === trimmedKey(path))) return lines.join("\n");
  return [...lines, path].join("\n");
}
