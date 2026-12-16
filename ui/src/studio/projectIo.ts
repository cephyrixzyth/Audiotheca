/**
 * Opening and saving Studio project files on every platform.
 *
 * - Desktop app: native open/save dialogs, files read and written by path, so
 *   Save overwrites the file you opened and Recent projects can reopen it.
 * - Browsers with the File System Access API (Chrome, Edge): the same, through
 *   file handles kept in IndexedDB.
 * - Other browsers: a file picker to open and a download to save.
 */
import { isTauri } from "../platform";
import { accountNamespace } from "../account/prefsSync";
import { readAccountProject, saveAccountProject } from "../api/account";
import { PROJECT_EXTENSION } from "./projectFile";

export type ProjectTarget =
  | { kind: "path"; path: string; name: string }
  | { kind: "handle"; handle: FileSystemFileHandleLike; name: string }
  /** Saved in the signed-in person's account on the Audiotheca server. */
  | { kind: "account"; id: string; name: string };
export type OpenedFile = { file: Blob; name: string; target?: ProjectTarget };
export type FileKind = { description: string; extensions: string[] };
export type RecentProject = { id: string; name: string; at: number; target: ProjectTarget };

/** The File System Access API types, which TypeScript's DOM library does not include yet. */
type FileSystemFileHandleLike = {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  queryPermission?(o: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission?(o: { mode: "read" | "readwrite" }): Promise<PermissionState>;
};
type PickerType = { description: string; accept: Record<string, string[]> };
type PickerWindow = Window & {
  showOpenFilePicker?: (o: { types?: PickerType[]; multiple?: boolean; excludeAcceptAllOption?: boolean }) => Promise<FileSystemFileHandleLike[]>;
  showSaveFilePicker?: (o: { suggestedName?: string; types?: PickerType[] }) => Promise<FileSystemFileHandleLike>;
};

export const STUDIO_PROJECT: FileKind = { description: "Audiotheca Studio project", extensions: [PROJECT_EXTENSION] };
const picker = () => window as PickerWindow;
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;
const aborted = (e: unknown) => e instanceof DOMException && e.name === "AbortError";

/** True when Open can return something Save can write back to (desktop app or File System Access). */
export function canSaveInPlace() {
  return isTauri() || typeof picker().showSaveFilePicker === "function";
}
/** True when Open shows a native picker; otherwise the caller uses an <input type="file">. */
export function hasNativeOpen() {
  return isTauri() || typeof picker().showOpenFilePicker === "function";
}

async function tauriRead(path: string): Promise<Blob> {
  const { invoke } = await import("@tauri-apps/api/core");
  const bytes = await invoke<ArrayBuffer>("read_studio_file", { path });
  return new Blob([bytes]);
}
async function tauriWrite(path: string, blob: Blob) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("write_studio_project", new Uint8Array(await blob.arrayBuffer()), { headers: { "x-studio-path": encodeURIComponent(path) } });
}

/** Shows a native open dialog. Null when cancelled or when there is no native dialog. */
export async function pickFile(kinds: FileKind[]): Promise<OpenedFile | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const all = kinds.flatMap((k) => k.extensions.map((e) => e.replace(/^\./, "")));
    const path = await open({
      multiple: false,
      directory: false,
      filters: [{ name: kinds.length === 1 ? kinds[0].description : "Projects", extensions: all }, ...(kinds.length > 1 ? kinds.map((k) => ({ name: k.description, extensions: k.extensions.map((e) => e.replace(/^\./, "")) })) : [])],
    });
    if (typeof path !== "string") return null;
    return readTarget({ kind: "path", path, name: baseName(path) });
  }
  const show = picker().showOpenFilePicker;
  if (!show) return null;
  try {
    const [handle] = await show.call(window, {
      multiple: false,
      types: kinds.map((k) => ({ description: k.description, accept: { "application/octet-stream": k.extensions } })),
    });
    if (!handle) return null;
    return { file: await handle.getFile(), name: handle.name, target: { kind: "handle", handle, name: handle.name } };
  } catch (e) {
    if (aborted(e)) return null;
    throw e;
  }
}

export async function readTarget(target: ProjectTarget): Promise<OpenedFile> {
  if (target.kind === "account") return { file: await readAccountProject(target.id), name: target.name, target };
  if (target.kind === "path") return { file: await tauriRead(target.path), name: target.name, target };
  const h = target.handle;
  if (h.queryPermission && (await h.queryPermission({ mode: "read" })) !== "granted" && h.requestPermission && (await h.requestPermission({ mode: "read" })) !== "granted")
    throw new Error("Audiotheca was not allowed to read " + target.name + ".");
  return { file: await h.getFile(), name: h.name, target };
}

/**
 * Writes a project. With a target it overwrites that file (Save); without one it asks
 * where (Save as). Returns where it saved, "downloaded" when the browser can only
 * download, or null when the person cancelled.
 */
export async function writeProject(blob: Blob, suggested: string, target?: ProjectTarget): Promise<ProjectTarget | "downloaded" | null> {
  if (target?.kind === "account") return saveToAccount(blob, target.name, target.id);
  if (isTauri()) {
    let path = target?.kind === "path" ? target.path : null;
    if (!path) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      path = await save({ defaultPath: suggested, filters: [{ name: STUDIO_PROJECT.description, extensions: [PROJECT_EXTENSION.slice(1)] }] });
      if (!path) return null;
      if (!path.toLowerCase().endsWith(PROJECT_EXTENSION)) path += PROJECT_EXTENSION;
    }
    await tauriWrite(path, blob);
    return { kind: "path", path, name: baseName(path) };
  }
  const show = picker().showSaveFilePicker;
  if (!show) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = suggested;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return "downloaded";
  }
  try {
    let handle = target?.kind === "handle" ? target.handle : null;
    if (handle?.queryPermission && (await handle.queryPermission({ mode: "readwrite" })) !== "granted") {
      if (!handle.requestPermission || (await handle.requestPermission({ mode: "readwrite" })) !== "granted") handle = null;
    }
    handle ??= await show.call(window, { suggestedName: suggested, types: [{ description: STUDIO_PROJECT.description, accept: { "application/octet-stream": [PROJECT_EXTENSION] } }] });
    const out = await handle.createWritable();
    await out.write(blob);
    await out.close();
    return { kind: "handle", handle, name: handle.name };
  } catch (e) {
    if (aborted(e)) return null;
    throw e;
  }
}

const projectName = (name: string) => name.replace(new RegExp(PROJECT_EXTENSION.replace(".", "\\.") + "$", "i"), "") || "Untitled project";

/** Saves to the signed-in account: a new project, or over `id` when given. */
export async function saveToAccount(blob: Blob, name: string, id?: string): Promise<ProjectTarget> {
  const saved = await saveAccountProject(blob, projectName(name), id);
  return { kind: "account", id: saved.id, name: saved.name };
}

/* ---------------- Recent projects ---------------- */

const RECENT_LIMIT = 8;
function recentDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("audiotheca.studio.recent" + accountNamespace(), 1);
    request.onupgradeneeded = () => request.result.createObjectStore("recent", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
const keyOf = (t: ProjectTarget) => (t.kind === "path" ? "path:" + t.path : t.kind === "account" ? "account:" + t.id : "handle:" + t.name);

export async function listRecent(): Promise<RecentProject[]> {
  try {
    const db = await recentDb();
    const all = await new Promise<RecentProject[]>((resolve, reject) => {
      const r = db.transaction("recent").objectStore("recent").getAll();
      r.onsuccess = () => resolve(r.result as RecentProject[]);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return all.sort((a, b) => b.at - a.at).slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

/** Remembers a project that was opened or saved. Handles from the same name replace each other. */
export async function rememberRecent(target: ProjectTarget): Promise<void> {
  try {
    const db = await recentDb();
    const list = await listRecent();
    const tx = db.transaction("recent", "readwrite");
    const store = tx.objectStore("recent");
    const id = keyOf(target);
    store.put({ id, name: target.name, at: Date.now(), target } satisfies RecentProject);
    for (const old of list.filter((r) => r.id !== id).slice(RECENT_LIMIT - 1)) store.delete(old.id);
    await new Promise<void>((resolve) => {
      tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    /* recent projects are a convenience; ignore storage errors */
  }
}

export async function forgetRecent(id: string): Promise<void> {
  try {
    const db = await recentDb();
    const tx = db.transaction("recent", "readwrite");
    tx.objectStore("recent").delete(id);
    await new Promise<void>((resolve) => {
      tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    /* ignore */
  }
}

export { STUDIO_OPEN_EVENT, takeQueuedOpens } from "./desktopOpen";
