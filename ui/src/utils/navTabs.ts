import type { TabId } from "../types";
import { msg } from "../i18n";

export interface TabDef {
  id: TabId;
  label: string;
  title: string;
}

export const ALL_TABS: TabDef[] = [
  { id: "dashboard", label: msg("Dashboard"), title: msg("Run KPIs, trends, and quick links to other tabs") },
  { id: "library", label: msg("Library"), title: msg("Find, audition and open sounds from your library") },
  { id: "listen", label: msg("Listen"), title: msg("Play albums, playlists and podcasts, stream to phones and speakers") },
  { id: "studio", label: msg("Studio"), title: msg("Edit clips and mix in a spatial room") },
  { id: "scan", label: msg("Scan"), title: msg("Start scans, configure pipeline phases, and watch live progress") },
  { id: "investigation", label: msg("Investigation"), title: msg("Items the engine could not confidently route — set vendor or bucket") },
  { id: "duplicates", label: msg("Duplicates"), title: msg("Review suspected duplicate products and pick keepers") },
  { id: "restructure", label: msg("Restructure"), title: msg("Planned vendor folder moves — edit destinations before live run") },
  { id: "archives", label: msg("Archives"), title: msg("Archive vs extracted-folder pairs — confirm redundant archives") },
  { id: "scene-renames", label: msg("Scene renames"), title: msg("Approve renaming scene-hash folders to product names") },
  {
    id: "deep-identify",
    label: msg("Deep identify"),
    title: msg("Fuzzy / sibling vendor recoveries from the deep-identify phase"),
  },
  { id: "scan-audit", label: msg("Scan audit"), title: msg("Per-item scan status, ID method, and quick corrections") },
  { id: "skipped", label: msg("Skipped"), title: msg("Failures, loose archives, cache hits, and rescan targets") },
  { id: "space-recovery", label: msg("Space recovery"), title: msg("Clone dedup, bloat detection and the space map") },
  { id: "library-health", label: msg("Library health"), title: msg("Damaged, clipped and fake-lossless files, loudness reports, volume tags and checksum checks") },
  { id: "library-tools", label: msg("Library tools"), title: msg("Album lookup, tempo and key, rename from tags, CUE splitting, UCS editing, sample packs, MIDI and presets, listening and offsite copies") },
  { id: "plugins", label: msg("Plugin ledger"), title: msg("Installed plugins, their installers in the library, and licenses") },
  { id: "automation", label: msg("Automation"), title: msg("Scheduled scans, backups, notifications, import, naming, the wanted list, sample finder and shared catalog") },
  { id: "security", label: msg("Security"), title: msg("Malware heuristics, quarantine, hash lookup") },
  { id: "environment", label: msg("Environment"), title: msg("Toolchain health, repairs, manifest backup") },
  { id: "vendors", label: msg("Vendors"), title: msg("Add vendor keywords, harvest gaps, and export feedback") },
  { id: "help", label: msg("Help"), title: msg("Install, deploy, workflow, and layout guides") },
];

export const REVIEW_TAB_IDS: TabId[] = [
  "investigation",
  "duplicates",
  "restructure",
  "archives",
  "scene-renames",
  "deep-identify",
  "scan-audit",
  "skipped",
];

/** The Library page and the two pages that work on library files sit together under Library. */
export const LIBRARY_TAB_IDS: TabId[] = ["library", "library-health", "library-tools"];

export const SYSTEM_TAB_IDS: TabId[] = ["space-recovery", "plugins", "automation", "security", "environment", "vendors"];

export type PrimaryNavId = "library" | "listen" | "studio" | "dashboard" | "scan" | "review" | "system" | "help";

const TAB_BY_ID = new Map(ALL_TABS.map((t) => [t.id, t]));

export function tabDef(id: TabId): TabDef {
  const def = TAB_BY_ID.get(id);
  if (!def) {
    throw new Error(`Unknown tab id: ${id}`);
  }
  return def;
}

export function primaryNavId(tab: TabId): PrimaryNavId {
  switch (tab) {
    case "library":
    case "library-health":
    case "library-tools":
      return "library";
    case "listen":
    case "studio":
      return tab;
    case "dashboard":
      return "dashboard";
    case "scan":
      return "scan";
    case "help":
      return "help";
    case "investigation":
    case "duplicates":
    case "restructure":
    case "archives":
    case "scene-renames":
    case "deep-identify":
    case "scan-audit":
    case "skipped":
      return "review";
    case "space-recovery":
    case "plugins":
    case "automation":
    case "security":
    case "environment":
    case "vendors":
      return "system";
    default: {
      const _exhaustive: never = tab;
      return _exhaustive;
    }
  }
}

export function asReviewTabId(value: string): TabId | null {
  return REVIEW_TAB_IDS.find((id) => id === value) ?? null;
}

export function asSystemTabId(value: string): TabId | null {
  return SYSTEM_TAB_IDS.find((id) => id === value) ?? null;
}

/** Map a primary chrome click to the route tab, keeping the current sub-tab when already in that group. */
export function tabForPrimaryNav(primary: PrimaryNavId, current: TabId): TabId {
  switch (primary) {
    case "library":
      return LIBRARY_TAB_IDS.includes(current) ? current : "library";
    case "listen":
    case "studio":
    case "dashboard":
    case "scan":
    case "help":
      return primary;
    case "review":
      return REVIEW_TAB_IDS.includes(current) ? current : "investigation";
    case "system":
      return SYSTEM_TAB_IDS.includes(current) ? current : "space-recovery";
    default: {
      const _exhaustive: never = primary;
      return _exhaustive;
    }
  }
}
