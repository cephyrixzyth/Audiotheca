/** Ratings, color labels, favorites, tags, collections and saved searches for library items. */
import { deleteJson, fetchWithAuth, getJson, postJson, putJson, responseError } from "./http";
import type { BrowseEntry } from "./browse";

export const MARK_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export type MarkColor = (typeof MARK_COLORS)[number];

export interface LibraryMark {
  path: string;
  rating: number;
  color: MarkColor | "";
  favorite: boolean;
  tags: string[];
  updated_at: number | null;
}

export interface MarkChange {
  rating?: number;
  color?: MarkColor | "";
  favorite?: boolean;
  tags?: string[];
  add_tags?: string[];
  remove_tags?: string[];
}

export interface LibraryCollection {
  id: string;
  name: string;
  color: string;
  count: number;
  created_at: number;
  updated_at: number;
}

export interface SavedSearch {
  id: string;
  name: string;
  /** smart: mark filters for a smart playlist, which lists whatever matches under root. */
  query: { q?: string; root?: string; kind?: string; smart?: { favorite?: boolean; minRating?: number; color?: string; tag?: string } };
  pinned: boolean;
  created_at: number;
}

export interface MarkedItem extends BrowseEntry {
  exists: boolean;
  mark: LibraryMark | null;
}

export const lookupMarks = (paths: string[]) =>
  postJson<{ marks: Record<string, LibraryMark>; collections: Record<string, string[]> }>("/library/marks/lookup", { paths });

export async function updateMarks(paths: string[], change: MarkChange): Promise<{ before: LibraryMark[]; after: LibraryMark[] }> {
  const res = await fetchWithAuth("/library/marks", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths, ...change }),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}

export const restoreMarks = (marks: LibraryMark[]) => putJson<{ restored: number }>("/library/marks/restore", { marks });

export function findMarked(filter: { favorite?: boolean; minRating?: number; color?: string; tag?: string; under?: string }, offset = 0) {
  const qs = new URLSearchParams();
  if (filter.favorite) qs.set("favorite", "true");
  if (filter.minRating) qs.set("min_rating", String(filter.minRating));
  if (filter.color) qs.set("color", filter.color);
  if (filter.tag) qs.set("tag", filter.tag);
  if (filter.under) qs.set("under", filter.under);
  if (offset) qs.set("offset", String(offset));
  return getJson<{ items: MarkedItem[]; total: number; next_offset: number | null }>(`/library/marked?${qs}`);
}

export const fetchMarkTags = () => getJson<{ tags: Array<{ tag: string; count: number }>; colors: MarkColor[] }>("/library/tags");

export const fetchCollections = () => getJson<{ collections: LibraryCollection[] }>("/library/collections");
export const createCollection = (name: string, paths: string[] = [], color = "") =>
  postJson<LibraryCollection>("/library/collections", { name, paths, color });
export async function updateCollection(id: string, change: { name?: string; color?: string }): Promise<LibraryCollection> {
  const res = await fetchWithAuth(`/library/collections/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}
export const deleteCollection = (id: string) =>
  deleteJson<{ name: string; color: string; paths: string[] }>(`/library/collections/${encodeURIComponent(id)}`);
export const fetchCollectionItems = (id: string) =>
  getJson<{ items: MarkedItem[] }>(`/library/collections/${encodeURIComponent(id)}/items`);
export const addToCollection = (id: string, paths: string[]) =>
  postJson<LibraryCollection & { added: number }>(`/library/collections/${encodeURIComponent(id)}/items`, { paths });
export const removeFromCollection = (id: string, paths: string[]) =>
  postJson<LibraryCollection & { removed: number }>(`/library/collections/${encodeURIComponent(id)}/items/remove`, { paths });

export const fetchSavedSearches = () => getJson<{ searches: SavedSearch[] }>("/library/searches");
export const saveSearch = (name: string, query: SavedSearch["query"], pinned = false) =>
  postJson<SavedSearch>("/library/searches", { name, query, pinned });
export const deleteSavedSearch = (id: string) => deleteJson<{ ok: boolean }>(`/library/searches/${encodeURIComponent(id)}`);

/** A view (any in-app location with its filters) pinned to the dashboard. */
export interface PinnedView {
  id: string;
  name: string;
  route: string;
  created_at: number;
}

export const fetchPins = () => getJson<{ pins: PinnedView[] }>("/library/pins");
export const pinView = (name: string, route: string) => postJson<PinnedView>("/library/pins", { name, route });
export const movePin = (id: string, delta: number) =>
  postJson<{ pins: PinnedView[] }>(`/library/pins/${encodeURIComponent(id)}/move`, { delta });
export const unpinView = (id: string) => deleteJson<{ ok: boolean }>(`/library/pins/${encodeURIComponent(id)}`);

/** Location that opens a saved Library search. */
export const savedSearchRoute = (id: string) => `/library?search=${encodeURIComponent(id)}`;
