import { pathKey } from "./pathKey";

/** Windows and UNC paths compare case-insensitively; POSIX paths are case-sensitive. */
function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:/.test(path) || path.includes("\\");
}

function trimmedKey(path: string, foldCase: boolean): string {
  const slashes = foldCase ? pathKey(path) : path.replace(/\\/g, "/").trim();
  return slashes.replace(/\/+$/, "");
}

/** True when `path` is one of `roots` or inside one (separator-insensitive; case-insensitive on Windows). */
export function isUnderAnyRoot(path: string, roots: string[]): boolean {
  const foldCase = isWindowsPath(path);
  const key = trimmedKey(path, foldCase);
  return roots.some((root) => {
    const base = trimmedKey(root, foldCase);
    return Boolean(base) && (key === base || key.startsWith(base + "/"));
  });
}

/** Add `path` as a new line of a newline-separated path list unless it is already listed. */
export function appendPathLine(list: string, path: string): string {
  const lines = list.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const foldCase = isWindowsPath(path);
  if (lines.some((line) => trimmedKey(line, foldCase) === trimmedKey(path, foldCase))) return lines.join("\n");
  return [...lines, path].join("\n");
}
