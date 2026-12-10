import { useEffect, useState } from "react";
import { fetchJobHistory } from "../api/client";
import type { JobHistoryEntry } from "../types";
import { Badge, Button } from "../ui";
import type { BadgeTone } from "../ui";
import { formatDuration } from "../utils/scanDisplay";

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
export function ScanHistory({ refreshKey }: { refreshKey?: unknown }) {
  const [jobs, setJobs] = useState<JobHistoryEntry[] | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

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
        <span className="count-muted">{jobs ? `${jobs.length} recorded job(s), newest first` : error ? "" : "Loading…"}</span>
        <Button variant="ghost" size="sm" onClick={() => setRevision((value) => value + 1)}>Refresh</Button>
      </div>
      {error && <div className="banner review" role="alert">{error}</div>}
      {jobs && jobs.length === 0 && <p className="count-muted">No scans have been recorded yet.</p>}
      {jobs && jobs.length > 0 && (
        <table className="scan-history-table">
          <thead>
            <tr>
              <th scope="col">Started</th>
              <th scope="col">Status</th>
              <th scope="col">Mode</th>
              <th scope="col">Duration</th>
              <th scope="col">Run</th>
              <th scope="col">Library</th>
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
                </td>
                <td>{job.dry_run ? "Dry run" : "Live"}</td>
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
