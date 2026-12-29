import "./LibraryWorkspace.css";
import { LibraryAssetIcon, type AssetKind } from "./LibraryAssetIcon";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  browseDirectoryEnriched,
  browseSearch,
  fetchBrowseFacets,
  fetchPeHints,
  listArchiveContents,
  lookupAcoustId,
  openInExplorer,
  type BrowseEntry,
  type DirectoryPage,
  type SearchPage,
} from "../api/client";
import { useLocation, useNavigate } from "react-router-dom";
import {
  useFileExplorer,
  useExplorerPathDrag,
} from "../contexts/FileExplorerContext";
import {
  Badge,
  Button,
  DropdownMenu,
  VirtualTable,
  type DropdownItem,
  type VirtualRowAttrs,
  useToast,
} from "../ui";
import { explorerBreadcrumbs } from "../utils/explorerBreadcrumbs";
import { formatAcoustIdResult } from "../utils/acoustId";
import { isPeBinaryFile } from "../utils/peName";
import { AudioPreviewStrip, isAuditionableFile } from "./AudioPreviewStrip";
import { FileExplorerTree } from "./FileExplorerTree";
import { ArchiveDiffWizard } from "./ArchiveDiffWizard";
import { DropZoneOverlay } from "./DropZoneOverlay";
import { SimilarSounds } from "./SampleFinder";
import { describeSamples } from "../api/features";
import { randomId } from "../utils/randomId";
import { count } from "../utils/format";
import { fetchSavedSearches, findMarked, saveSearch, type LibraryCollection, type SavedSearch } from "../api/library";
import { cleanFilter as cleanMarkFilter, isActive as isMarkFilterActive, matchesMark, type MarkFilter } from "../utils/markFilter";
import { FilterChips } from "./library/FilterChips";
import { useLibraryMarks, type LibraryMarksApi } from "./library/useLibraryMarks";
import { RowMarks, markChangeForKey } from "./library/MarkControls";
import { LibraryShelves, type ShelfView } from "./library/LibraryShelves";
import { MarkEditor } from "./library/MarkEditor";
import { MidiRoll, NotesMarkers } from "./libraryTools/FileViews";
import { MusicAnalysisCard } from "./libraryTools/TaggingViews";
import "./LibraryToolsPanel.css";
import { BulkMarksBar } from "./library/BulkMarks";
import { SpectrogramView } from "./library/Spectrogram";
import { BeatsView } from "./library/BeatsView";
import { StemsDialog } from "./library/StemsDialog";
import { ConvertDialog } from "./library/ConvertDialog";
import { SoundMap } from "./library/SoundMap";
import "./library/library.css";

import { t } from "../i18n";
const ARCHIVE_EXT = /\.(zip|rar|7z|iso|tar(\.(gz|bz2|xz))?|gz|001)$/i;
const LAST_PATH_KEY = "audiotheca.explorer.lastPath";

function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (/\.tar\.(gz|bz2|xz)$/.test(lower)) return true;
  return ARCHIVE_EXT.test(name);
}

function assetKind(entry: BrowseEntry): AssetKind {
  return entry.is_dir
    ? "folder"
    : isAuditionableFile(entry.name)
      ? "audio"
      : isArchiveName(entry.name)
        ? "archive"
        : "file";
}
function describeMark(
  name: string,
  change: { rating?: number; favorite?: boolean; color?: string },
): string {
  if (change.rating !== undefined)
    return change.rating ? `Rated ${name} ${change.rating}/5.` : `Cleared the rating on ${name}.`;
  if (change.favorite !== undefined)
    return change.favorite ? `Added ${name} to favorites.` : `Removed ${name} from favorites.`;
  if (change.color !== undefined)
    return change.color ? `Labeled ${name} ${change.color}.` : `Cleared the color label on ${name}.`;
  return `Updated ${name}.`;
}

function lastSegment(path: string) {
  return path.split(/[/\\]/).filter(Boolean).pop() || "Library locations";
}

function formatSize(size: number | null | undefined): string {
  if (size == null) return "—";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024)
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function FacetStrip({
  label,
  options,
  selected,
  onSelect,
}: {
  label: string;
  options: Array<{ value: string; count: number }>;
  selected: string;
  onSelect: (value: string) => void;
}) {
  if (!options.length) return null;
  return (
    <div className="explorer-facet-strip" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          className={`bucket-chip ${selected === opt.value ? "active" : ""}`.trim()}
          aria-pressed={selected === opt.value}
          onClick={() => onSelect(opt.value === selected ? "" : opt.value)}
          title={`${opt.count} files`}
        >
          {opt.value} ({opt.count})
        </button>
      ))}
    </div>
  );
}

function saveLastPath(path: string): void {
  try {
    sessionStorage.setItem(LAST_PATH_KEY, path);
  } catch {
    /* ignore */
  }
}

function isUnderSubtree(path: string, subtreeRoot: string | null): boolean {
  if (!subtreeRoot?.trim()) return true;
  const norm = (p: string) =>
    p.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const child = norm(path);
  const root = norm(subtreeRoot);
  return child === root || child.startsWith(`${root}/`);
}

type PeHintPayload = {
  ok?: boolean;
  error?: string;
  engine?: string;
  path?: string;
  severity?: string;
  capabilities?: Array<{ id: string; severity: string; description: string }>;
};

function PeHintBanner({
  result,
  busy,
}: {
  result: PeHintPayload | null;
  busy: boolean;
}) {
  if (busy) return <p className="count-muted">{t("PE capability hints…")}</p>;
  if (!result) return null;
  const caps = result.capabilities ?? [];
  return (
    <div
      className="banner dry explorer-pe-hint u-mt-3"
      
    >
      <strong>{t("PE capability hints")}</strong>
      {result.error ? <p className="count-muted">{result.error}</p> : null}
      {result.engine && !result.error ? (
        <p className="count-muted">{t("Engine:")}{" "}{result.engine}</p>
      ) : null}
      {!result.error && (
        <div className="pe-cap-cell">
          {caps.length === 0
            ? "—"
            : caps.slice(0, 8).map((cap) => (
                <Badge
                  key={cap.id}
                  tone={
                    cap.severity === "high"
                      ? "high"
                      : cap.severity === "medium"
                        ? "medium"
                        : "ready"
                  }
                  title={cap.description}
                >
                  {cap.id}
                </Badge>
              ))}
        </div>
      )}
    </div>
  );
}

type ContextMenuState = {
  x: number;
  y: number;
  entry: BrowseEntry;
} | null;

interface PaneProps {
  paneId: string;
  workspace?: boolean;
  initialPath: string;
  stamp: string | null;
  subtreeRoot: string | null;
  treeRoots: BrowseEntry[];
  showTree: boolean;
  peerPath?: string | null;
  onPathChange?: (path: string) => void;
  onRequestDiff?: (archivePath: string, folderPath: string) => void;
  menuContainer?: RefObject<HTMLDialogElement | null>;
}

function ExplorerPane({
  paneId,
  workspace = false,
  initialPath,
  stamp,
  subtreeRoot,
  treeRoots,
  showTree,
  peerPath = null,
  onPathChange,
  onRequestDiff,
  menuContainer,
}: PaneProps) {
  const navigate = useNavigate();
  const { close, panelOpen } = useFileExplorer();
  const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
  const [currentPath, setCurrentPath] = useState(initialPath);
  const requestedPath = useRef(initialPath);
  const previousInitialPath = useRef(initialPath);
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [spectrogramOpen, setSpectrogramOpen] = useState(false);
  const [stemsOpen, setStemsOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [beatsOpen, setBeatsOpen] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [archiveEntries, setArchiveEntries] = useState<string[] | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [hoverAuditionPath, setHoverAuditionPath] = useState<string | null>(
    null,
  );
  const [selectedEntry, setSelectedEntry] = useState<BrowseEntry | null>(null);
  const auditionTrim = useRef({ path: "", start: 0, end: 1 });
  const [pathQuery, setPathQuery] = useState("");
  const [libraryHits, setLibraryHits] = useState<BrowseEntry[] | null>(null);
  const [dirPage, setDirPage] = useState<DirectoryPage | null>(null);
  const [searchPage, setSearchPage] = useState<SearchPage | null>(null);
  const searchSequence = useRef(0);
  const [librarySearching, setLibrarySearching] = useState(false);
  const [librarySearchError, setLibrarySearchError] = useState<string | null>(
    null,
  );
  const [facetType, setFacetType] = useState<string>("");
  const [facetBuckets, setFacetBuckets] = useState<{
    type: Array<{ value: string; count: number }>;
    bpm: Array<{ value: string; count: number }>;
    key: Array<{ value: string; count: number }>;
  }>({ type: [], bpm: [], key: [] });
  const [facetBusy, setFacetBusy] = useState(false);
  const [peHint, setPeHint] = useState<PeHintPayload | null>(null);
  const [peHintBusy, setPeHintBusy] = useState(false);
  const [acoustIdMsg, setAcoustIdMsg] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadSeq = useRef(0);
  const [markView, setMarkView] = useState<ShelfView | null>(null);
  const [markItems, setMarkItems] = useState<BrowseEntry[]>([]);
  const [markLoading, setMarkLoading] = useState(false);
  const [shelfRevision, setShelfRevision] = useState(0);
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [showMap, setShowMap] = useState(false);
  const [mapPicked, setMapPicked] = useState<{ path: string; name: string }[]>([]);
  const checkAnchor = useRef<string | null>(null);
  const toast = useToast();

  const setHoverAuditionDebounced = useCallback((path: string | null) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (!path) {
      setHoverAuditionPath(null);
      return;
    }
    hoverTimer.current = setTimeout(() => setHoverAuditionPath(path), 280);
  }, []);

  const listedEntries = useMemo(() => {
    const q = pathQuery.trim().toLowerCase();
    let rows = markView ? markItems : (libraryHits ?? entries);
    if ((markView || !libraryHits) && q) {
      rows = rows.filter(
        (entry) =>
          entry.name.toLowerCase().includes(q) ||
          entry.path.toLowerCase().replace(/\\/g, "/").includes(q),
      );
    }
    if (facetType) {
      const token = facetType.toLowerCase();
      rows = rows.filter(
        (entry) =>
          entry.is_dir ||
          entry.name.toLowerCase().includes(token) ||
          entry.path.toLowerCase().includes(token),
      );
    }
    return kindFilter === "all"
      ? rows
      : rows.filter((entry) => assetKind(entry) === kindFilter);
  }, [entries, pathQuery, libraryHits, facetType, kindFilter, markView, markItems]);

  const visiblePaths = useMemo(
    () => listedEntries.filter((entry) => !entry.is_dir).map((entry) => entry.path),
    [listedEntries],
  );
  const marksApi = useLibraryMarks(visiblePaths);
  const [markFilter, setMarkFilter] = useState<MarkFilter>({});
  const filteringMarks = isMarkFilterActive(markFilter);
  const filteredEntries = useMemo(
    () => (filteringMarks ? listedEntries.filter((entry) => !entry.is_dir && matchesMark(marksApi.marks[entry.path], markFilter)) : listedEntries),
    [filteringMarks, listedEntries, marksApi.marks, markFilter],
  );

  async function saveSmartPlaylist(name: string) {
    try {
      await saveSearch(name, { root: currentPath || "", smart: markFilter });
      setShelfRevision((n) => n + 1);
      toast({ message: `Saved smart playlist “${name}”. It lists whatever matches, as marks change.`, tone: "success" });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  }
  const { apply: applyMarks, applyMany: applyManyMarks } = marksApi;

  const markRequest = useRef(0);
  const [shelfPage, setShelfPage] = useState<{ total: number; next_offset: number | null } | null>(null);
  const [locationsOpen, setLocationsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const openShelf = useCallback(async (view: ShelfView, offset = 0) => {
    setLocationsOpen(false);
    setMarkView(view);
    setChecked([]);
    setMarkLoading(true);
    setSelectedEntry(null);
    if (!offset) setPathQuery("");
    // Opening another shelf while this one loads must not show this one's rows under its name.
    const request = ++markRequest.current;
    try {
      const result = await view.load(offset);
      if (markRequest.current !== request) return;
      const items = Array.isArray(result) ? result : result.items;
      setShelfPage(Array.isArray(result) ? null : { total: result.total, next_offset: result.next_offset });
      setMarkItems(previous => offset ? [...previous, ...items] : items);
    } catch (err) {
      if (markRequest.current !== request) return;
      if (!offset) { setMarkItems([]); setShelfPage(null); }
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      if (markRequest.current === request) setMarkLoading(false);
    }
  }, [toast]);

  const markAndRefresh = useCallback(
    async (...args: Parameters<LibraryMarksApi["apply"]>) => {
      await applyMarks(...args);
      setShelfRevision((n) => n + 1);
    },
    [applyMarks],
  );
  const markManyAndRefresh = useCallback(
    async (...args: Parameters<LibraryMarksApi["applyMany"]>) => {
      await applyManyMarks(...args);
      setShelfRevision((n) => n + 1);
    },
    [applyManyMarks],
  );

  /** Ctrl/Cmd toggles one item in the multi-selection, Shift extends it from the last one. */
  function toggleChecked(entry: BrowseEntry, range: boolean) {
    if (entry.is_dir) return;
    const files = filteredEntries.filter((item) => !item.is_dir).map((item) => item.path);
    const anchor = checkAnchor.current ?? selectedEntry?.path ?? null;
    if (range && anchor && files.includes(anchor)) {
      const [a, b] = [files.indexOf(anchor), files.indexOf(entry.path)].sort((x, y) => x - y);
      setChecked((current) => [...new Set([...current, ...files.slice(a, b + 1)])]);
    } else {
      setChecked((current) => {
        const base = current.length || !selectedEntry || selectedEntry.is_dir ? current : [selectedEntry.path];
        return base.includes(entry.path) ? base.filter((p) => p !== entry.path) : [...base, entry.path];
      });
      checkAnchor.current = entry.path;
    }
  }

  function onRowClick(entry: BrowseEntry, e: React.MouseEvent) {
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleChecked(entry, e.shiftKey);
      return;
    }
    setChecked([]);
    checkAnchor.current = entry.is_dir ? null : entry.path;
    setSelectedEntry(entry);
  }

  const checkedItems = useMemo(() => {
    const set = new Set(checked);
    return filteredEntries.filter((entry) => set.has(entry.path));
  }, [checked, filteredEntries]);

  function onTableKeyDown(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    if (e.key === "Escape" && checked.length) {
      setChecked([]);
      return;
    }
    if (checkedItems.length > 1) {
      const change = markChangeForKey(e.key, undefined);
      if (!change) return;
      e.preventDefault();
      if ("favorite" in change) change.favorite = !checkedItems.every((item) => marksApi.marks[item.path]?.favorite);
      void markAndRefresh(checkedItems.map((item) => item.path), change, describeMark(count(checkedItems.length, "item"), change));
      return;
    }
    if (!selectedEntry || selectedEntry.is_dir) return;
    const change = markChangeForKey(e.key, marksApi.marks[selectedEntry.path]);
    if (!change) return;
    e.preventDefault();
    void markAndRefresh([selectedEntry.path], change, describeMark(selectedEntry.name, change));
  }

  async function saveCurrentSearch() {
    const q = pathQuery.trim();
    const name = q || lastSegment(currentPath);
    try {
      await saveSearch(name, { q, root: subtreeRoot?.trim() || currentPath || "" });
      setShelfRevision((n) => n + 1);
      toast({ message: `Saved search "${name}".`, tone: "success" });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  }

  function searchBySound(text = pathQuery.trim()) {
    if (text.length < 2) return;
    void openShelf({
      key: "describe:" + text,
      label: `Sounds like "${text}"`,
      empty:
        "No indexed sounds fit this description. Select a sound and choose Index this folder, or add folders in System → Automation → Sample finder.",
      load: async () =>
        (await describeSamples(text, { limit: 200 })).results.map((row) => ({
          name: row.name,
          path: row.path,
          is_dir: false,
          size: null,
        })),
    });
  }

  function applySavedSearch(search: SavedSearch) {
    if (search.query.smart) {
      const filter = cleanMarkFilter(search.query.smart);
      const under = search.query.root ?? "";
      void openShelf({
        key: "smart:" + search.id,
        label: search.name,
        empty: "Nothing matches this smart playlist yet.",
        load: offset => findMarked({ ...filter, under }, offset),
      });
      return;
    }
    setMarkView(null);
    const q = search.query.q ?? "";
    const root = search.query.root ?? "";
    setPathQuery(q);
    if (root && root !== currentPath) {
      void loadDir(root).then(() => {
        setPathQuery(q);
        if (q.length >= 2) void runLibrarySearch("", q, root);
      });
    } else if (q.length >= 2) {
      void runLibrarySearch("", q);
    }
  }

  // A pinned saved search opens the Library at /library?search=<id>.
  const { search: locationSearch } = useLocation();
  const savedSearchId = workspace ? new URLSearchParams(locationSearch).get("search") : null;
  const appliedSearchId = useRef<string | null>(null);
  useEffect(() => {
    if (!savedSearchId || appliedSearchId.current === savedSearchId) return;
    appliedSearchId.current = savedSearchId;
    fetchSavedSearches()
      .then(({ searches }) => {
        const found = searches.find((s) => s.id === savedSearchId);
        if (!found) {
          setError("That saved search no longer exists.");
          return;
        }
        // Load the search's folder first so the first folder load cannot clear its results.
        const q = found.query.q ?? "";
        const root = found.query.root ?? "";
        void loadDir(root).then(() => {
          setPathQuery(q);
          if (q.length >= 2) void runLibrarySearch("", q, root);
        });
      })
      .catch((err: Error) => setError(err.message));
    // Applied once per id; runLibrarySearch is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSearchId]);

  async function loadFacets() {
    if (!currentPath) {
      setLibrarySearchError("Open a folder before loading facets");
      return;
    }
    setFacetBusy(true);
    setLibrarySearchError(null);
    try {
      const data = await fetchBrowseFacets(currentPath, 200);
      setFacetBuckets({
        type: data.facets?.type ?? [],
        bpm: data.facets?.bpm ?? [],
        key: data.facets?.key ?? [],
      });
    } catch (err) {
      setLibrarySearchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFacetBusy(false);
    }
  }

  function clearSearch() {
    searchSequence.current += 1;
    setSearchPage(null);
    setLibraryHits(null);
    setLibrarySearching(false);
    setLibrarySearchError(null);
  }

  async function runLibrarySearch(cursor = "", queryOverride?: string, rootOverride?: string) {
    const q = (queryOverride ?? pathQuery).trim();
    if (q.length < 2) {
      setLibrarySearchError("Type at least 2 characters to search the library");
      return;
    }
    const seq = ++searchSequence.current;
    setLibrarySearching(true);
    setLibrarySearchError(null);
    try {
      const searchRoot = rootOverride || subtreeRoot?.trim() || currentPath || "";
      const data = await browseSearch(q, searchRoot, 200, cursor, stamp ?? "");
      if (seq !== searchSequence.current) return;
      setSearchPage(data);
      setLibraryHits((prior) =>
        cursor ? [...(prior ?? []), ...data.entries] : data.entries,
      );
    } catch (err) {
      if (seq === searchSequence.current)
        setLibrarySearchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === searchSequence.current) setLibrarySearching(false);
    }
  }

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  const loadDir = useCallback(
    async (path: string, cursor = "", selectFile = false, selectPath = "", refresh = false) => {
      if (subtreeRoot && path && !isUnderSubtree(path, subtreeRoot)) {
        setError(`Path is outside the tab subtree (${subtreeRoot})`);
        return;
      }
      const seq = ++loadSeq.current;
      setLoading(true);
      setError(null);
      // A refresh re-reads the same folder, so the search, selection and filters stay.
      if (!cursor && !refresh) {
        setMarkView(null);
        setChecked([]);
        requestedPath.current = path;
        searchSequence.current += 1;
        setLibrarySearching(false);
        setSearchPage(null);
        setDirPage(null);
        setArchiveEntries(null);
        setArchiveError(null);
        setLibraryHits(null);
        setLibrarySearchError(null);
        setSelectedEntry(null);
        setKindFilter("all");
        setFacetType("");
        setFacetBuckets({ type: [], bpm: [], key: [] });
        setPeHint(null);
        setPeHintBusy(false);
        setAcoustIdMsg(null);
      }
      try {
        const data = await browseDirectoryEnriched(path, stamp ?? "", cursor);
        if (seq !== loadSeq.current) return;
        const resolved = data.path || path;
        setCurrentPath(resolved);
        saveLastPath(resolved);
        onPathChange?.(resolved);
        setParent(data.parent);
        setDirPage(data);
        setEntries((prior) =>
          cursor ? [...prior, ...data.entries] : data.entries,
        );
        folderShown.current = true;
        if (selectFile || selectPath) {
          const want = selectPath || path;
          const selected = data.entries.find(
            (item) => !item.is_dir && item.path === want,
          );
          setSelectedEntry(selected ?? null);
        }
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [stamp, subtreeRoot, onPathChange],
  );

  // Once a folder is on screen, a new selected run (it arrives a moment after the
  // Library opens) only re-reads that folder. Starting over would throw away a
  // search or a selection made in the meantime.
  const folderShown = useRef(false);
  useEffect(() => {
    if (previousInitialPath.current === initialPath) {
      void loadDir(requestedPath.current, "", !folderShown.current, "", folderShown.current);
      return;
    }
    previousInitialPath.current = initialPath;
    void loadDir(initialPath, "", true);
  }, [initialPath, loadDir]);

  useEffect(() => {
    if (!contextMenu) return;
    function dismiss() {
      setContextMenu(null);
    }
    window.addEventListener("scroll", dismiss, true);
    return () => window.removeEventListener("scroll", dismiss, true);
  }, [contextMenu]);

  async function openEntry(entry: BrowseEntry) {
    if (entry.is_dir) {
      setPathQuery("");
      await loadDir(entry.path);
      return;
    }
    if (isArchiveName(entry.name)) {
      const seq = ++loadSeq.current;
      clearSearch();
      setDirPage(null);
      setLoading(true);
      setArchiveError(null);
      try {
        const data = await listArchiveContents(entry.path);
        if (seq !== loadSeq.current) return;
        setCurrentPath(entry.path);
        saveLastPath(entry.path);
        onPathChange?.(entry.path);
        setParent(data.path.replace(/[/\\][^/\\]+$/, "") || null);
        setEntries([]);
        setArchiveEntries(data.entries);
        if (data.error) setArchiveError(data.error);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setArchiveError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    }
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      /* ignore */
    }
    setContextMenu(null);
  }

  async function handlePeHints(path: string) {
    setContextMenu(null);
    setPeHintBusy(true);
    setPeHint(null);
    try {
      const data = (await fetchPeHints(path)) as PeHintPayload;
      setPeHint(data);
    } catch (err) {
      setPeHint({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPeHintBusy(false);
    }
  }

  async function handleAcoustId(path: string) {
    setContextMenu(null);
    setAcoustIdMsg("AcoustID…");
    try {
      const res = await lookupAcoustId({ path });
      setAcoustIdMsg(formatAcoustIdResult(res));
    } catch (err) {
      setAcoustIdMsg(err instanceof Error ? err.message : String(err));
    }
  }

  const crumbs = useMemo(
    () =>
      explorerBreadcrumbs(currentPath).filter((crumb) =>
        treeRoots.some((root) => isUnderSubtree(crumb.path, root.path)),
      ),
    [currentPath, treeRoots],
  );

  const contextItems: DropdownItem[] = contextMenu
    ? [
        {
          id: "open",
          label: contextMenu.entry.is_dir
            ? "Browse"
            : isArchiveName(contextMenu.entry.name)
              ? "List archive"
              : "Open",
          onSelect: () => void openEntry(contextMenu.entry),
        },
        {
          id: "reveal",
          label: "Reveal in OS",
          onSelect: () => void openInExplorer(contextMenu.entry.path),
        },
        {
          id: "copy",
          label: "Copy path",
          onSelect: () => void copyPath(contextMenu.entry.path),
        },
        ...(!contextMenu.entry.is_dir && isPeBinaryFile(contextMenu.entry.name)
          ? [
              {
                id: "pe-hints",
                label: "PE capability hints",
                onSelect: () => void handlePeHints(contextMenu.entry.path),
              },
            ]
          : []),
        ...(!contextMenu.entry.is_dir &&
        isAuditionableFile(contextMenu.entry.name)
          ? [
              {
                id: "acoustid",
                label: "AcoustID lookup",
                onSelect: () => void handleAcoustId(contextMenu.entry.path),
              },
            ]
          : []),
        ...(isArchiveName(contextMenu.entry.name) && peerPath && onRequestDiff
          ? [
              {
                id: "diff",
                label: "Diff vs other pane",
                onSelect: () => onRequestDiff(contextMenu.entry.path, peerPath),
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="file-explorer-pane" data-pane={paneId}
      data-locations={locationsOpen} data-filters={filtersOpen}>
      <nav className="file-explorer-breadcrumbs" aria-label={t("Current path")}>
        <Button
          variant="ghost"
          size="sm"
          title={t("Library roots")}
          onClick={() => void loadDir("")}
        >
          {t("Roots")}
        </Button>
        {crumbs.map((crumb, index) => (
          <span key={`${crumb.path}:${index}`} className="breadcrumb-segment">
            <span className="breadcrumb-sep">/</span>
            <Button
              variant="ghost"
              size="sm"
              className="breadcrumb-link"
              title={crumb.path}
              aria-label={`Open ${crumb.path}`}
              onClick={() => void loadDir(crumb.path)}
            >
              {crumb.label}
            </Button>
          </span>
        ))}
      </nav>

      {workspace && (
        <div className="library-mobile-tools">
          {showTree && <Button size="sm" aria-expanded={locationsOpen} onClick={() => setLocationsOpen(open => !open)}>{t("Locations & collections")}</Button>}
          <Button size="sm" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(open => !open)}>{t("Filters & tools")}</Button>
        </div>
      )}
      <div className="file-explorer-body">
        {showTree && (
          <aside
            className="library-location-rail"
            aria-label={t("Library locations")}
          >
            <div className="library-rail-heading">
              <h3>{t("Locations")}</h3>
              <span>{treeRoots.length}</span>
            </div>
            <FileExplorerTree
              roots={treeRoots}
              selectedPath={currentPath}
              onSelect={(p) => {
                setLocationsOpen(false);
                setPathQuery("");
                void loadDir(p);
              }}
            />
            <LibraryShelves
              active={markView?.key ?? null}
              revision={shelfRevision}
              open={(view) => void openShelf(view)}
              applySearch={applySavedSearch}
              collectionsChanged={setCollections}
            />
            <div className="library-drop-block">
              <h4>{t("Open a path")}</h4>{" "}
              <DropZoneOverlay
                receiveDesktopDrops={!workspace || !panelOpen}
                onOpen={(row) => {
                  setPathQuery("");
                  void loadDir(row.path, "", row.action !== "browse");
                }}
              />
            </div>
          </aside>
        )}

        <div className="file-explorer-main">
          <header className="library-location-title">
            <div>
              <h3>
                {markView
                  ? markView.label
                  : libraryHits
                    ? t("Search results")
                    : lastSegment(currentPath)}
              </h3>
              {markView ? (
                <span>{t("Across all library locations")}</span>
              ) : (
                currentPath && <span title={currentPath}>{currentPath}</span>
              )}
            </div>
            {markView && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setMarkView(null);
                  setMarkItems([]);
                }}
              >
                {t("Back to")}{" "}{lastSegment(currentPath)}
              </Button>
            )}
          </header>
          <div className="file-explorer-toolbar">
            <Button
              variant="secondary"
              size="sm"
              disabled={!parent}
              title={t("Go to parent folder")}
              onClick={() => parent && void loadDir(parent)}
            >
              {t("Up")}
            </Button>
            {archiveEntries && (
              <Button
                variant="secondary"
                size="sm"
                title={t("Return to folder listing")}
                onClick={() => parent && void loadDir(parent)}
              >
                {t("Back to folder")}
              </Button>
            )}
            <label className="explorer-search-field">
              <span className="visually-hidden">{t("Search paths")}</span>
              <input
                type="search"
                value={pathQuery}
                placeholder={t("Filter names or search below this folder")}
                aria-label={t("Search paths")}
                title={t("Type to filter this folder instantly. Press Enter or Search for recursive library search.")}
                onChange={(e) => {
                  setPathQuery(e.target.value);
                  clearSearch();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runLibrarySearch();
                  }
                  if (e.key === "Escape") {
                    setPathQuery("");
                    clearSearch();
                  }
                }}
              />
            </label>
            <Button
              variant="ghost"
              size="sm"
              disabled={librarySearching || pathQuery.trim().length < 2}
              title={t("Recursive path search under this root")}
              onClick={() => void runLibrarySearch()}
            >
              {librarySearching ? t("Searching…") : t("Search")}
            </Button>
            {(libraryHits || pathQuery) && (
              <Button
                variant="ghost"
                size="sm"
                title={t("Clear search filter")}
                onClick={() => {
                  setPathQuery("");
                  clearSearch();
                }}
              >
                {t("Clear")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={showMap}
              disabled={!currentPath || !!archiveEntries}
              className="library-extra-tool"
              title={t("Show the sounds below this folder on a map where nearby points sound alike")}
              onClick={() => {
                setShowMap((on) => !on);
                setMarkView(null);
                setMapPicked([]);
              }}
            >
              {t("Sound map")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pathQuery.trim().length < 2}
              className="library-extra-tool"
              title={t("Rank indexed sounds by a description, such as \"bright short punchy\" or \"dark long pad\"")}
              onClick={() => void searchBySound()}
            >
              {t("Search by sound")}
            </Button>
            {!markView && (libraryHits || pathQuery.trim().length >= 2) && (
              <Button
                variant="ghost"
                size="sm"
                title={t("Keep this search in the Saved searches list")}
                onClick={() => void saveCurrentSearch()}
              >
                {t("Save search")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={facetBusy || !currentPath}
              className="library-extra-tool"
              title={t("Derive type/BPM/key facets for this folder")}
              onClick={() => void loadFacets()}
            >
              {facetBusy ? t("Facets…") : t("Facets")}
            </Button>
          </div>

          <div className="library-filter-groups">
            {workspace && !archiveEntries && (
              <div className="library-kind-filter" aria-label={t("File types")}>
                {(["all", "audio", "folder", "archive", "file"] as const).map(
                  (kind) => (
                    <button
                      type="button"
                      key={kind}
                      aria-pressed={kindFilter === kind}
                      onClick={() => setKindFilter(kind)}
                    >
                      {
                        {
                          all: "All",
                          audio: "Audio",
                          folder: "Folders",
                          archive: "Archives",
                          file: "Other",
                        }[kind]
                      }
                    </button>
                  ),
                )}
              </div>
            )}
            {workspace && !archiveEntries && !markView && (
              <FilterChips
                filter={markFilter}
                onChange={setMarkFilter}
                shown={filteredEntries.length}
                total={listedEntries.filter((entry) => !entry.is_dir).length}
                onSaveSmart={saveSmartPlaylist}
              />
            )}
            {(facetBuckets.type.length > 0 ||
              facetBuckets.bpm.length > 0 ||
              facetBuckets.key.length > 0) && (
              <div className="explorer-facet-groups">
                <button
                  type="button"
                  className={`bucket-chip ${!facetType ? "active" : ""}`.trim()}
                  aria-pressed={!facetType}
                  onClick={() => setFacetType("")}
                >
                  {t("All facets")}
                </button>
                <FacetStrip
                  label={t("Sample type facets")}
                  options={facetBuckets.type}
                  selected={facetType}
                  onSelect={setFacetType}
                />
                <FacetStrip
                  label={t("BPM facets")}
                  options={facetBuckets.bpm}
                  selected={facetType}
                  onSelect={setFacetType}
                />
                <FacetStrip
                  label={t("Key facets")}
                  options={facetBuckets.key}
                  selected={facetType}
                  onSelect={setFacetType}
                />
              </div>
            )}

          </div>
          {loading && <LoadingStatus>{t("Loading…")}</LoadingStatus>}
          {error && <div className="error">{error}</div>}
          {archiveError && <div className="error">{archiveError}</div>}
          {librarySearchError && (
            <p className="count-muted">{librarySearchError}</p>
          )}
          {!markView && !showMap && !archiveEntries && !libraryHits && dirPage && (
            <div className="explorer-page-controls">
              <span role="status">
                {entries.length} of {dirPage.total ?? entries.length} items
                {dirPage.partial ? ` · ${dirPage.skipped} unavailable` : ""}
                {dirPage.observed_at && (
                  <>
                    {" "}
                    {t("· Checked")}{" "}
                    <time
                      dateTime={dirPage.observed_at}
                      title={dirPage.observed_at}
                    >
                      {new Date(dirPage.observed_at).toLocaleTimeString()}
                    </time>
                  </>
                )}
              </span>
              {dirPage.next_cursor && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={loading}
                  onClick={() =>
                    void loadDir(currentPath, dirPage.next_cursor!)
                  }
                >
                  {t("Load more items")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={loading}
                onClick={() => void loadDir(currentPath)}
              >
                {t("Refresh folder")}
              </Button>
            </div>
          )}
          {!markView && libraryHits && searchPage && (
            <div className="explorer-page-controls">
              <span role="status">
                {libraryHits.length}{" "}{t("matches ·")}{" "}{searchPage.scanned}{" "}{t("entries checked")}
                {searchPage.next_cursor
                  ? t(" · Search incomplete")
                  : searchPage.skipped
                    ? t(" · Partial results")
                    : t(" · Search complete")}
                {searchPage.skipped
                  ? ` · ${searchPage.skipped} unavailable`
                  : ""}
              </span>
              {searchPage.next_cursor && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={librarySearching}
                  onClick={() => void runLibrarySearch(searchPage.next_cursor!)}
                >
                  {t("Continue search")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={librarySearching}
                onClick={() => void runLibrarySearch()}
              >
                {t("Refresh search")}
              </Button>
            </div>
          )}
          {!libraryHits && pathQuery.trim() && !loading && !archiveEntries && (
            <p className="count-muted">
              {t("Folder filter ·")}{" "}{filteredEntries.length} of {entries.length}{" "}
              {t("loaded items")}
            </p>
          )}

          {!loading && archiveEntries && (
            <div className="file-explorer-list">
              <p className="count-muted">
                {t("Archive contents (")}{archiveEntries.length}{" "}{t("entries) — listed without extracting")}
              </p>
              <ul className="archive-entry-list">
                {archiveEntries.map((name, index) => (
                  <li key={`${index}:${name}`}>{name}</li>
                ))}
              </ul>
            </div>
          )}

          {checkedItems.length > 1 && (
            <BulkMarksBar
              items={checkedItems}
              api={{ ...marksApi, apply: markAndRefresh, applyMany: markManyAndRefresh }}
              collections={collections}
              collectionsChanged={() => setShelfRevision((n) => n + 1)}
              clear={() => setChecked([])}
            />
          )}
          {markView && !markLoading && shelfPage && (
            <div className="explorer-page-controls">
              <span role="status">{markItems.length} of {shelfPage.total} items</span>
              {shelfPage.next_offset !== null && (
                <Button size="sm" onClick={() => void openShelf(markView, shelfPage.next_offset!)}>{t("Load more items")}</Button>
              )}
            </div>
          )}
          {markLoading && <LoadingStatus>{t("Loading")}{" "}{markView?.label ?? "items"}…</LoadingStatus>}
          {showMap && !markView && !archiveEntries && !loading && (
            <SoundMap
              under={currentPath}
              selectedPath={selectedEntry?.path}
              onPick={(path) =>
                setSelectedEntry({
                  name: path.split(/[/\\]/).pop() || path,
                  path,
                  is_dir: false,
                  size: null,
                })
              }
              picked={mapPicked.map((item) => item.path)}
              onPickMany={setMapPicked}
            />
          )}
          {showMap && !markView && mapPicked.length > 0 && (
            <BulkMarksBar
              items={mapPicked}
              api={{ ...marksApi, apply: markAndRefresh, applyMany: markManyAndRefresh }}
              collections={collections}
              collectionsChanged={() => setShelfRevision((n) => n + 1)}
              clear={() => setMapPicked([])}
            />
          )}
          {!loading && !markLoading && !archiveEntries && !(showMap && !markView) && (
            <div className="library-table-keys" onKeyDown={onTableKeyDown}>
            <VirtualTable
              items={filteredEntries}
              colCount={5}
              estimateSize={42}
              tableClassName="data-table file-explorer-table"
              emptyMessage={
                markView
                  ? markView.empty
                    ? markView.empty
                    : markView.collectionId
                    ? "This collection is empty. Add sounds from the inspector."
                    : "Nothing marked yet. Select a sound and press 1-5 to rate it or F to favorite it."
                  : pathQuery || kindFilter !== "all"
                    ? "No files match these filters."
                    : "This location is empty."
              }
              header={
                <tr>
                  <th>{t("Name")}</th>
                  <th>{t("Type")}</th>
                  <th>{t("Size")}</th>
                  <th>{t("Audit")}</th>
                  <th>
                    <span title={t("Rate 0-5, F favorite, 6-9 color label while a row is selected")}>{t("Marks")}</span>
                  </th>
                </tr>
              }
              renderRow={(entry, _index, rowAttrs) => (
                <ExplorerRow
                  key={entry.path}
                  entry={entry}
                  rowAttrs={rowAttrs}
                  selected={selectedEntry?.path === entry.path}
                  autoAudition={
                    hoverAuditionPath === entry.path &&
                    isAuditionableFile(entry.name)
                  }
                  onHover={(active) =>
                    setHoverAuditionDebounced(active ? entry.path : null)
                  }
                  onSelect={() => setSelectedEntry(entry)}
                  onRowClick={(e) => onRowClick(entry, e)}
                  checked={checked.includes(entry.path)}
                  onCheck={(range) => toggleChecked(entry, range)}
                  onOpen={() => void openEntry(entry)}
                  marksApi={marksApi}
                  onMark={(change, describe) =>
                    void markAndRefresh([entry.path], change, describe)
                  }
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedEntry(entry);
                    setContextMenu({ x: e.clientX, y: e.clientY, entry });
                  }}
                />
              )}
            />
            </div>
          )}
        </div>
        <aside className="library-asset-inspector" aria-label={t("Asset inspector")}>
          <h3>{t("Inspector")}</h3>
          <div className="library-inspector-title">
            <LibraryAssetIcon
              kind={selectedEntry ? assetKind(selectedEntry) : "folder"}
              large
            />
            <strong title={selectedEntry?.path || currentPath}>
              {selectedEntry?.name || lastSegment(currentPath)}
            </strong>
            <span>{selectedEntry ? assetKind(selectedEntry) : t("Location")}</span>
          </div>
          {selectedEntry ? (
            <>
              {isAuditionableFile(selectedEntry.name) &&
                !selectedEntry.is_dir && (
                  <div
                    className="explorer-spot-preview"
                    aria-label={t("Spot preview")}
                  >
                    <AudioPreviewStrip
                      key={selectedEntry.path}
                      path={selectedEntry.path}
                      name={selectedEntry.name}
                      onTrimChange={(start, end) => {
                        auditionTrim.current = {
                          path: selectedEntry.path,
                          start,
                          end,
                        };
                      }}
                    />
                    <details className="library-spectrogram-toggle" onToggle={(e) => setSpectrogramOpen(e.currentTarget.open)} open={spectrogramOpen}>
                      <summary>{t("Spectrogram")}</summary>
                      {spectrogramOpen && <SpectrogramView key={selectedEntry.path} path={selectedEntry.path} name={selectedEntry.name} />}
                    </details>
                    <details className="library-spectrogram-toggle" onToggle={(e) => setBeatsOpen(e.currentTarget.open)} open={beatsOpen}>
                      <summary>{t("Tempo and beats")}</summary>
                      {beatsOpen && <BeatsView key={selectedEntry.path} path={selectedEntry.path} name={selectedEntry.name} />}
                    </details>
                    <details className="library-spectrogram-toggle library-tools" onToggle={(e) => setAnalysisOpen(e.currentTarget.open)} open={analysisOpen}>
                      <summary>{t("Key, chords and sections")}</summary>
                      {analysisOpen && <MusicAnalysisCard key={selectedEntry.path} path={selectedEntry.path} auto />}
                    </details>
                    <Button
                      variant="primary"
                      onClick={() => {
                        const params = new URLSearchParams({
                          path: selectedEntry.path,
                        });
                        if (stamp) params.set("run", stamp);
                        close();
                        navigate(
                          { pathname: "/studio", search: params.toString() },
                          {
                            state: {
                              studioImport: randomId(),
                              sourceTrim:
                                auditionTrim.current.path === selectedEntry.path
                                  ? [
                                      auditionTrim.current.start,
                                      auditionTrim.current.end,
                                    ]
                                  : undefined,
                            },
                          },
                        );
                      }}
                    >
                      {t("Add to mix")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setStemsOpen(true)}>
                      {t("Separate stems…")}
                    </Button>
                    <StemsDialog open={stemsOpen} onClose={() => setStemsOpen(false)} path={selectedEntry.path} name={selectedEntry.name} />
                    <Button variant="ghost" size="sm" onClick={() => setConvertOpen(true)}>
                      {t("Convert…")}
                    </Button>
                    <ConvertDialog open={convertOpen} onClose={() => setConvertOpen(false)} items={[{ path: selectedEntry.path, name: selectedEntry.name }]} />
                  </div>
                )}
              <dl>
                <dt>{t("File size")}</dt>
                <dd>{formatSize(selectedEntry.size)}</dd>
                {selectedEntry.vendor && (
                  <>
                    <dt>{t("Vendor")}</dt>
                    <dd>{selectedEntry.vendor}</dd>
                  </>
                )}
                {selectedEntry.status && (
                  <>
                    <dt>{t("Audit")}</dt>
                    <dd>{selectedEntry.status}</dd>
                  </>
                )}
              </dl>
              <details className="library-location-details">
                <summary>{t("Full path")}</summary>
                <p>{selectedEntry.path}</p>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyPath(selectedEntry.path)}
                >
                  {t("Copy path")}
                </Button>
              </details>
              {!!selectedEntry.is_dir && (
                <Button onClick={() => void openEntry(selectedEntry)}>
                  {t("Browse folder")}
                </Button>
              )}
              {!selectedEntry.is_dir && isArchiveName(selectedEntry.name) && (
                <Button onClick={() => void openEntry(selectedEntry)}>
                  {t("List archive")}
                </Button>
              )}
              {!selectedEntry.is_dir && /\.(mid|midi|rmi|smf)$/i.test(selectedEntry.name) && (
                <div className="library-tools">
                  <MidiRoll key={selectedEntry.path} path={selectedEntry.path} />
                </div>
              )}
              {!selectedEntry.is_dir && (
                <details className="library-location-details library-tools" onToggle={(e) => setNotesOpen(e.currentTarget.open)} open={notesOpen}>
                  <summary>{t("Notes and markers")}</summary>
                  {notesOpen && <NotesMarkers key={selectedEntry.path} path={selectedEntry.path} />}
                </details>
              )}
              {!selectedEntry.is_dir && (
                <MarkEditor
                  key={selectedEntry.path}
                  path={selectedEntry.path}
                  name={selectedEntry.name}
                  api={{ ...marksApi, apply: markAndRefresh }}
                  collections={collections}
                  collectionsChanged={() => setShelfRevision((n) => n + 1)}
                />
              )}
              {!selectedEntry.is_dir && assetKind(selectedEntry) === "audio" && (
                <SimilarSounds
                  path={selectedEntry.path}
                  onPick={(path) =>
                    void loadDir(path.replace(/[/\\][^/\\]*$/, ""), "", false, path)
                  }
                />
              )}
              {!selectedEntry.is_dir && isPeBinaryFile(selectedEntry.name) && (
                <Button
                  disabled={peHintBusy}
                  onClick={() => void handlePeHints(selectedEntry.path)}
                >
                  {t("Inspect binary")}
                </Button>
              )}
            </>
          ) : (
            <>
              <dl>
                <dt>{t("Loaded items")}</dt>
                <dd>{entries.length}</dd>
                <dt>{t("Audio files")}</dt>
                <dd>
                  {entries.filter((e) => assetKind(e) === "audio").length}
                </dd>
                <dt>{t("Folders")}</dt>
                <dd>{entries.filter((e) => e.is_dir).length}</dd>
              </dl>
              <p className="library-inspector-hint">
                {t("Select a file to inspect its details or audition audio.")}
              </p>
            </>
          )}
          <PeHintBanner result={peHint} busy={peHintBusy} />
          {acoustIdMsg && <p role="status">{acoustIdMsg}</p>}
        </aside>
      </div>

      {contextMenu && (
        <DropdownMenu
          open
          portalContainer={menuContainer?.current}
          onOpenChange={(next) => {
            if (!next) setContextMenu(null);
          }}
          align="start"
          ariaLabel={t("File actions")}
          trigger={
            <button
              type="button"
              className="explorer-context-anchor"
              style={{ top: contextMenu.y, left: contextMenu.x }}
              aria-hidden
              tabIndex={-1}
            />
          }
          items={contextItems}
        />
      )}
    </div>
  );
}

function ExplorerRow({
  entry,
  onOpen,
  onSelect,
  onContextMenu,
  onHover,
  selected = false,
  autoAudition = false,
  rowAttrs,
  marksApi,
  onMark,
  onRowClick,
  checked = false,
  onCheck,
}: {
  onRowClick?: (e: React.MouseEvent) => void;
  checked?: boolean;
  onCheck?: (range: boolean) => void;
  marksApi?: LibraryMarksApi;
  onMark?: (change: Parameters<LibraryMarksApi["apply"]>[1], describe?: string) => void;
  entry: BrowseEntry;
  onOpen: () => void;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onHover?: (active: boolean) => void;
  selected?: boolean;
  autoAudition?: boolean;
  rowAttrs?: VirtualRowAttrs;
}) {
  const drag = useExplorerPathDrag(entry.path);
  const auditLabel = [entry.vendor, entry.status, entry.investigation_bucket]
    .filter(Boolean)
    .join(" · ");

  return (
    <tr
      className={[entry.is_dir ? "dir-row" : "", selected ? "selected" : "", checked ? "checked" : ""]
        .filter(Boolean)
        .join(" ")}
      aria-selected={checked || selected || undefined}
      onClick={onRowClick ?? onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      draggable={drag.draggable}
      onDragStart={drag.onDragStart}
      {...rowAttrs}
    >
      <td>
        <div className="explorer-name-cell">
          {onCheck && !entry.is_dir && (
            <input
              type="checkbox"
              className="explorer-row-check"
              checked={checked}
              aria-label={`Select ${entry.name} for bulk editing`}
              title={t("Select several (Ctrl-click or Shift-click rows too)")}
              onClick={(e) => {
                e.stopPropagation();
                onCheck((e as React.MouseEvent).shiftKey);
              }}
              onChange={() => undefined}
            />
          )}
          <LibraryAssetIcon kind={assetKind(entry)} />
          <button
            type="button"
            className="linkish-btn"
            title={
              entry.is_dir
                ? t("Open this folder")
                : isArchiveName(entry.name)
                  ? t("List archive contents without extracting")
                  : t("Click to Spot-preview · drag to Scan path fields")
            }
            aria-label={
              entry.is_dir
                ? `Open folder ${entry.name}`
                : isArchiveName(entry.name)
                  ? `List archive ${entry.name}`
                  : `Select ${entry.name}`
            }
            onClick={(e) => {
              e.stopPropagation();
              if (onRowClick) onRowClick(e);
              else onSelect();
              if (e.shiftKey || e.ctrlKey || e.metaKey) return;
              if (entry.is_dir || isArchiveName(entry.name)) onOpen();
            }}
          >
            {entry.name}
          </button>
          {!entry.is_dir && isAuditionableFile(entry.name) && (
            <AudioPreviewStrip
              path={entry.path}
              name={entry.name}
              autoPlay={autoAudition}
              compact
            />
          )}
        </div>
      </td>
      <td className="library-type-cell">
        {assetKind(entry) === "audio"
          ? entry.name.split(".").pop()?.toUpperCase()
          : entry.is_dir
            ? t("Folder")
            : isArchiveName(entry.name)
              ? t("Archive")
              : t("File")}
      </td>
      <td>{formatSize(entry.size)}</td>
      <td className="explorer-audit-cell">{auditLabel || "—"}</td>
      <td className="explorer-marks-cell" onClick={(e) => e.stopPropagation()}>
        {!entry.is_dir && marksApi && onMark && (
          <RowMarks
            mark={marksApi.marks[entry.path]}
            label={entry.name}
            rate={(rating) => onMark({ rating }, `Rated ${entry.name} ${rating}/5.`)}
            favorite={(on) =>
              onMark({ favorite: on }, on ? `Added ${entry.name} to favorites.` : `Removed ${entry.name} from favorites.`)
            }
          />
        )}
      </td>
    </tr>
  );
}

interface Props {
  initialPath: string;
  fullPage?: boolean;
  secondaryPath?: string | null;
  dualPane?: boolean;
  stamp?: string | null;
  subtreeRoot?: string | null;
  pinned?: boolean;
  popOut?: boolean;
  onTogglePopOut?: () => void;
  onTogglePin?: () => void;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}

export function FileExplorerPanel({
  initialPath,
  fullPage = false,
  secondaryPath = null,
  dualPane = false,
  stamp = null,
  subtreeRoot = null,
  pinned = false,
  popOut = false,
  onTogglePin,
  onTogglePopOut,
  onClose,
  returnFocusTo,
}: Props) {
  const [treeRoots, setTreeRoots] = useState<BrowseEntry[]>([]);
  const { openPath } = useFileExplorer();
  const [compare, setCompare] = useState(false);
  const [compareStart, setCompareStart] = useState("");
  const [primaryPath, setPrimaryPath] = useState(initialPath);
  const [secondaryCurrentPath, setSecondaryCurrentPath] = useState(
    secondaryPath ?? "",
  );
  const [diffPair, setDiffPair] = useState<{
    archivePath: string;
    folderPath: string;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() => returnFocusTo ?? (
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  ));

  useEffect(() => {
    let active = true;
    void browseDirectoryEnriched("", stamp ?? "")
      .then((data) => {
        if (active) setTreeRoots(data.entries.filter((e) => e.is_dir));
      })
      .catch(() => {
        if (active) setTreeRoots([]);
      });
    return () => {
      active = false;
    };
  }, [stamp]);

  // A modal or pop-out explorer covers the workspace, so the page behind it
  // must not scroll while it is open. A pinned panel sits beside the page,
  // which stays scrollable.
  useEffect(() => {
    if (fullPage || pinned) return;
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = previous;
    };
  }, [fullPage, pinned]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    return () => {
      const restoreFocus = element.contains(document.activeElement) || document.activeElement === document.body;
      element.close();
      if (restoreFocus) {
        if (opener?.isConnected) opener.focus();
        if (document.activeElement === document.body) document.getElementById("workspace-content")?.focus();
      }
    };
  }, [opener]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || (element.open && element.matches(":modal") === !pinned)) return;
    const focused = document.activeElement;
    if (element.open) element.close();
    if (pinned) element.show();
    else element.showModal();
    if (focused instanceof HTMLElement && element.contains(focused)) focused.focus();
    else closeButton.current?.focus();
  }, [pinned]);

  const shellClass = [
    "file-explorer-shell",
    fullPage ? "route-explorer" : pinned ? "pinned" : "modal",
    popOut ? "popout" : "",
    (dualPane && secondaryPath) || compare ? "dual-pane" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const Container = fullPage ? "div" : "dialog";
  return (
    <Container
      ref={(element: HTMLElement | null) => { dialog.current = element instanceof HTMLDialogElement ? element : null; }}
      className={
        fullPage
          ? "library-workspace"
          : pinned
            ? "file-explorer-dock"
            : `file-explorer-backdrop${popOut ? " popout-mode" : ""}`
      }
      onClick={pinned || fullPage ? undefined : (event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onCancel={fullPage || pinned ? undefined : (event) => {
        event.preventDefault();
        onClose();
      }}
      role={fullPage ? "presentation" : undefined}
      aria-label={fullPage ? undefined : t("Library explorer")}
    >
      {diffPair && stamp && (
        <ArchiveDiffWizard
          stamp={stamp}
          archivePath={diffPair.archivePath}
          folderPath={diffPair.folderPath}
          onClose={() => setDiffPair(null)}
        />
      )}
      <aside
        className={shellClass}
        onClick={(e) => e.stopPropagation()}
        role={fullPage ? "region" : undefined}
        aria-label={fullPage ? t("Library explorer") : undefined}
      >
        {fullPage ? (
          <div className="library-view-tools">
            <div className="library-view-mode">
              <Button
                size="sm"
                active={!compare}
                aria-pressed={!compare}
                onClick={() => setCompare(false)}
              >
                {t("Browse")}
              </Button>
              <Button
                size="sm"
                active={compare}
                aria-pressed={compare}
                onClick={() => {
                  setCompareStart(primaryPath || treeRoots[0]?.path || "");
                  setCompare(true);
                }}
              >
                {t("Compare folders")}
              </Button>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={!primaryPath && !treeRoots.length}
              onClick={() => openPath(primaryPath || treeRoots[0].path)}
            >
              {t("Open as panel")}
            </Button>
          </div>
        ) : (
          <header className="file-explorer-header">
            <div>
              <h2>{t("Library explorer")}</h2>
              {subtreeRoot && (
                <p
                  className="count-muted"
                  title={t("Subtree filter for current tab")}
                >
                  {t("Filtered to:")}{" "}{subtreeRoot}
                </p>
              )}
            </div>
            <div className="file-explorer-header-actions">
              <Button
                variant="secondary"
                size="sm"
                active={popOut}
                title={
                  popOut ? t("Standard width panel") : t("Pop out wide explorer")
                }
                onClick={onTogglePopOut}
              >
                {popOut ? t("Standard") : t("Pop out")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                active={pinned}
                title={
                  pinned
                    ? t("Unpin panel (closes on backdrop click)")
                    : t("Pin panel docked on the right")
                }
                onClick={onTogglePin}
              >
                {pinned ? t("Unpin") : t("Pin")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                ref={closeButton}
                onClick={onClose}
                title={t("Close explorer (Esc)")}
              >
                {t("Close")}
              </Button>
            </div>
          </header>
        )}

        <div
          className={
            (dualPane && secondaryPath) || compare
              ? "file-explorer-dual"
              : "file-explorer-single"
          }
        >
          <ExplorerPane
            workspace={fullPage}
            menuContainer={fullPage || pinned ? undefined : dialog}
            paneId={
              (dualPane && secondaryPath) || compare ? "primary" : "single"
            }
            initialPath={
              initialPath ||
              (fullPage && treeRoots.length === 1 ? treeRoots[0].path : "")
            }
            stamp={stamp}
            subtreeRoot={subtreeRoot ?? null}
            treeRoots={treeRoots}
            showTree
            onPathChange={setPrimaryPath}
            peerPath={
              (dualPane && secondaryPath) || compare
                ? secondaryCurrentPath
                : null
            }
            onRequestDiff={
              stamp
                ? (archivePath, folderPath) =>
                    setDiffPair({ archivePath, folderPath })
                : undefined
            }
          />
          {((dualPane && secondaryPath) || compare) && (
            <ExplorerPane
              workspace={fullPage}
              menuContainer={fullPage || pinned ? undefined : dialog}
              paneId="secondary"
              initialPath={secondaryPath ?? compareStart}
              stamp={stamp}
              subtreeRoot={subtreeRoot ?? null}
              treeRoots={treeRoots}
              showTree={false}
              onPathChange={setSecondaryCurrentPath}
              peerPath={primaryPath}
              onRequestDiff={
                stamp
                  ? (archivePath, folderPath) =>
                      setDiffPair({ archivePath, folderPath })
                  : undefined
              }
            />
          )}
        </div>
      </aside>
    </Container>
  );
}

export function LibraryWorkspace({ stamp }: { stamp?: string | null }) {
  const { search } = useLocation();
  const [last] = useState(() => {
    try {
      return sessionStorage.getItem(LAST_PATH_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const initial = new URLSearchParams(search).get("path") || last;
  return (
    <FileExplorerPanel
      fullPage
      initialPath={initial}
      stamp={stamp}
      onClose={() => undefined}
    />
  );
}
