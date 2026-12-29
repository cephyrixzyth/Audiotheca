import { Link, useLocation } from "react-router-dom";
import type { MouseEventHandler } from "react";
import type { TabId } from "../types";
import { pathForTab, workspaceLocation } from "../routes";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { LIBRARY_TAB_IDS, REVIEW_TAB_IDS, SYSTEM_TAB_IDS, primaryNavId, tabDef, tabForPrimaryNav, type PrimaryNavId } from "../utils/navTabs";

export type { TabDef } from "../utils/navTabs";
export { ALL_TABS, REVIEW_TAB_IDS, SYSTEM_TAB_IDS } from "../utils/navTabs";

const sections: Array<{ id: PrimaryNavId; label: string }> = [
  { id: "dashboard", label: "Dashboard" }, { id: "library", label: "Library" },
  { id: "listen", label: "Listen" },
  { id: "scan", label: "Scan" }, { id: "review", label: "Review" },
  { id: "studio", label: "Studio" }, { id: "system", label: "System" }, { id: "help", label: "Help" },
];

interface Props { tab: TabId; scanActive?: boolean; onNavigate?: MouseEventHandler<HTMLAnchorElement> }

export function NavTabs({ tab, onNavigate, scanActive }: Props) {
  const { search } = useLocation();
  return <nav aria-label="Main sections" className="directory-list">
    {sections.map(({ id, label }) => {
      const active = primaryNavId(tab) === id;
      return <Link key={id} to={workspaceLocation(pathForTab(tabForPrimaryNav(id, tab)), search)}
        className="directory-link" aria-current={active ? "page" : undefined}
        data-state={active ? "active" : "inactive"} title={label} onClick={onNavigate}>
        <WorkspaceIcon name={id} /><span>{label}</span>{id === "scan" && scanActive && <i className="scan-live-dot" aria-label="Scan running" />}
      </Link>;
    })}
  </nav>;
}

export function SectionTabs({ tab }: Props) {
  const { search } = useLocation();
  const family = primaryNavId(tab);
  const ids = family === "review" ? REVIEW_TAB_IDS : family === "system" ? SYSTEM_TAB_IDS : family === "library" ? LIBRARY_TAB_IDS : [];
  if (!ids.length) return null;
  return <nav aria-label={family === "review" ? "Review sections" : family === "library" ? "Library sections" : "System sections"} className="workspace-sections">
    {ids.map(id => <Link key={id} to={workspaceLocation(pathForTab(id), search)} className="workspace-section"
      aria-current={tab === id ? "page" : undefined} data-state={tab === id ? "active" : "inactive"}
      title={tabDef(id).title}>{tabDef(id).label}</Link>)}
  </nav>;
}
