import { Link, useLocation } from "react-router-dom";
import { Badge, VirtualTable } from "../ui";
import { PathLink } from "./PathLink";
import { projectUsageLabel } from "../utils/projectUsage";

import { t } from "../i18n";
export type ExecuteResultRow = {
  path: string;
  action: string;
  ok: boolean;
  detail?: string;
  error?: string;
  /** Shown as a caution beside the detail, e.g. projects that still use the file. */
  warning?: string;
};

interface Props {
  title: string;
  dryRun?: boolean;
  results: ExecuteResultRow[];
  staged?: number;
  failed?: number;
  okDryRunLabel?: string;
  okLiveLabel?: string;
}

function statusLabel(
  ok: boolean,
  dryRun?: boolean,
  okDryRunLabel = "Would move",
  okLiveLabel = "Moved",
): string {
  if (!ok) return "Failed";
  return dryRun ? okDryRunLabel : okLiveLabel;
}

export function ExecuteResultsPanel({
  title,
  dryRun = false,
  results,
  staged,
  failed,
  okDryRunLabel,
  okLiveLabel,
}: Props) {
  const location = useLocation();
  const recoveryParams = new URLSearchParams(location.search); recoveryParams.set("workspace", "recovery");
  if (!results.length) return null;

  const okCount = staged ?? results.filter((row) => row.ok).length;
  const failCount = failed ?? results.filter((row) => !row.ok).length;

  return (
    <section className="execute-results-panel panel-inset" aria-label={title}>
      <header className="execute-results-header">
        <h3>{title}</h3>
        <span className="count-muted" role="status">
          {dryRun ? t("Preview") : t("Completed")} · {okCount} {dryRun ? "planned" : "applied"}
          {failCount ? ` · ${failCount} failed` : ""}
        </span>
      </header>
      {!dryRun && okCount > 0 && <Link to={{pathname: "/system/environment", search: recoveryParams.toString()}}>{t("View history and restore options")}</Link>}
      <VirtualTable
        items={results}
        colCount={4}
        estimateSize={40}
        tableClassName="data-table compact execute-results-table"
        header={
          <tr>
            <th>{t("Source")}</th>
            <th>{t("Action")}</th>
            <th>{t("Status")}</th>
            <th>{t("Destination or reason")}</th>
          </tr>
        }
        renderRow={(row, _index, rowAttrs) => (
          <tr key={`${row.path}:${row.action}`} className={row.ok ? "" : "row-failed"} {...rowAttrs}>
            <td>
              <PathLink path={row.path} />
            </td>
            <td>{row.action}</td>
            <td>
              <Badge tone={row.ok ? "ready" : "review"}>
                {statusLabel(row.ok, dryRun, okDryRunLabel, okLiveLabel)}
              </Badge>
            </td>
            <td className="execute-results-detail">
              {row.error ? (
                <span className="error-text">{row.error}</span>
              ) : (
                row.detail ?? (row.warning ? "" : "—")
              )}
              {row.warning && (
                <>
                  {row.detail || row.error ? " " : null}
                  <Badge tone="review" title={row.warning}>
                    {row.warning}
                  </Badge>
                </>
              )}
            </td>
          </tr>
        )}
      />
    </section>
  );
}

export function duplicateExecuteRows(
  results: Array<{
    path: string;
    ok: boolean;
    dry_run?: boolean;
    staged_to?: string;
    error?: string;
    used_by_projects?: number;
    projects?: string[];
  }>,
  dryRun: boolean,
): ExecuteResultRow[] {
  return results.map((row) => ({
    path: row.path,
    action: dryRun || row.dry_run ? "Preview stage" : "Stage discard",
    ok: row.ok,
    detail: row.ok && row.staged_to ? `→ ${row.staged_to}` : undefined,
    error: row.error,
    warning: projectUsageLabel(row.used_by_projects, row.projects),
  }));
}

export function restructureExecuteRows(
  results: Array<{
    path: string;
    ok: boolean;
    dry_run?: boolean;
    destination?: string;
    relative_dest?: string;
    error?: string;
  }>,
  dryRun: boolean,
): ExecuteResultRow[] {
  return results.map((row) => ({
    path: row.path,
    action: dryRun || row.dry_run ? "Preview move" : "Move",
    ok: row.ok,
    detail:
      row.ok && row.destination
        ? `→ ${row.relative_dest ?? row.destination}`
        : undefined,
    error: row.error,
  }));
}

export function sceneExecuteRows(
  results: Array<{
    path: string;
    ok: boolean;
    dry_run?: boolean;
    proposed_name?: string;
    destination?: string;
    error?: string;
  }>,
  dryRun: boolean,
): ExecuteResultRow[] {
  return results.map((row) => ({
    path: row.path,
    action: dryRun || row.dry_run ? "Preview rename" : "Rename",
    ok: row.ok,
    detail:
      row.ok && (row.proposed_name || row.destination)
        ? `→ ${row.proposed_name ?? row.destination}`
        : undefined,
    error: row.error,
  }));
}

export function archiveExecuteRows(
  results: Array<{
    path: string;
    ok: boolean;
    dry_run?: boolean;
    staged_to?: string;
    multipart?: boolean;
    error?: string;
  }>,
  dryRun: boolean,
): ExecuteResultRow[] {
  return results.map((row) => ({
    path: row.path,
    action: dryRun || row.dry_run ? "Preview stage" : "Stage archive",
    ok: row.ok,
    detail:
      row.ok && row.staged_to
        ? `→ ${row.staged_to}${row.multipart ? " (multipart)" : ""}`
        : undefined,
    error: row.error,
  }));
}
