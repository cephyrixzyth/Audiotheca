import type { TabId } from "../types";
import { Button } from "../ui";

import { WorkspaceIcon } from "../ui/WorkspaceIcon";

import { msg, t } from "../i18n";
const MESSAGES: Partial<Record<TabId, { title: string; body: string }>> = {
  dashboard: {
    title: msg("No scan reports yet"),
    body: msg("Start a dry-run scan to populate KPIs and review queues."),
  },
  investigation: {
    title: msg("No investigation data"),
    body: msg("Complete a scan to review items the engine could not confidently route."),
  },
  duplicates: {
    title: msg("No duplicate review data"),
    body: msg("Run a scan to load suspected duplicate groups."),
  },
  restructure: {
    title: msg("No restructure plan"),
    body: msg("Run a scan with restructure enabled to preview vendor folder moves."),
  },
  archives: {
    title: msg("No archive peek results"),
    body: msg("Run a scan with archive peek enabled to compare archives and extracted folders."),
  },
  "scene-renames": {
    title: msg("No scene rename plan"),
    body: msg("Run a scan to stage scene-hash folder rename candidates."),
  },
  "deep-identify": {
    title: msg("No deep-identify recoveries"),
    body: msg("Run a scan with the deep identify phase enabled to recover fuzzy vendor matches."),
  },
  "scan-audit": {
    title: msg("No scan audit rows"),
    body: msg("Run a scan to populate per-item audit and correction tools."),
  },
  skipped: {
    title: msg("No skipped-file report"),
    body: msg("Run a scan to list failures, truncations, and rescan targets."),
  },
  "space-recovery": {
    title: msg("No space recovery summary"),
    body: msg("Run a scan to analyze hardlink dedup and bloat recovery options."),
  },
};

interface Props {
  tab: TabId;
  onStartScan?: () => void;
}

export function TabEmptyState({ tab, onStartScan }: Props) {
  const message = MESSAGES[tab] ?? {
    title: msg("No run data"),
    body: msg("Select a run from the toolbar or start a new scan."),
  };

  return (
    <div className="tab-empty-state"><WorkspaceIcon name="scan" size={26} />
      <h3>{t(message.title)}</h3>
      <p className="count-muted">{t(message.body)}</p>
      {onStartScan && (
        <Button variant="primary" onClick={onStartScan}>
          {t("Open Scan tab")}
        </Button>
      )}
    </div>
  );
}
