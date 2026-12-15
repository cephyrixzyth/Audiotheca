import { isTauri } from "../platform";
import { getJson, postJson } from "./http";

export async function openInExplorer(path: string): Promise<void> {
  if (isTauri()) {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
    return;
  }
  await postJson("/explorer", { path });
}

export interface BrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number | null;
  vendor?: string;
  status?: string;
  id_method?: string;
  investigation_bucket?: string;
}

export interface DirectoryPage {
  path: string;
  parent: string | null;
  entries: BrowseEntry[];
  next_cursor: string | null;
  total: number;
  partial: boolean;
  observed_at: string;
  skipped: number;
}

export interface SearchPage {
  query: string;
  root: string | null;
  scanned: number;
  count: number;
  truncated: boolean;
  next_cursor: string | null;
  skipped: number;
  observed_at: string;
  entries: BrowseEntry[];
}

export function browseDirectory(path = "", cursor = ""): Promise<DirectoryPage> {
  const qs = new URLSearchParams({ path, cursor });
  return getJson(`/browse?${qs}`);
}

export function browseDirectoryEnriched(path = "", stamp = "", cursor = ""): Promise<DirectoryPage> {
  const qs = new URLSearchParams({ path, stamp, cursor });
  return getJson(`/browse/enriched?${qs}`);
}

export function browseTreeChildren(path = "", cursor = ""): Promise<Omit<DirectoryPage, "entries"> & { children: BrowseEntry[] }> {
  const qs = new URLSearchParams({ path, cursor });
  return getJson(`/browse/tree?${qs}`);
}

export function browseSearch(query: string, root = "", limit = 200, cursor = "", stamp = ""): Promise<SearchPage> {
  const qs = new URLSearchParams({ q: query, root, limit: String(limit), cursor, stamp });
  return getJson(`/browse/search?${qs}`);
}

export async function listArchiveContents(path: string, limit = 200): Promise<{
  path: string;
  archive_tool_available: boolean;
  error: string | null;
  entries: string[];
  count: number;
}> {
  const qs = new URLSearchParams({ path, limit: String(limit) });
  return getJson(`/archive/list?${qs}`);
}
