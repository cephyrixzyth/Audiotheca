import { accountNamespace } from "../account/prefsSync";
import type { Project } from "./session";
import { migrateLegacy } from "./model";
import type { Session } from "./model";
import { parseSession } from "./validate";

type SavedProject = { revision: number; project: Project | Session };
export class StudioStore {
  revision = 0;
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

  async read(): Promise<{ session?: Session; assets: Map<string, Blob> }> {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(["sessions", "audio"]);
      const read = transaction.objectStore("sessions").get("current");
      const assets = new Map<string, Blob>();
      let session: Session | undefined;
      let error: Error | undefined;
      read.onsuccess = () => {
        const saved = read.result as SavedProject | undefined;
        if (!saved) return;
        try {
          if (saved.project.version === 1) session = migrateLegacy(saved.project);
          else if (saved.project.version === 2) session = parseSession(saved.project);
          else throw new Error("This session needs a newer Audiotheca.");
        } catch (e) {
          error = e instanceof Error ? e : new Error(String(e));
          transaction.abort();
          return;
        }
        this.revision = saved.revision;
        for (const source of session.sources) {
          if (source.voice) continue;
          const asset = transaction.objectStore("audio").get(source.id);
          asset.onsuccess = () => {
            if (asset.result instanceof Blob) assets.set(source.id, asset.result);
            else {
              error = new Error("Saved audio is missing for " + source.name);
              transaction.abort();
            }
          };
        }
      };
      transaction.oncomplete = () => resolve({ session, assets });
      transaction.onabort = () => reject(error ?? transaction.error);
    });
  }

  save(project: Session, assets: Map<string, Blob>) {
    const persist = () =>
      new Promise<void>((resolve, reject) => {
        const transaction = this.db.transaction(
          ["sessions", "audio"],
          "readwrite",
        );
        const sessions = transaction.objectStore("sessions");
        const audio = transaction.objectStore("audio");
        const current = sessions.get("current");
        const nextRevision = this.revision + 1;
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
          const previousIds = new Set(
            !previous
              ? []
              : previous.project.version === 2
                ? previous.project.sources.map((x) => x.id)
                : previous.project.tracks.map((t) => t.id),
          );
          const keep = new Set(project.sources.map((x) => x.id));
          for (const source of project.sources) {
            if (source.voice || previousIds.has(source.id)) continue;
            const blob = assets.get(source.id);
            if (!blob) {
              error = new Error("Missing source for " + source.name);
              transaction.abort();
              return;
            }
            audio.put(blob, source.id);
          }
          for (const id of previousIds) if (!keep.has(id)) audio.delete(id);
          sessions.put({ revision: nextRevision, project }, "current");
        };
        transaction.oncomplete = () => {
          this.revision = nextRevision;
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
