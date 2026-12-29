import { useState } from "react";
import { DropdownMenu } from "../../ui/DropdownMenu";
import type { DropdownItem } from "../../ui/DropdownMenu";
import { listRecent } from "../../studio/projectIo";
import type { RecentProject } from "../../studio/projectIo";

import { t } from "../../i18n";
export type ProjectMenuApi = {
  disabled: boolean;
  /** Name of the file the session was opened from or last saved to. */
  file?: string;
  newProject: () => void;
  open: () => void;
  importProject: () => void;
  save: () => void;
  saveAs: () => void;
  openRecent: (recent: RecentProject) => void;
  /** Extra entries (other DAW imports) shown after the Studio project entries. */
  extra?: DropdownItem[];
  /** Saving to and opening from the signed-in account, when the server keeps projects. */
  account?: { label: string; save: () => void; open: () => void };
};

/** The Studio's File menu: new, open, recent, import into this session, save and save as. */
export function ProjectMenu({ api }: { api: ProjectMenuApi }) {
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const items: DropdownItem[] = [
    { id: "new", label: "New project", title: "Start an empty session (Undo brings the current one back)", onSelect: api.newProject },
    { id: "open", label: "Open project…", title: "Open an Audiotheca Studio project (.audiotheca), replacing this session", onSelect: api.open },
    { id: "import", label: "Import project into this session…", title: "Add another project's tracks at the playhead", onSelect: api.importProject },
    ...(api.extra ?? []),
    { id: "save", label: api.file ? "Save" : "Save project file", title: api.file ? "Save to " + api.file : "Save a portable .audiotheca file", onSelect: api.save },
    { id: "saveAs", label: "Save as…", title: "Save a copy under a new name", onSelect: api.saveAs },
    ...(api.account
      ? [
          { id: "account-save", label: "Save to " + api.account.label, title: "Keep a copy on the Audiotheca server, in " + api.account.label, onSelect: api.account.save },
          { id: "account-open", label: "Open from " + api.account.label + "…", title: "Open a project saved in " + api.account.label, onSelect: api.account.open },
        ]
      : []),
    ...(recent.length ? [{ id: "recent-label", label: <small className="daw-menu-label">{t("Recent projects")}</small>, disabled: true }] : []),
    ...recent.map((r) => ({
      id: "recent-" + r.id,
      label: (
        <span className="daw-recent">
          <span>{r.name}</span>
          <small>{r.target.kind === "path" ? r.target.path : r.target.kind === "account" ? t("Saved in your account") : new Date(r.at).toLocaleString()}</small>
        </span>
      ),
      title: r.target.kind === "path" ? r.target.path : r.name,
      onSelect: () => api.openRecent(r),
    })),
  ];
  return (
    <DropdownMenu
      align="start"
      ariaLabel={t("Project file")}
      onOpenChange={(open) => {
        if (open) void listRecent().then(setRecent);
      }}
      trigger={
        <button type="button" className="daw-button daw-file-menu" disabled={api.disabled} aria-label={t("File menu")}>
          {t("File ▾")}
        </button>
      }
      items={items}
    />
  );
}
