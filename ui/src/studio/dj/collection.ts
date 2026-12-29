/**
 * The DJ collection: what DJ mode knows about tracks beyond the deck in hand.
 * Analysis (tempo, key, energy, phrases), cues and grids brought in from other
 * DJ software, playlists (crates), play counts and the set history. Kept in
 * IndexedDB for the signed-in account in this browser profile, with a memory
 * fallback where IndexedDB is unavailable.
 */
import { accountNamespace } from "../../account/prefsSync";
import type { MusicalKey } from "./key";
import type { Phrase } from "./energy";

export type TrackSource = "analysed" | "rekordbox" | "traktor" | "serato" | "playlist";

export type CollectionTrack = {
  /** The deck key: `lib:<library path>` for library tracks. */
  key: string;
  name: string;
  /** Library path, when the track is in the library. */
  path?: string;
  artist?: string;
  title?: string;
  duration?: number;
  bpm?: number | null;
  firstBeat?: number | null;
  musicalKey?: MusicalKey | null;
  /** 1 (ambient) to 10 (peak time). */
  energy?: number | null;
  phrases?: Phrase[];
  /** Hot cues, seconds; null for an empty slot. */
  cues?: (number | null)[];
  /** Hot cue names from other DJ software, by slot. */
  cueNames?: (string | null)[];
  /** The main (memory) cue, seconds. */
  cuePoint?: number | null;
  rating?: number;
  comment?: string;
  plays?: number;
  lastPlayed?: number;
  /** Where the cues and grid came from. */
  source?: TrackSource;
  analysedAt?: number;
  updatedAt?: number;
};

export type Crate = { id: string; name: string; source: TrackSource | "audiotheca"; tracks: string[]; updatedAt: number };

export type SetEntry = {
  trackKey: string;
  name: string;
  deck: string;
  /** When the track became audible in the mix, epoch milliseconds. */
  at: number;
  bpm: number | null;
  key: string | null;
  path?: string;
  duration?: number;
};
export type DjSet = { id: string; started: number; ended: number | null; entries: SetEntry[] };

type StoreName = "tracks" | "crates" | "sets";
const STORES: readonly StoreName[] = ["tracks", "crates", "sets"];

export type Listener = () => void;

/** Merges a partial update into a stored track; undefined fields keep the stored value. */
export function mergeTrack(stored: CollectionTrack | undefined, patch: Partial<CollectionTrack> & { key: string }): CollectionTrack {
  const next: CollectionTrack = { ...(stored ?? { key: patch.key, name: patch.name ?? patch.key }) };
  for (const [field, value] of Object.entries(patch)) {
    if (value !== undefined) (next as Record<string, unknown>)[field] = value;
  }
  next.updatedAt = Date.now();
  return next;
}

/** Splits "Artist - Title.ext" into its parts. */
export function trackParts(name: string): { artist: string; title: string } {
  const bare = name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/_/g, " ").trim();
  const split = bare.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return split ? { artist: split[1].trim(), title: split[2].trim() } : { artist: "", title: bare };
}

export const libraryKey = (path: string) => "lib:" + path;

export class DjCollection {
  readonly tracks = new Map<string, CollectionTrack>();
  readonly crates = new Map<string, Crate>();
  readonly sets = new Map<string, DjSet>();
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(private readonly db: IDBDatabase | null) {}

  /** Opens the account's collection; falls back to memory only when IndexedDB is missing or blocked. */
  static async open(): Promise<DjCollection> {
    let db: IDBDatabase | null = null;
    try {
      if (typeof indexedDB !== "undefined") {
        db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("audiotheca.dj" + accountNamespace(), 1);
          request.onupgradeneeded = () => {
            for (const store of STORES) {
              if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
            }
          };
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
          request.onblocked = () => reject(new Error("The DJ collection is open in an older tab."));
        });
      }
    } catch {
      db = null;
    }
    const collection = new DjCollection(db);
    await collection.load();
    return collection;
  }

  /** A memory-only collection, for tests and browsers without storage. */
  static memory() { return new DjCollection(null); }

  get persistent() { return this.db !== null; }

  private async load() {
    if (!this.db) return;
    const read = <T,>(store: StoreName) => new Promise<T[]>((resolve, reject) => {
      const request = this.db!.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result as T[]);
      request.onerror = () => reject(request.error);
    });
    for (const track of await read<CollectionTrack>("tracks")) if (track?.key) this.tracks.set(track.key, track);
    for (const crate of await read<Crate>("crates")) if (crate?.id) this.crates.set(crate.id, crate);
    for (const set of await read<DjSet>("sets")) if (set?.id) this.sets.set(set.id, set);
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private changed() { for (const listener of this.listeners) listener(); }

  private write(store: StoreName, entries: [string, unknown][], removals: string[] = []) {
    this.changed();
    const db = this.db;
    if (!db || (!entries.length && !removals.length)) return Promise.resolve();
    const job = this.queue.then(() => new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      const target = transaction.objectStore(store);
      for (const [key, value] of entries) target.put(value, key);
      for (const key of removals) target.delete(key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("The DJ collection write was cancelled."));
    }));
    this.queue = job.catch(() => undefined);
    return job;
  }

  track(key: string) { return this.tracks.get(key); }

  /** Adds or updates tracks. Fields left undefined keep their stored value. */
  updateTracks(patches: (Partial<CollectionTrack> & { key: string })[]) {
    const entries: [string, CollectionTrack][] = patches.map((patch) => {
      const next = mergeTrack(this.tracks.get(patch.key), patch);
      this.tracks.set(next.key, next);
      return [next.key, next];
    });
    return this.write("tracks", entries);
  }

  saveCrate(crate: Crate) {
    this.crates.set(crate.id, crate);
    return this.write("crates", [[crate.id, crate]]);
  }

  removeCrate(id: string) {
    this.crates.delete(id);
    return this.write("crates", [], [id]);
  }

  saveSet(set: DjSet) {
    this.sets.set(set.id, set);
    return this.write("sets", [[set.id, set]]);
  }

  removeSet(id: string) {
    this.sets.delete(id);
    return this.write("sets", [], [id]);
  }

  /** Forgets every set and the play counts, keeping analysis, cues and crates. */
  clearHistory() {
    const removals = [...this.sets.keys()];
    this.sets.clear();
    const tracks: [string, CollectionTrack][] = [];
    for (const track of this.tracks.values()) {
      if (!track.plays && !track.lastPlayed) continue;
      const next = { ...track, plays: 0, lastPlayed: undefined };
      this.tracks.set(track.key, next);
      tracks.push([track.key, next]);
    }
    return Promise.all([this.write("sets", [], removals), this.write("tracks", tracks)]).then(() => undefined);
  }

  /** Sets, newest first. */
  setList() { return [...this.sets.values()].sort((a, b) => b.started - a.started); }
}
