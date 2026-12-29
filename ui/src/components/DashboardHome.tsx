import { useMemo, useState } from "react";
import { fetchHarvestCandidates } from "../api/client";
import { useActiveJob } from "../hooks/useJobs";
import { usePolling } from "../hooks/usePolling";
import { useLibraryRoot } from "../hooks/useLibraryRoot";
import type { RunListItem, TabId } from "../types";
import { Badge, Button } from "../ui";
import { ReorderableSections } from "./ReorderableSections";
import { EnvironmentSummaryWidget } from "./EnvironmentPanel";
import { TelemetryDualPanel } from "./TelemetryDualPanel";
import { TabEmptyState } from "./TabEmptyState";

import { t } from "../i18n";
interface Props {
  runs: RunListItem[];
  onNavigate?: (tab: TabId) => void;
}

export function DashboardHome({ runs, onNavigate }: Props) {
  const libraryRoot = useLibraryRoot();
  const activeJob = useActiveJob();
  const [harvestPending, setHarvestPending] = useState(0);

  usePolling(() => {
    void fetchHarvestCandidates(false)
      .then((r) => setHarvestPending(r.total_pending))
      .catch(() => undefined);
  }, 12_000, [libraryRoot]);

  const sections = useMemo(
    () => [
      {
        id: "quick-views",
        title: "Quick start",
        subtitle: "Jump into the next action",
        span: 2 as const,
        content: (
          <div className="quick-links">
            <button type="button" className="quick-link" onClick={() => onNavigate?.("scan")}>
              {t("Start scan")}{" "}<span aria-hidden>→</span>
            </button>
            <button type="button" className="quick-link" onClick={() => onNavigate?.("environment")}>
              {t("Environment")}{" "}<span aria-hidden>→</span>
            </button>
            <button type="button" className="quick-link" onClick={() => onNavigate?.("security")}>
              {t("Security")}{" "}<span aria-hidden>→</span>
            </button>
            <button type="button" className="quick-link" onClick={() => onNavigate?.("vendors")}>
              {t("Vendors")}{harvestPending > 0 ? " " + t("({count} pending)", { count: harvestPending }) : ""} <span aria-hidden>→</span>
            </button>
            <button type="button" className="quick-link" onClick={() => onNavigate?.("help")}>
              {t("Help")}{" "}<span aria-hidden>→</span>
            </button>
          </div>
        ),
      },
      {
        id: "environment-home",
        title: "Environment",
        subtitle: "Toolchain health",
        content: <EnvironmentSummaryWidget onNavigate={() => onNavigate?.("environment")} />,
      },
      {
        id: "telemetry-home",
        title: "Host and storage",
        subtitle: "CPU, memory and library disk latency",
        span: 2 as const,
        content: <TelemetryDualPanel />,
      },
      {
        id: "active-job",
        title: "Active scan job",
        subtitle: "Live engine status",
        hidden: !activeJob,
        content: activeJob ? (
          <div className="job-card">
            <div className="job-row">
              <span className="count-muted">{t("Job")}</span>
              <code>{activeJob.job_id}</code>
            </div>
            <div className="job-row">
              <span className="count-muted">{t("Status")}</span>
              <Badge tone={activeJob.status === "running" ? "ready" : "review"}>
                {activeJob.status}
              </Badge>
            </div>
            <Button variant="primary" onClick={() => onNavigate?.("scan")}>
              {t("Open scan controls")}
            </Button>
          </div>
        ) : (
          <p className="count-muted">{t("No active scan")}</p>
        ),
      },
      {
        id: "run-history-home",
        title: "Recent runs",
        subtitle: runs.length ? `${runs.length} reports on disk` : "No reports yet",
        hidden: runs.length === 0,
        content: (
          <ul className="run-list-compact">
            {runs.slice(0, 6).map((run) => (
              <li key={run.stamp}>
                <code>{run.stamp}</code>
                <span className="count-muted">{run.scanned?.toLocaleString() ?? "—"} scanned</span>
              </li>
            ))}
          </ul>
        ),
      },
    ],
    [activeJob, harvestPending, onNavigate, runs],
  );

  return (
    <div className="dash dash-home">
      <TabEmptyState tab="dashboard" onStartScan={() => onNavigate?.("scan")} />
      <ReorderableSections layoutId="dashboard-home" layout="grid" sections={sections} />
    </div>
  );
}
