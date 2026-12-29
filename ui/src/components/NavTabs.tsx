import { Link, useLocation } from "react-router-dom";
import type { MouseEventHandler } from "react";
import type { TabId } from "../types";
import { pathForTab, workspaceLocation } from "../routes";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { LIBRARY_TAB_IDS, REVIEW_TAB_IDS, SYSTEM_TAB_IDS, primaryNavId, tabDef, tabForPrimaryNav, type PrimaryNavId } from "../utils/navTabs";

import { msg, t } from "../i18n";
export type { TabDef } from "../utils/navTabs";
export { ALL_TABS, REVIEW_TAB_IDS, SYSTEM_TAB_IDS } from "../utils/navTabs";

const sections: Array<{ id: PrimaryNavId; label: string }> = [
  { id: "dashboard", label: msg("Dashboard") }, { id: "library", label: msg("Library") },
  { id: "listen", label: msg("Listen") },
  { id: "scan", label: msg("Scan") }, { id: "review", label: msg("Review") },
  { id: "studio", label: msg("Studio") }, { id: "system", label: msg("System") }, { id: "help", label: msg("Help") },
];

interface Props { tab: TabId; scanActive?: boolean; onNavigate?: MouseEventHandler<HTMLAnchorElement> }

export function NavTabs({ tab, onNavigate, scanActive }: Props) {
  const { search } = useLocation();
  return <nav aria-label={t("Main sections")} className="directory-list">
    {sections.map(({ id, label }) => {
      const active = primaryNavId(tab) === id;
      return <Link key={id} to={workspaceLocation(pathForTab(tabForPrimaryNav(id, tab)), search)}
        className="directory-link" aria-current={active ? "page" : undefined}
        data-state={active ? "active" : "inactive"} title={t(label)} onClick={onNavigate}>
        <WorkspaceIcon name={id} /><span>{t(label)}</span>{id === "scan" && scanActive && <i className="scan-live-dot" aria-label={t("Scan running")} />}
      </Link>;
    })}
  </nav>;
}

export function SectionTabs({ tab }: Props) {
  const { search } = useLocation();
  const family = primaryNavId(tab);
  const ids = family === "review" ? REVIEW_TAB_IDS : family === "system" ? SYSTEM_TAB_IDS : family === "library" ? LIBRARY_TAB_IDS : [];
  if (!ids.length) return null;
  return <nav aria-label={family === "review" ? t("Review sections") : family === "library" ? t("Library sections") : t("System sections")} className="workspace-sections">
    {ids.map(id => <Link key={id} to={workspaceLocation(pathForTab(id), search)} className="workspace-section"
      aria-current={tab === id ? "page" : undefined} data-state={tab === id ? "active" : "inactive"}
      title={t(tabDef(id).title)}>{t(tabDef(id).label)}</Link>)}
  </nav>;
}
