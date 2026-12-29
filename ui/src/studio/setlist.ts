/**
 * Setlists: ordered lists of Studio projects for a gig, kept in this
 * browser. Each song remembers where its project is (a file, a path in the
 * desktop app, or the signed-in account), notes for the stage and whether to
 * start playing when it loads.
 */
import type { ProjectTarget } from "./projectIo";

export type SetlistSong = { id: string; name: string; target: ProjectTarget; notes: string; autoplay: boolean };
export type Setlist = { id: string; name: string; songs: SetlistSong[]; /** Load the next song when one ends. */ advance: boolean; at: number };

const DB = "audiotheca-setlists";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("setlists", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function listSetlists(): Promise<Setlist[]> {
  try {
    const db = await open();
    const all = await new Promise<Setlist[]>((resolve, reject) => {
      const r = db.transaction("setlists").objectStore("setlists").getAll();
      r.onsuccess = () => resolve(r.result as Setlist[]);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return all.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

async function write(fn: (store: IDBObjectStore) => void) {
  const db = await open();
  const tx = db.transaction("setlists", "readwrite");
  fn(tx.objectStore("setlists"));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
  db.close();
}

export const saveSetlist = (list: Setlist) => write((s) => s.put({ ...list, at: Date.now() }));
export const deleteSetlist = (id: string) => write((s) => s.delete(id));

/** Moves a song up (-1) or down (+1). */
export function moveSong(list: Setlist, id: string, by: number): Setlist {
  const i = list.songs.findIndex((s) => s.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.songs.length) return list;
  const songs = [...list.songs];
  [songs[i], songs[j]] = [songs[j], songs[i]];
  return { ...list, songs };
}

/** The song after (or before) the one now loaded, if any. */
export function stepSong(list: Setlist, current: string | null, by: 1 | -1): SetlistSong | null {
  const i = current ? list.songs.findIndex((s) => s.id === current) : -1;
  if (i < 0) return by > 0 ? list.songs[0] ?? null : null;
  return list.songs[i + by] ?? null;
}

export const targetLabel = (t: ProjectTarget) => (t.kind === "path" ? t.path : t.kind === "account" ? "Saved in your account" : "File picked in this browser");
