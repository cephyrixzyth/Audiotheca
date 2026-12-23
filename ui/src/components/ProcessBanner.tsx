import { useEffect, useState } from "react";
import { fetchJobEvents, fetchJobProgress, fetchNetSafe } from "../api/client";
import { isActiveJob } from "../hooks/jobsStore";
import { useActiveJob } from "../hooks/useJobs";
import { usePolling } from "../hooks/usePolling";
import type { ProgressEvent } from "../types";
import { formatPhaseLabel, isProgressStalled, latestProgressTimestamp } from "../utils/scanDisplay";
import { Badge } from "../ui";
import { PhaseProgressBar, latestPhaseProgress, phasesFromEvents } from "./PhaseProgressBar";

export function ProcessBanner() {
  const job = useActiveJob();
  const jobId = job?.job_id ?? null;
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [stalled, setStalled] = useState(false);
  const [netPaused, setNetPaused] = useState(false);

  usePolling(() => {
    void fetchNetSafe()
      .then((s) => setNetPaused(Boolean(s.paused)))
      .catch(() => undefined);
  }, 8000);

  useEffect(() => {
    setEvents([]);
    setStalled(false);
  }, [jobId]);

  usePolling((isCurrent) => {
    if (!jobId) return;
    void fetchJobEvents(jobId)
      .then((res) => { if (isCurrent()) setEvents(res.events); })
      .catch(() => undefined);
    void fetchJobProgress(jobId)
      .then((res) => { if (isCurrent()) setStalled(Boolean(res.stalled)); })
      .catch(() => undefined);
  }, jobId ? 4000 : null, [jobId]);

  if (!job) return null;

  const phaseState = phasesFromEvents(events);
  const progress = latestPhaseProgress(events);
  const dry = job.dry_run ? "dry-run" : "LIVE";
  const lastTs = latestProgressTimestamp(events);
  const showStalled = stalled || isProgressStalled(lastTs);

  return (
    <div className="process-banner" role="status">
      <div className="process-banner-text">
        <strong>Scan {dry}</strong>
        <span className="count-muted">
          {job.current_phase ? ` · ${formatPhaseLabel(job.current_phase)}` : ""} · job {job.job_id}
        </span>
        {progress?.detail && (
          <span className="count-muted process-banner-step"> · {progress.detail}</span>
        )}
        {showStalled && (
          <Badge tone="review" className="process-banner-stalled" title="No progress events for 10+ minutes">
            Stalled?
          </Badge>
        )}
        {netPaused && (
          <Badge tone="accent" className="process-banner-stalled" title="NET-SAFE: scan paused — NAS unreachable">
            NET-SAFE pause
          </Badge>
        )}
      </div>
      <PhaseProgressBar
        activePhase={phaseState.active}
        completedPhases={phaseState.completed}
        isActive={isActiveJob(job)}
        progress={progress}
        events={events}
      />
    </div>
  );
}
