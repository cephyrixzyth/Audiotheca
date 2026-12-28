import { accountNamespace } from "../account/prefsSync";
import type { Project } from "./session";
import { migrateLegacy } from "./model";
import type { Session } from "./model";
import { encodeManifest, parseSession } from "./validate";

type SavedProject = { revision: number; project: Project | Session };
type Snapshot = { session: Session; assets: Map<string, Blob>; revision: number };
class NewerVersion extends Error {}
export class StudioStore {
  revision = 0;
  private readable?: { revision: number; project: Session };
  private storedIds?: Set<IDBValidKey>;
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(private db: IDBDatabase) {}

  static async open(): Promise<StudioStore> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("audiotheca.spatial-studio" + accountNamespace(), 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("sessions");
        request.result.createObjectStore("audio");
      };
      request.onsuccess = () => resolve(new StudioStore(request.result));
      request.onerror = () => reject(request.error);
    });
  }

  async read(decode?: (session: Session, assets: Map<string, Blob>) => Promise<void>) {
    let warning = "";
    const load = async (slot: "current" | "previous") => {
      const snapshot = await this.readSlot(slot);
      if (snapshot) {
        const { session, assets, revision } = snapshot;
        await decode?.(session, assets);
        this.readable = { revision, project: session };
      }
      return snapshot;
    };
    let snapshot: Snapshot | undefined;
    try {
      snapshot = await load("current");
    } catch (e) {
      if (e instanceof NewerVersion) throw e;
      warning = e instanceof Error ? e.message : String(e);
    }
    if (!snapshot) {
      snapshot = await load("previous");
      if (!snapshot && warning) throw new Error(warning);
      if (snapshot) warning = "Recovered the previous device autosave. " + (warning || "The latest revision was missing.");
    }
    return { session: snapshot?.session, assets: snapshot?.assets ?? new Map<string, Blob>(), warning };
  }

  private readSlot(slot: "current" | "previous"): Promise<Snapshot | undefined> {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(["sessions", "audio"]);
      const read = transaction.objectStore("sessions").get(slot);
      const assets = new Map<string, Blob>();
      let session: Session | undefined;
      let error: Error | undefined;
      read.onsuccess = () => {
        const saved = read.result as SavedProject | undefined;
        // Compare against the actual head even when recovering its predecessor.
        if (slot === "current") this.revision = saved?.revision ?? 0;
        if (!saved) return;
        try {
          if (Number(saved.project.version) > 2) throw new NewerVersion("This session needs a newer Audiotheca.");
          if (saved.project.version === 1) session = migrateLegacy(saved.project);
          else if (saved.project.version === 2) session = parseSession(saved.project);
          else throw new Error("Invalid device autosave.");
        } catch (e) {
          error = e instanceof Error ? e : new Error(String(e));
          transaction.abort();
          return;
        }
        for (const source of session.sources) {
          if (source.voice) continue;
          const asset = transaction.objectStore("audio").get(source.id);
          asset.onsuccess = () => {
            if (asset.result instanceof Blob && asset.result.size) assets.set(source.id, asset.result);
            else {
              error = new Error("Saved audio is missing for " + source.name);
              transaction.abort();
            }
          };
        }
      };
      transaction.oncomplete = () => resolve(session && { session, assets, revision: read.result.revision });
      transaction.onabort = () => reject(error ?? transaction.error);
    });
  }

  async save(project: Session, assets: Map<string, Blob>) {
    // Pin only this save's blobs. Undo history may evict their sources before
    // the queued transaction starts, and the editor can then trim its maps.
    const pinned = new Map<string, Blob>();
    for (const source of project.sources) {
      if (source.voice) continue;
      const blob = assets.get(source.id);
      if (!blob?.size) throw new Error("Missing source for " + source.name);
      pinned.set(source.id, blob);
    }
    encodeManifest(project, project.sources.map((s) => pinned.get(s.id)?.size ?? 0));
    const persist = () =>
      new Promise<void>((resolve, reject) => {
        const transaction = this.db.transaction(
          ["sessions", "audio"],
          "readwrite",
        );
        const sessions = transaction.objectStore("sessions");
        const audio = transaction.objectStore("audio");
        const stored = this.storedIds ? undefined : audio.getAllKeys();
        const current = sessions.get("current");
        const nextRevision = this.revision + 1;
        const keep = new Set<IDBValidKey>(pinned.keys());
        let error: Error | undefined;
        current.onsuccess = () => {
          const previous = current.result as SavedProject | undefined;
          if ((previous?.revision ?? 0) !== this.revision) {
            error = new Error(
              "Another window changed this session. Reopen the studio before saving again.",
            );
            transaction.abort();
            return;
          }
          // Rotate both manifests and their shared blob set atomically. Never
          // replace a readable fallback with the damaged head we skipped.
          if (this.readable) {
            sessions.put(this.readable, "previous");
            for (const source of this.readable.project.sources) if (!source.voice) keep.add(source.id);
          }
          const existing = this.storedIds ?? new Set(stored!.result);
          for (const [id, blob] of pinned) if (!existing.has(id)) audio.put(blob, id);
          for (const id of existing) if (!keep.has(id)) audio.delete(id);
          sessions.put({ revision: nextRevision, project }, "current");
        };
        transaction.oncomplete = () => {
          this.revision = nextRevision;
          this.readable = { revision: nextRevision, project };
          this.storedIds = keep;
          resolve();
        };
        transaction.onabort = () =>
          reject(
            error ??
              transaction.error ??
              new Error("Could not save this session."),
          );
      });
    const pending = this.queue.then(persist, persist);
    this.queue = pending;
    return pending;
  }

  close() {
    void this.queue.catch(() => undefined).then(() => this.db.close());
  }
}
