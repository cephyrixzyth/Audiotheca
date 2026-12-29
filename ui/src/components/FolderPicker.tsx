import { useCallback, useEffect, useRef, useState } from "react";
import { browseTreeChildren, fetchLibraryRoots, saveLibraryRoots, type BrowseEntry } from "../api/client";
import { isTauri } from "../platform";
import { Button, Dialog } from "../ui";
import { isUnderAnyRoot } from "../utils/folderPicker";

import { t } from "../i18n";
interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Folder to start in. Falls back to the configured roots when it cannot be listed. */
  initialPath?: string;
  onSelect: (path: string) => void;
}

/**
 * Pick a folder the server can scan. Paths come from the API's own directory
 * listing, so in Docker and on a NAS they are server paths rather than paths on
 * the viewing computer. The desktop app can also open the native folder dialog;
 * a folder chosen there outside the configured roots is added to them so the
 * scan accepts it.
 */
export function FolderPicker({ open, onOpenChange, title, initialPath = "", onSelect }: Props) {
  const [path, setPath] = useState("");
  const [parent, setParent] = useState<string | null>(null);
  const [folders, setFolders] = useState<BrowseEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async (next: string, after = "", initial = false) => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const page = await browseTreeChildren(next, after);
      if (id !== request.current) return;
      setPath(page.path ?? next);
      setParent(page.parent ?? null);
      setFolders((prev) => (after ? [...prev, ...page.children] : page.children));
      setCursor(page.next_cursor ?? null);
    } catch (err) {
      if (id !== request.current) return;
      if (initial && next) {
        // The typed path may be missing or outside the roots: start at the roots instead.
        void load("");
        return;
      }
      setError(err instanceof Error ? err.message : "Could not list folders");
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load(initialPath.trim(), "", true);
    else request.current++;
  }, [open, initialPath, load]);

  function choose(selected: string) {
    onSelect(selected);
    onOpenChange(false);
  }

  async function chooseNative() {
    setError(null);
    try {
      const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
      const picked = await openDialog({ directory: true, multiple: false, title, defaultPath: path || undefined });
      if (typeof picked !== "string" || !picked.trim()) return;
      const { roots } = await fetchLibraryRoots();
      if (!isUnderAnyRoot(picked, roots)) await saveLibraryRoots([...roots, picked]);
      choose(picked);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the folder dialog");
    }
  }

  const atRoots = !path;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      layerClassName="folder-picker-layer"
      description={atRoots ? t("Library roots the server can scan") : undefined}
      footer={
        <div className="toolbar folder-picker-actions">
          {isTauri() && (
            <Button variant="ghost" onClick={() => void chooseNative()}>
              {t("Other folder…")}
            </Button>
          )}
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" disabled={atRoots || loading} onClick={() => choose(path)}>
            {t("Use this folder")}
          </Button>
        </div>
      }
    >
      <div className="folder-picker">
        <div className="folder-picker-location">
          <Button
            variant="ghost"
            aria-label={t("Parent folder")}
            disabled={atRoots || loading}
            onClick={() => void load(parent ?? "")}
          >
            {t("↑ Up")}
          </Button>
          <code className="folder-picker-path">{atRoots ? t("Library roots") : path}</code>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <ul className="folder-picker-list" aria-busy={loading}>
          {folders.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className="folder-picker-row"
                aria-label={`Open ${entry.name}`}
                title={entry.path}
                onClick={() => void load(entry.path)}
                onDoubleClick={() => choose(entry.path)}
              >
                <span aria-hidden="true">📁</span> {entry.name}
              </button>
            </li>
          ))}
          {!loading && !error && folders.length === 0 && (
            <li className="count-muted">{atRoots ? t("No library roots are configured.") : t("No subfolders.")}</li>
          )}
        </ul>
        {cursor && (
          <Button variant="ghost" disabled={loading} onClick={() => void load(path, cursor)}>
            {t("Load more folders")}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
