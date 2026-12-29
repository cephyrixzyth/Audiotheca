import { useEffect, useState } from "react";
import { fetchJobHistory, fetchSessionLog } from "../api/client";
import type { JobHistoryEntry } from "../types";
import { Badge, Button } from "../ui";
import type { BadgeTone } from "../ui";
import { formatDuration } from "../utils/scanDisplay";
import { count } from "../utils/format";
import { LoadingStatus } from "../ui/LoadingStatus";

import { t } from "../i18n";
const STATUS_TONE: Record<string, BadgeTone> = {
  done: "success",
  failed: "high",
  stopped: "review",
  stop_pending: "review",
  running: "accent",
  paused: "medium",
  pause_pending: "medium",
};
const STATUS_LABEL: Record<string, string> = {
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  stop_pending: "Stopping",
  running: "Running",
  paused: "Paused",
  pause_pending: "Pausing",
};

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString();

/** Every scan job the API has recorded, including runs from before the last restart. */
export function ScanHistory({ refreshKey, onRetry }: { refreshKey?: unknown; onRetry?: (job: JobHistoryEntry) => void }) {
  const [jobs, setJobs] = useState<JobHistoryEntry[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  async function downloadDiagnostics(job: JobHistoryEntry) {
    const session = await fetchSessionLog(`${job.job_id}.jsonl`, 10000).catch(() => null);
    const text = JSON.stringify({
      job,
      session: session ?? "No retained session log was available.",
    }, null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `audiotheca-scan-${job.job_id}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  useEffect(() => {
    let current = true;
    setError("");
    fetchJobHistory(50)
      .then((res) => { if (current) setJobs(res.jobs); })
      .catch((err) => { if (current) setError(err instanceof Error ? err.message : String(err)); });
    return () => { current = false; };
  }, [revision, refreshKey]);

  return (
    <div className="scan-history">
      <div className="toolbar">
        {jobs ? <span className="count-muted">{`${count(jobs.length, "recorded job")}, newest first`}</span> : error ? null : <LoadingStatus>{t("Loading scan history…")}</LoadingStatus>}
        <Button variant="ghost" size="sm" onClick={() => setRevision((value) => value + 1)}>{t("Refresh")}</Button>
      </div>
      {error && <div className="banner review" role="alert">{error}</div>}
      {jobs && jobs.length === 0 && <p className="count-muted">{t("No scans have been recorded yet.")}</p>}
      {jobs && jobs.length > 0 && (
        <table className="scan-history-table">
          <thead>
            <tr>
              <th scope="col">{t("Started")}</th>
              <th scope="col">{t("Status")}</th>
              <th scope="col">{t("Mode")}</th>
              <th scope="col">{t("Duration")}</th>
              <th scope="col">{t("Run")}</th>
              <th scope="col">{t("Library")}</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.job_id}>
                <td>{when(job.started_at)}</td>
                <td>
                  <Badge tone={STATUS_TONE[job.status] ?? "neutral"}
                    title={job.error ?? (job.current_phase ? `Last phase: ${job.current_phase}` : undefined)}>
                    {STATUS_LABEL[job.status] ?? job.status}
                  </Badge>
                  {job.exit_code != null && job.exit_code !== 0 && <span className="count-muted"> exit {job.exit_code}</span>}
                  <details>
                    <summary>{t("Run details")}</summary>
                    {job.current_phase && <p>{t("Last phase ·")}{" "}{job.current_phase}</p>}
                    {job.last_completed_phase && <p>{t("Last completed ·")}{" "}{job.last_completed_phase}</p>}
                    {job.error && <p>{job.error}</p>}
                    {job.active_seconds != null && <p>{t("Active")}{" "}{formatDuration(job.active_seconds)}{" "}{t("· Paused")}{" "}{formatDuration(job.paused_seconds ?? 0)}</p>}
                    {job.live_actions === "awaiting_approval" && <p>{t("File actions were awaiting approval.")}</p>}
                    {(job.live_actions === "applying" || job.live_actions === "finished") && (
                      <a href="#/system/environment?workspace=recovery">{t("Check file actions in transaction history")}</a>
                    )}
                    {job.stamp && <a href={`#/review/restructure?run=${encodeURIComponent(job.stamp)}`}>{t("Open review")}</a>}
                    {job.status === "failed" && (
                      <Button variant="ghost" size="sm" onClick={() => void downloadDiagnostics(job)}>{t("Download diagnostics")}</Button>
                    )}
                    {job.status === "failed" && job.scan_options_json && job.root && onRetry && (
                      <Button variant="secondary" size="sm" onClick={() => onRetry(job)}>{t("Review retry settings")}</Button>
                    )}
                  </details>
                </td>
                <td>{job.dry_run ? t("Dry run") : t("Live")}</td>
                <td>{job.finished_at ? formatDuration(job.finished_at - job.started_at) : "—"}</td>
                <td>{job.stamp ? <code>{job.stamp}</code> : "—"}</td>
                <td className="scan-history-root" title={job.root ?? undefined}>{job.root ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
