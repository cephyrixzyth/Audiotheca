import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { NavTabs } from "./NavTabs";
import { ThemeSwitcher } from "./ThemeSwitcher";
import { AccountMenu } from "../account/AccountMenu";
import { OPEN_COMMAND_PALETTE_EVENT } from "./CommandPalette";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { useFileExplorer } from "../contexts/FileExplorerContext";
import { primaryNavId, tabDef } from "../utils/navTabs";
import { NAV_MODE_EVENT, readLastVisible, readNavMode, storeNavMode, type NavMode } from "../utils/navMode";
import type { TabId } from "../types";

export const pageTitles: Partial<Record<TabId, string>> = {
  dashboard: "Library workspace", library: "Sound library", listen: "Listening room", scan: "Scan library", studio: "Studio",
  investigation: "Investigation inbox", duplicates: "Duplicate review", restructure: "Restructure plan",
  archives: "Archive review", "scene-renames": "Scene renames", "deep-identify": "Deep identification",
  "scan-audit": "Scan audit", skipped: "Skipped files", "space-recovery": "Space recovery", "library-health": "Library health", "library-tools": "Library tools", plugins: "Plugin ledger", automation: "Automation", security: "Security",
  environment: "Environment", vendors: "Vendor research", help: "Field guide",
};
// The breadcrumb names the navigation item you are on; Review and System add the page inside them.
const familyNames: Partial<Record<string, string>> = { review: "Review", system: "System" };

interface Props { tab: TabId; scanActive: boolean; version: string; root: string; children: ReactNode }

export function WorkspaceFrame({ tab, scanActive, version, root, children }: Props) {
  const [menu, setMenu] = useState(false);
  const [navMode, setNavModeState] = useState<NavMode>(readNavMode);
  const modeRef = useRef(navMode);
  const lastVisible = useRef<Exclude<NavMode, "hidden">>(readLastVisible());
  const setNavMode = useCallback((mode: NavMode) => {
    if (mode !== "hidden") lastVisible.current = mode;
    modeRef.current = mode;
    storeNavMode(mode);
    setNavModeState(mode);
  }, []);
  // Labels on or off; a hidden navigation comes back as icons-only or full, whichever it was last.
  const toggleLabels = useCallback(() => {
    const mode = modeRef.current;
    setNavMode(mode === "expanded" ? "icons" : mode === "icons" ? "expanded" : lastVisible.current);
  }, [setNavMode]);
  const toggleHidden = useCallback(() => setNavMode(modeRef.current === "hidden" ? lastVisible.current : "hidden"), [setNavMode]);
  const hidden = navMode === "hidden";
  const collapsed = navMode === "icons";
  useEffect(() => {
    // Ctrl+\ (Cmd+\ on a Mac) shows or hides the navigation labels; add Shift to hide the
    // navigation completely. event.code is used because Shift turns "\" into "|".
    const key = (event: KeyboardEvent) => {
      if (event.code !== "Backslash" || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      event.preventDefault();
      if (event.shiftKey) toggleHidden(); else toggleLabels();
    };
    const requested = (event: Event) => {
      const detail = (event as CustomEvent<NavMode | "toggle-hidden">).detail;
      if (detail === "toggle-hidden") toggleHidden();
      else if (detail === "expanded" || detail === "icons" || detail === "hidden") setNavMode(detail);
    };
    window.addEventListener("keydown", key);
    window.addEventListener(NAV_MODE_EVENT, requested);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener(NAV_MODE_EVENT, requested);
    };
  }, [setNavMode, toggleHidden, toggleLabels]);
  const trigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const libraryRoots = useRef<HTMLButtonElement>(null);
  const commandKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const { openAtRoots } = useFileExplorer();
  function closeMenu(destination: "trigger" | "main") {
    setMenu(false);
    requestAnimationFrame(() => {
      const target = destination === "trigger" ? trigger.current : document.getElementById("workspace-content");
      target?.focus();
    });
  }
  useEffect(() => {
    if (!menu) return;
    rail.current?.querySelector<HTMLElement>('a[aria-current="page"]')?.focus();
    const size = window.matchMedia("(min-width: 901px)");
    const resized = () => { if (size.matches) setMenu(false); };
    size.addEventListener("change", resized);
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu("trigger");
      }
    };
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      size.removeEventListener("change", resized);
    };
  }, [menu]);
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [tab]);
  const family = familyNames[primaryNavId(tab)];
  const rootName = root.split(/[/\\]/).filter(Boolean).pop();
  return <div className={"app-shell workspace-shell" + (menu ? " menu-open" : "") + (collapsed ? " rail-collapsed" : "") + (hidden ? " rail-hidden" : "")}>
    <a className="skip-link" href="#workspace-content" inert={menu} onClick={event => {event.preventDefault(); document.getElementById("workspace-content")?.focus();}}>Skip to content</a>
    <aside ref={rail} className="workspace-rail" inert={hidden && !menu} aria-label="Workspace navigation" id="workspace-navigation" onKeyDown={(event) => {
      if (!menu || event.key !== "Tab") return;
      const from = event.shiftKey ? drawerClose.current : libraryRoots.current;
      const to = event.shiftKey ? libraryRoots.current : drawerClose.current;
      if (event.target === from) {
        event.preventDefault();
        to?.focus();
      }
    }}>
      <div className="rail-identity"><img src={import.meta.env.BASE_URL + "logo.png"} alt="" /><h1>Audiotheca</h1>
        {menu && <button ref={drawerClose} type="button" className="mobile-menu" aria-label="Close navigation" onClick={() => closeMenu("trigger")}><WorkspaceIcon name="close" /></button>}
</div>
      <div className="rail-directory"><NavTabs tab={tab} scanActive={scanActive} onNavigate={(event) => {
        if (menu && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) closeMenu("main");
      }} /></div>
      <div className="rail-bottom">
        <button ref={libraryRoots} className="mounted-library" title={root || "Browse configured library roots"} aria-label="Browse library roots" onClick={() => { setMenu(false); openAtRoots(); }}>
          <WorkspaceIcon name="drive" /><span><small>Library root</small><strong>{rootName || "Browse roots"}</strong></span><WorkspaceIcon name="chevron" size={14}/></button>
        <span className="workspace-version">{version}</span>
      </div>
    </aside>
    {!hidden && <button type="button" className="rail-edge-toggle" aria-label={collapsed ? "Show navigation labels" : "Show icons only"}
      aria-expanded={!collapsed} aria-controls="workspace-navigation" title={(collapsed ? "Show labels" : "Icons only") + ` (${commandKey}+\\)`}
      onClick={toggleLabels}><WorkspaceIcon name="chevron" size={14} /></button>}
    {menu && <div aria-hidden="true" className="rail-scrim" onClick={() => closeMenu("trigger")} />}
    <div className="workspace-main-column" inert={menu}>
      <header className="topbar workspace-topbar">
        <button ref={trigger} className="mobile-menu" aria-label={menu ? "Close workspace menu" : "Open workspace menu"} aria-expanded={menu} aria-controls="workspace-navigation" onClick={() => setMenu(value => !value)}><WorkspaceIcon name={menu ? "close" : "route"} /></button>
        <button type="button" className="rail-hide-toggle" aria-label={hidden ? "Show navigation" : "Hide navigation"} aria-expanded={!hidden} aria-controls="workspace-navigation"
          title={(hidden ? "Show navigation" : "Hide navigation for more room") + ` (${commandKey}+Shift+\\)`} onClick={toggleHidden}><WorkspaceIcon name="sidebar" size={17} /></button>
        <span className="workspace-breadcrumb">{family && <><span>{family}</span><WorkspaceIcon name="chevron" size={13}/></>}<strong>{tabDef(tab).label}</strong></span>
        <div className="topbar-tools"><button className="workspace-search" aria-label={`Search ${commandKey}K`} title={`Search commands (${commandKey} K)`} onClick={(event) => window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT, { detail: event.currentTarget }))}><WorkspaceIcon name="search" size={16}/><span>Search commands</span><kbd>{commandKey} K</kbd></button><ThemeSwitcher /><AccountMenu /></div>
      </header>
      {children}
    </div>
  </div>;
}
