import { useEffect, useState } from "react";
import {
  restoreFileTags,
  writeFileTags,
  type FileTagResult,
  type FileTagsResponse,
  type TagChange,
} from "../../api/client";
import { Button, Dialog, useToast } from "../../ui";
import { count } from "../../utils/format";
import { NAME_PATTERN_EXAMPLES, compileNamePattern, tagsFromName } from "../../utils/nameTags";

import { t } from "../../i18n";
interface Item {
  path: string;
  name: string;
}

interface FieldRow {
  key: string;
  value: string;
}

const CHANGE_MARK: Record<TagChange["change"], string> = {
  added: "Added",
  changed: "Changed",
  removed: "Removed",
};

function cleanFields(rows: FieldRow[]): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key) tags[key] = row.value.trim();
  }
  return tags;
}

function splitNames(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function tagText(tags: Record<string, string> | undefined): string {
  const entries = Object.entries(tags ?? {});
  return entries.length ? entries.map(([k, v]) => `${k}: ${v}`).join(", ") : "No tags yet";
}

/**
 * Write tags into the sidecar files beside each selected item. Every edit is
 * previewed as an old-vs-new diff per file before anything is written, and
 * the write can be undone from the toast.
 */
export function FileTagsDialog({ open, onClose, items }: { open: boolean; onClose: () => void; items: Item[] }) {
  const [fields, setFields] = useState<FieldRow[]>([{ key: "", value: "" }]);
  const [removeText, setRemoveText] = useState("");
  const [namePattern, setNamePattern] = useState("");
  const [preview, setPreview] = useState<FileTagsResponse | null>(null);
  const [error, setError] = useState("");
  const [writing, setWriting] = useState(false);
  const toast = useToast();
  const paths = items.map((item) => item.path);
  const tags = cleanFields(fields);
  const remove = splitNames(removeText);
  const compiled = namePattern.trim() ? compileNamePattern(namePattern) : null;
  const patternError = compiled && "error" in compiled ? compiled.error : "";
  const perFile: Record<string, Record<string, string>> = {};
  if (compiled && !("error" in compiled)) {
    for (const path of paths) {
      const found = tagsFromName(path, compiled);
      if (found) perFile[path] = found;
    }
  }
  const nameMatches = Object.keys(perFile).length;
  const editing = Object.keys(tags).length > 0 || remove.length > 0 || nameMatches > 0;
  const requestKey = JSON.stringify([paths, tags, remove, perFile]);

  useEffect(() => {
    if (!open) return;
    setFields([{ key: "", value: "" }]);
    setRemoveText("");
    setNamePattern("");
    setPreview(null);
    setError("");
  }, [open]);

  useEffect(() => {
    if (!open || !paths.length) return;
    let current = true;
    const timer = setTimeout(() => {
      writeFileTags(paths, tags, remove, false, perFile)
        .then((res) => {
          if (!current) return;
          setPreview(res);
          setError("");
        })
        .catch((err: Error) => current && setError(err.message));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // requestKey stands in for paths, tags and remove, which are rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, requestKey]);

  async function write() {
    setWriting(true);
    try {
      const res = await writeFileTags(paths, tags, remove, true, perFile);
      const written = res.results.filter((row) => row.applied && row.before);
      const undo = written.map((row) => ({ path: row.path, tags: row.before ?? {} }));
      toast({
        tone: "success",
        message: `Wrote tags to ${count(res.applied, "file")}.`,
        undo: undo.length
          ? async () => {
              const back = await restoreFileTags(undo);
              toast({ tone: "info", message: `Put back the old tags on ${count(back.restored, "file")}.` });
            }
          : undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWriting(false);
    }
  }

  const rows: FileTagResult[] = preview?.results ?? [];
  const changed = rows.filter((row) => row.changes?.length);
  const problems = rows.filter((row) => row.error);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={`File tags on ${count(items.length, "item")}`}
      description={t("These tags are written to a small .audiotheca.json file beside each audio file, never into the audio itself. Every change is shown below before anything is written.")}
      footer={
        <>
          <span className="count-muted" role="status">
            {editing && preview
              ? `${count(preview.changed, "file")} will change`
              : t("Add or remove a tag to see the changes")}
          </span>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" disabled={!editing || !preview?.changed || writing} onClick={() => void write()}>
            {writing ? t("Writing…") : t("Write tags")}
          </Button>
        </>
      }
    >
      <div className="file-tags-fields">
        {fields.map((field, index) => (
          <div className="file-tags-field" key={index}>
            <label>
              <span>{t("Tag")}</span>
              <input
                value={field.key}
                placeholder="vendor"
                onChange={(e) => setFields((all) => all.map((f, i) => (i === index ? { ...f, key: e.target.value } : f)))}
              />
            </label>
            <label>
              <span>{t("Value")}</span>
              <input
                value={field.value}
                placeholder={t("Acme Audio")}
                onChange={(e) => setFields((all) => all.map((f, i) => (i === index ? { ...f, value: e.target.value } : f)))}
              />
            </label>
            {fields.length > 1 && (
              <Button size="sm" variant="ghost" aria-label={`Remove tag row ${index + 1}`} onClick={() => setFields((all) => all.filter((_, i) => i !== index))}>
                {t("Remove")}
              </Button>
            )}
          </div>
        ))}
        <Button size="sm" variant="secondary" onClick={() => setFields((all) => [...all, { key: "", value: "" }])}>
          {t("Add another tag")}
        </Button>
        <label className="file-tags-remove">
          <span>{t("Remove these tags (comma separated)")}</span>
          <input value={removeText} placeholder={t("bpm, old_vendor")} onChange={(e) => setRemoveText(e.target.value)} />
        </label>
        <label className="file-tags-remove">
          <span>{t("Read tags from file names")}</span>
          <input
            value={namePattern}
            placeholder={t("{artist} - {title}")}
            list="file-tags-name-patterns"
            aria-describedby="file-tags-name-help"
            onChange={(e) => setNamePattern(e.target.value)}
          />
          <datalist id="file-tags-name-patterns">
            {NAME_PATTERN_EXAMPLES.map((example) => (
              <option key={example} value={example} />
            ))}
          </datalist>
        </label>
        <p id="file-tags-name-help" className="count-muted" role={namePattern.trim() ? "status" : undefined}>
          {patternError ||
            (namePattern.trim()
              ? `The pattern fits ${count(nameMatches, "file name")} of ${paths.length}. Files that don't fit get only the tags above.`
              : t("Each {field} becomes a tag from that part of the name; {_} skips a part."))}
        </p>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {preview && !editing && (
        <div className="tag-grid-scroll">
          <table className="data-table">
            <caption className="visually-hidden">{t("Current file tags")}</caption>
            <thead>
              <tr>
                <th>{t("File")}</th>
                <th>{t("Current tags")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.path}>
                  <td title={row.path}>{baseName(row.path)}</td>
                  <td>{row.error ? t("Not a file, skipped") : tagText(row.before)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {preview && editing && (
        <div className="tag-grid-scroll">
          {changed.length ? (
            <table className="data-table file-tags-diff">
              <caption className="visually-hidden">{t("Changes that will be written")}</caption>
              <thead>
                <tr>
                  <th>{t("File")}</th>
                  <th>{t("Tag")}</th>
                  <th>{t("Before")}</th>
                  <th>{t("After")}</th>
                </tr>
              </thead>
              <tbody>
                {changed.slice(0, 200).flatMap((row) =>
                  (row.changes ?? []).map((change, i) => (
                    <tr key={`${row.path}:${change.key}`} className={`tag-${change.change}`}>
                      <td title={row.path}>{i === 0 ? baseName(row.path) : ""}</td>
                      <td>
                        {change.key} <span className="count-muted">({CHANGE_MARK[change.change]})</span>
                      </td>
                      <td className="tag-old">{change.old ?? "—"}</td>
                      <td className="tag-new">{change.new ?? "—"}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          ) : (
            <p className="count-muted">{t("No file would change: every file already has these tags.")}</p>
          )}
          {preview.total - preview.changed - problems.length > 0 && changed.length > 0 && (
            <p className="count-muted">
              {count(preview.total - preview.changed - problems.length, "file")}{" "}{t("already match and will be left alone.")}
            </p>
          )}
        </div>
      )}
      {problems.length > 0 && (
        <p className="count-muted">{count(problems.length, "item")}{" "}{t("skipped because only files can have tags.")}</p>
      )}
    </Dialog>
  );
}
