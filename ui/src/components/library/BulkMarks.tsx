import { useEffect, useMemo, useState } from "react";
import { addToCollection, createCollection, type LibraryCollection, type MarkColor } from "../../api/library";
import { Button, Dialog, useToast } from "../../ui";
import { count } from "../../utils/format";
import { SendToNoctifluxButton } from "../NoctifluxPanel";
import { COLOR_LABELS, ColorPicker, StarRating } from "./MarkControls";
import { FileTagsDialog } from "./FileTagsDialog";
import { ConvertDialog } from "./ConvertDialog";
import { fetchSoundTypes } from "../../api/features";
import { editAll, parseTags, sameTags, tagChanges, type TagRow } from "./TagGrid";
import type { LibraryMarksApi } from "./useLibraryMarks";

import { t } from "../../i18n";
const AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|mp3|ogg|m4a)$/i;

interface Item {
  path: string;
  name: string;
}

const NEW_COLLECTION = "__new__";

/** Bar shown while several Library items are selected: mark, tag and collect them together. */
export function BulkMarksBar({ items, api, collections, collectionsChanged, clear }: {
  items: Item[];
  api: LibraryMarksApi;
  collections: LibraryCollection[];
  collectionsChanged: () => void;
  clear: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [fileTags, setFileTags] = useState(false);
  const [converting, setConverting] = useState(false);
  const [suggested, setSuggested] = useState<Record<string, string[]> | undefined>();
  const [suggesting, setSuggesting] = useState(false);
  const [collection, setCollection] = useState("");
  const [newName, setNewName] = useState<string | null>(null);
  const toast = useToast();
  const paths = items.map((item) => item.path);
  const label = count(items.length, "item");

  async function collect(id: string) {
    const target = collections.find((c) => c.id === id);
    if (!target) return;
    try {
      const res = await addToCollection(id, paths);
      collectionsChanged();
      toast({ message: `Added ${count(res.added, "item")} to ${target.name}.`, tone: "success" });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  }

  async function collectNew(name: string) {
    const clean = name.trim();
    if (!clean) return;
    try {
      const made = await createCollection(clean, paths);
      collectionsChanged();
      setNewName(null);
      toast({ message: `Made the collection ${made.name} with ${label}.`, tone: "success" });
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  }

  async function suggest() {
    const audio = items.filter((item) => AUDIO.test(item.name)).slice(0, 200);
    if (!audio.length) {
      toast({ message: "Select audio files to suggest tags from their sound." });
      return;
    }
    setSuggesting(true);
    try {
      const res = await fetchSoundTypes(audio.map((item) => item.path));
      const found = Object.fromEntries(res.results.map((r) => [r.path, r.types.map((t) => t.label)]));
      const heard = Object.values(found).filter((labels) => labels.length).length;
      if (!heard) {
        toast({ message: "No clear sound types were heard in the selected files." });
        return;
      }
      setSuggested(found);
      setEditing(true);
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSuggesting(false);
    }
  }

  return (
    <div className="library-bulk-bar" role="toolbar" aria-label={`${label} selected`}>
      <strong>{label} selected</strong>
      <StarRating value={0} label={`${label}`} onChange={(rating) => void api.apply(paths, { rating }, `Rated ${label} ${rating}/5.`)} />
      <Button size="sm" variant="ghost" onClick={() => void api.apply(paths, { favorite: true }, `Added ${label} to favorites.`)}>
        {t("Favorite")}
      </Button>
      <ColorPicker
        value=""
        onChange={(color: MarkColor | "") =>
          void api.apply(paths, { color }, color ? `Labeled ${label} ${COLOR_LABELS[color].toLowerCase()}.` : `Cleared color on ${label}.`)
        }
      />
      <Button size="sm" variant="secondary" onClick={() => { setSuggested(undefined); setEditing(true); }}>
        {t("Edit tags…")}
      </Button>
      <Button size="sm" variant="ghost" disabled={suggesting} title={t("Listen to the selected files and propose tags such as kick, snare or pad")} onClick={() => void suggest()}>
        {suggesting ? t("Listening…") : t("Suggest tags…")}
      </Button>
      <Button size="sm" variant="ghost" title={t("Write tags into the sidecar file beside each audio file")} onClick={() => setFileTags(true)}>
        {t("File tags…")}
      </Button>
      <Button size="sm" variant="ghost" title={t("Make copies in another format, sample rate or bit depth")} onClick={() => setConverting(true)}>
        {t("Convert…")}
      </Button>
      {newName === null ? (
        <label className="library-bulk-collect">
          <span className="visually-hidden">{t("Add selected items to a collection")}</span>
          <select
            value={collection}
            onChange={(e) => {
              setCollection("");
              if (e.target.value === NEW_COLLECTION) setNewName("");
              else void collect(e.target.value);
            }}
          >
            <option value="">{t("Add to collection…")}</option>
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value={NEW_COLLECTION}>{t("New collection…")}</option>
          </select>
        </label>
      ) : (
        <form
          className="library-bulk-collect"
          onSubmit={(e) => {
            e.preventDefault();
            void collectNew(newName);
          }}
        >
          <label>
            <span className="visually-hidden">{t("New collection name")}</span>
            <input autoFocus value={newName} maxLength={120} placeholder={t("Collection name")} onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setNewName(null)} />
          </label>
          <Button size="sm" variant="secondary" type="submit" disabled={!newName.trim()}>
            {t("Create")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setNewName(null)}>
            {t("Cancel")}
          </Button>
        </form>
      )}
      <SendToNoctifluxButton
        paths={paths}
        onSent={(sent) => toast({ message: `Sent ${count(sent, "job")} to Noctiflux.`, tone: "success" })}
      />
      <Button size="sm" variant="ghost" onClick={clear}>
        {t("Clear selection")}
      </Button>
      <TagGridDialog open={editing} onClose={() => setEditing(false)} items={items} api={api} suggested={suggested} />
      <FileTagsDialog open={fileTags} onClose={() => setFileTags(false)} items={items} />
      <ConvertDialog open={converting} onClose={() => setConverting(false)} items={items.filter((item) => AUDIO.test(item.name))} />
    </div>
  );
}

/** Spreadsheet-style tag editor: every selected item on a row, changes previewed before saving. */
export function TagGridDialog({ open, onClose, items, api, suggested }: {
  open: boolean;
  onClose: () => void;
  items: Item[];
  api: LibraryMarksApi;
  /** Tags to propose per path (added to each row's text, so they show as changes to review). */
  suggested?: Record<string, string[]>;
}) {
  const [rows, setRows] = useState<TagRow[]>([]);
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRows(items.map((item) => {
      const before = api.marks[item.path]?.tags ?? [];
      const proposed = [...before, ...(suggested?.[item.path] ?? []).filter((t) => !before.includes(t))];
      return { path: item.path, name: item.name, before, text: proposed.join(", ") };
    }));
    setAdd("");
    setRemove("");
    // Rows are taken once when the dialog opens; edits must not be reset by later lookups.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const changes = useMemo(() => tagChanges(rows), [rows]);
  const changed = changes.reduce((sum, group) => sum + group.paths.length, 0);
  const existing = useMemo(() => {
    const tags = new Set<string>();
    for (const row of rows) for (const tag of parseTags(row.text)) tags.add(tag);
    return [...tags].sort();
  }, [rows]);

  async function save() {
    setSaving(true);
    await api.applyMany(
      changes.map((group) => ({ paths: group.paths, change: { tags: group.tags } })),
      `Updated tags on ${count(changed, "item")}.`,
    );
    setSaving(false);
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={`Edit tags on ${count(items.length, "item")}`}
      description={t("Edit any row, or add and remove tags on every row at once. Changed rows are highlighted and nothing is saved until you choose Save.")}
      footer={
        <>
          <span className="count-muted" role="status">
            {changed ? `${count(changed, "item")} will change` : t("No changes yet")}
          </span>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" disabled={!changed || saving} onClick={() => void save()}>
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </>
      }
    >
      <div className="tag-grid-all">
        <label>
          <span>{t("Add to all")}</span>
          <input
            value={add}
            placeholder={t("drums, dusty")}
            onChange={(e) => setAdd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && add.trim()) {
                e.preventDefault();
                setRows((r) => editAll(r, parseTags(add), []));
                setAdd("");
              }
            }}
          />
        </label>
        <Button size="sm" disabled={!add.trim()} onClick={() => { setRows((r) => editAll(r, parseTags(add), [])); setAdd(""); }}>
          {t("Add")}
        </Button>
        <label>
          <span>{t("Remove from all")}</span>
          <select value={remove} onChange={(e) => setRemove(e.target.value)}>
            <option value="">{t("Choose a tag…")}</option>
            {existing.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" disabled={!remove} onClick={() => { setRows((r) => editAll(r, [], [remove])); setRemove(""); }}>
          {t("Remove")}
        </Button>
      </div>
      <div className="tag-grid-scroll">
        <table className="data-table tag-grid">
          <thead>
            <tr>
              <th>{t("Item")}</th>
              <th>{t("Tags (comma separated)")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const dirty = !sameTags(parseTags(row.text), row.before);
              return (
                <tr key={row.path} className={dirty ? "changed" : undefined}>
                  <td title={row.path}>{row.name}</td>
                  <td>
                    <input
                      aria-label={`Tags for ${row.name}`}
                      value={row.text}
                      onChange={(e) => {
                        const text = e.target.value;
                        setRows((r) => r.map((item, i) => (i === index ? { ...item, text } : item)));
                      }}
                    />
                    {dirty && (
                      <small className="tag-grid-was">was: {row.before.join(", ") || t("no tags")}</small>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
