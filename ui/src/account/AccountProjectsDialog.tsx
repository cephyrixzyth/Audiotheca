import { useEffect, useState } from "react";
import { deleteAccountProject, listAccountProjects, renameAccountProject, type AccountProject } from "../api/account";
import { Button, Dialog } from "../ui";
import { LoadingStatus } from "../ui/LoadingStatus";
import "./account.css";
import { useConfirm } from "../components/ReviewWorkbench";

import { t } from "../i18n";
const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";

/** Lists the Studio projects saved in the signed-in account, to open, rename or delete. */
export function AccountProjectsDialog({ open, label, onClose, onOpen }: {
  open: boolean;
  label: string;
  onClose: () => void;
  onOpen: (project: AccountProject) => void;
}) {
  const [projects, setProjects] = useState<AccountProject[] | null>(null);
  const [error, setError] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [limit, setLimit] = useState<number>();
  const reload = () => listAccountProjects().then(result => {
    setProjects(result.projects);
    setLimit(result.max_bytes);
  }, (e) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    if (!open) return;
    setProjects(null);
    setError("");
    void reload();
  }, [open]);
  const act = async (work: () => Promise<unknown>) => {
    setError("");
    try {
      await work();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const { confirm, dialog: confirmDialog } = useConfirm();
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} title={t("Open from {place}", { place: label })} description={t("Projects saved here are kept on the Audiotheca server and only you can open them.")}>
      <div className="account-dialog-body">
        {confirmDialog}
        {limit && <p className="account-note">{t("Server limit of {size} MiB per project. An upstream proxy may allow less.", { size: limit / 1048576 })}</p>}
        {!projects ? (
          <p className="account-note">{error ? "" : <LoadingStatus>{t("Loading projects…")}</LoadingStatus>}</p>
        ) : projects.length === 0 ? (
          <p className="account-note">{t("Nothing saved yet. Use File → Save to {place} in the Studio.", { place: label })}</p>
        ) : (
          <ul className="account-projects">
            {projects.map((p) => (
              <li key={p.id}>
                {renaming?.id === p.id ? (
                  <form className="account-form form-row" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); void act(() => renameAccountProject(p.id, renaming.name)).then(() => setRenaming(null)); }}>
                    <label>{t("Name")}<input autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} maxLength={120} /></label>
                    <Button type="submit" size="sm" variant="primary">{t("Save")}</Button>
                    <Button size="sm" onClick={() => setRenaming(null)}>{t("Cancel")}</Button>
                  </form>
                ) : (
                  <>
                    <span className="name" title={p.name}>{p.name}<br /><small>{new Date(p.updated_at * 1000).toLocaleString()} · {sizeLabel(p.size)}</small></span>
                    <Button size="sm" variant="primary" onClick={() => onOpen(p)}>{t("Open")}</Button>
                    <Button size="sm" onClick={() => setRenaming({ id: p.id, name: p.name })}>{t("Rename")}</Button>
                    <Button size="sm" variant="danger" onClick={() => confirm({ title: t("Delete “{name}” from {place}?", { name: p.name, place: label }), detail: t("The project file is removed from the server."), action: t("Delete project"), danger: true, run: () => act(() => deleteAccountProject(p.id)) })}>{t("Delete")}</Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {error && <p className="account-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
