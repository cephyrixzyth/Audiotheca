/** Finding the audio an imported project refers to: inside the file, among added files, or in the library. */
import { baseName } from "./types";
import type { ImportedProject, MediaRef } from "./types";

export type MediaStatus = {
  ref: MediaRef;
  from: "embedded" | "added" | "library" | "missing";
  file?: File;
  libraryPath?: string;
};

export function uniqueMedia(p: ImportedProject): MediaRef[] {
  const out = new Map<string, MediaRef>();
  for (const t of p.tracks) for (const c of t.clips) if (c.kind === "audio") out.set(c.media.key, c.media);
  return [...out.values()];
}

const norm = (s: string) => s.normalize("NFC").toLowerCase();

/** Matches each referenced file to an added file: same path ending first, then the same name. */
export function matchMedia(p: ImportedProject, files: File[], previous: MediaStatus[] = []): MediaStatus[] {
  const byName = new Map<string, File[]>();
  for (const f of files) {
    const n = norm(f.name);
    byName.set(n, [...(byName.get(n) ?? []), f]);
  }
  return uniqueMedia(p).map((ref) => {
    if (ref.data) return { ref, from: "embedded" };
    const candidates = byName.get(norm(ref.name)) ?? [];
    const path = norm((ref.path ?? ref.name).replace(/\\/g, "/"));
    const file =
      candidates.find((f) => {
        const rel = norm((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
        return path.endsWith(rel) || rel.endsWith(path.split("/").slice(-2).join("/"));
      }) ?? candidates[0];
    if (file) return { ref, from: "added", file };
    const old = previous.find((s) => s.ref.key === ref.key && s.from === "library");
    return old ?? { ref, from: "missing" };
  });
}

/** Looks up missing files in the library by exact file name. */
export async function findInLibrary(statuses: MediaStatus[], search: (name: string) => Promise<{ name: string; path: string }[]>, progress?: (done: number, total: number) => void): Promise<MediaStatus[]> {
  const missing = statuses.filter((s) => s.from === "missing");
  let done = 0;
  const out = [...statuses];
  for (const s of missing) {
    try {
      const hits = await search(baseName(s.ref.name).replace(/\.[^.]+$/, ""));
      const hit = hits.find((h) => norm(h.name) === norm(s.ref.name));
      if (hit) out[out.indexOf(s)] = { ...s, from: "library", libraryPath: hit.path };
    } catch {
      /* the library is optional */
    }
    progress?.(++done, missing.length);
  }
  return out;
}
