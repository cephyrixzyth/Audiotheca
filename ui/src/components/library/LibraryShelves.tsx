import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  MARK_COLORS, createCollection, deleteCollection, deleteSavedSearch, fetchCollectionItems, fetchCollections,
  fetchMarkTags, fetchSavedSearches, findMarked, pinView, savedSearchRoute, updateCollection,
  type LibraryCollection, type SavedSearch,
} from "../../api/library";
import type { BrowseEntry } from "../../api/browse";
import { Button, useToast } from "../../ui";
import { useConfirm } from "../ReviewWorkbench";
import { COLOR_LABELS } from "./MarkControls";

import { t } from "../../i18n";
export interface ShelfView {
  key: string;
  label: string;
  load: (offset: number) => Promise<BrowseEntry[] | { items: BrowseEntry[]; total: number; next_offset: number | null }>;
  /** Shown when the view has no items. */
  empty?: string;
  collectionId?: string;
}

export function favoritesView(): ShelfView {
  return { key: "favorites", label: "Favorites", load: offset => findMarked({ favorite: true }, offset) };
}

export function collectionView(collection: Pick<LibraryCollection, "id" | "name">): ShelfView {
  return {
    key: "collection:" + collection.id, label: collection.name, collectionId: collection.id,
    load: async () => (await fetchCollectionItems(collection.id)).items,
  };
}

/** Favorites, ratings, color labels, tags, collections and saved searches in the Library rail. */
export function LibraryShelves({ active, revision, open, applySearch, collectionsChanged }: {
  active: string | null;
  revision: number;
  open: (view: ShelfView) => void;
  applySearch: (search: SavedSearch) => void;
  collectionsChanged: (collections: LibraryCollection[]) => void;
}) {
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [searches, setSearches] = useState<SavedSearch[]>([]);
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([]);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const toast = useToast();
  const { confirm, dialog } = useConfirm();

  const reload = useCallback(async () => {
    try {
      const [c, s, t] = await Promise.all([fetchCollections(), fetchSavedSearches(), fetchMarkTags()]);
      setCollections(c.collections);
      collectionsChanged(c.collections);
      setSearches(s.searches);
      setTags(t.tags);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [collectionsChanged]);

  useEffect(() => { void reload(); }, [reload, revision]);

  async function addCollection() {
    try {
      const made = await createCollection(name.trim());
      setNaming(false);
      setName("");
      await reload();
      toast({ message: `Created collection “${made.name}”.`, tone: "success" });
      open(collectionView(made));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function removeCollection(collection: LibraryCollection) {
    confirm({
      title: `Delete collection “${collection.name}”?`,
      detail: "The sounds stay where they are; only the collection is removed.",
      action: "Delete collection",
      danger: true,
      run: async () => {
        const gone = await deleteCollection(collection.id);
        await reload();
        toast({
          message: `Deleted collection “${gone.name}”.`,
          undo: async () => {
            await createCollection(gone.name, gone.paths, gone.color);
            await reload();
          },
        });
      },
    });
  }

  async function renameCollection(collection: LibraryCollection, next: string) {
    setRenaming(null);
    if (!next.trim() || next.trim() === collection.name) return;
    try {
      await updateCollection(collection.id, { name: next.trim() });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function pinSearch(search: SavedSearch) {
    pinView(search.name, savedSearchRoute(search.id))
      .then(() => toast({ tone: "success", message: `Pinned “${search.name}” to the dashboard.` }))
      .catch((err: Error) => toast({ tone: "error", message: err.message }));
  }

  function removeSearch(search: SavedSearch) {
    void deleteSavedSearch(search.id).then(() => {
      void reload();
      toast({ message: `Removed saved search “${search.name}”.` });
    });
  }

  const item = (view: ShelfView, extra?: ReactNode) => (
    <li key={view.key}>
      <button type="button" className={`shelf-link${active === view.key ? " is-active" : ""}`} aria-current={active === view.key || undefined}
        onClick={() => open(view)}>{extra}{view.label}</button>
    </li>
  );

  return (
    <nav className="library-shelves" aria-label={t("Library shelves")}>
      {dialog}
      <h4>{t("Marked")}</h4>
      <ul>
        {item(favoritesView(), <span aria-hidden="true" className="shelf-icon">♥</span>)}
        {item({ key: "rated:4", label: "Rated 4 stars or more", load: offset => findMarked({ minRating: 4 }, offset) },
          <span aria-hidden="true" className="shelf-icon">★</span>)}
        {item({ key: "rated:1", label: "Any rating", load: offset => findMarked({ minRating: 1 }, offset) },
          <span aria-hidden="true" className="shelf-icon">☆</span>)}
      </ul>
      <div className="shelf-colors" role="group" aria-label={t("Color labels")}>
        {MARK_COLORS.map((color) => (
          <button key={color} type="button" className={`mark-color mark-color-${color}${active === "color:" + color ? " is-active" : ""}`}
            title={`${COLOR_LABELS[color]} label`} aria-label={`Show ${COLOR_LABELS[color]} labels`}
            onClick={() => open({ key: "color:" + color, label: `${COLOR_LABELS[color]} label`, load: offset => findMarked({ color }, offset) })} />
        ))}
      </div>
      {tags.length > 0 && (
        <div className="shelf-tags" aria-label={t("Tags")}>
          {tags.slice(0, 18).map(({ tag, count }) => (
            <button key={tag} type="button" className={`bucket-chip${active === "tag:" + tag ? " active" : ""}`}
              onClick={() => open({ key: "tag:" + tag, label: `Tag: ${tag}`, load: offset => findMarked({ tag }, offset) })}>
              {tag} <small>{count}</small>
            </button>
          ))}
        </div>
      )}

      <div className="shelf-heading">
        <h4>{t("Collections")}</h4>
        <Button size="sm" variant="ghost" aria-label={t("New collection")} title={t("New collection")} onClick={() => setNaming((v) => !v)}>+</Button>
      </div>
      {naming && (
        <form className="shelf-new" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void addCollection(); }}>
          <label className="visually-hidden" htmlFor="new-collection-name">{t("Collection name")}</label>
          <input id="new-collection-name" className="field-input" autoFocus value={name} maxLength={80}
            placeholder={t("Collection name")} onChange={(event) => setName(event.target.value)} />
          <Button size="sm" type="submit" variant="primary" disabled={!name.trim()}>{t("Create")}</Button>
        </form>
      )}
      <ul>
        {collections.length === 0 && !naming && <li className="count-muted shelf-empty">{t("Group sounds for a project or a kit. Add items from the inspector.")}</li>}
        {collections.map((collection) => (
          <li key={collection.id} className="shelf-row">
            {renaming === collection.id ? (
              <form className="shelf-new" onSubmit={(event) => {
                event.preventDefault();
                void renameCollection(collection, String(new FormData(event.currentTarget).get("name") ?? ""));
              }}>
                <input name="name" className="field-input" autoFocus defaultValue={collection.name} maxLength={80}
                  aria-label={`New name for ${collection.name}`} onKeyDown={(event) => { if (event.key === "Escape") setRenaming(null); }} />
                <Button size="sm" type="submit">{t("Save")}</Button>
              </form>
            ) : (<>
            <button type="button" className={`shelf-link${active === "collection:" + collection.id ? " is-active" : ""}`}
              aria-current={active === "collection:" + collection.id || undefined} onClick={() => open(collectionView(collection))}>
              {collection.name} <small>{collection.count}</small>
            </button>
            <span className="shelf-row-actions">
              <button type="button" className="shelf-mini" aria-label={`Rename ${collection.name}`} title={t("Rename")} onClick={() => setRenaming(collection.id)}>✎</button>
              <button type="button" className="shelf-mini" aria-label={`Delete ${collection.name}`} title={t("Delete")} onClick={() => removeCollection(collection)}>×</button>
            </span>
            </>)}
          </li>
        ))}
      </ul>

      {searches.some((search) => search.query.smart) && (
        <>
          <h4>{t("Smart playlists")}</h4>
          <ul>
            {searches.filter((search) => search.query.smart).map((search) => (
              <li key={search.id} className="shelf-row">
                <button type="button" className={`shelf-link${active === "smart:" + search.id ? " is-active" : ""}`}
                  aria-current={active === "smart:" + search.id || undefined} onClick={() => applySearch(search)}>{search.name}</button>
                <span className="shelf-row-actions">
                  <button type="button" className="shelf-mini" aria-label={`Pin ${search.name} to the dashboard`} title={t("Pin to the dashboard")} onClick={() => pinSearch(search)}>{t("Pin")}</button>
                  <button type="button" className="shelf-mini" aria-label={`Remove smart playlist ${search.name}`} title={t("Remove")} onClick={() => removeSearch(search)}>×</button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {searches.some((search) => !search.query.smart) && (
        <>
          <h4>{t("Saved searches")}</h4>
          <ul>
            {searches.filter((search) => !search.query.smart).map((search) => (
              <li key={search.id} className="shelf-row">
                <button type="button" className="shelf-link" title={search.query.q} onClick={() => applySearch(search)}>{search.name}</button>
                <span className="shelf-row-actions">
                  <button type="button" className="shelf-mini" aria-label={`Pin ${search.name} to the dashboard`} title={t("Pin to the dashboard")} onClick={() => pinSearch(search)}>{t("Pin")}</button>
                  <button type="button" className="shelf-mini" aria-label={`Remove saved search ${search.name}`} title={t("Remove")} onClick={() => removeSearch(search)}>×</button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </nav>
  );
}
