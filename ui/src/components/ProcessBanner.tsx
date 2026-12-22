import { useEffect, useState } from "react";
import { fetchJobEvents, fetchJobProgress, fetchJobs, fetchNetSafe } from "../api/client";
import type { JobSnapshot, ProgressEvent } from "../types";
import { formatPhaseLabel, isProgressStalled, latestProgressTimestamp } from "../utils/scanDisplay";
import { Badge } from "../ui";
import { PhaseProgressBar, latestPhaseProgress, phasesFromEvents } from "./PhaseProgressBar";

const ACTIVE = new Set(["running", "paused", "pause_pending", "stop_pending"]);

export function ProcessBanner() {
  const [job, setJob] = useState<JobSnapshot | null>(null);
  const [events, setEvents] = useState<ProgressEvent[]>([]);
  const [stalled, setStalled] = useState(false);
  const [netPaused, setNetPaused] = useState(false);

  useEffect(() => {
    const pollNet = () => {
      void fetchNetSafe()
        .then((s) => setNetPaused(Boolean(s.paused)))
        .catch(() => undefined);
    };
    pollNet();
    const timer = window.setInterval(pollNet, 8000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const poll = () => {
      fetchJobs()
        .then((jobs) => setJob(jobs.find((j) => ACTIVE.has(j.status)) ?? null))
        .catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 2500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!job?.job_id) {
      setEvents([]);
      return;
    }
    let current = true;
    const load = () => {
      fetchJobEvents(job.job_id)
        .then((res) => { if (current) setEvents(res.events); })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 3000);
    return () => { current = false; window.clearInterval(timer); };
  }, [job?.job_id]);

  useEffect(() => {
    if (!job?.job_id) {
      setStalled(false);
      return;
    }
    let current = true;
    const load = () => {
      fetchJobProgress(job.job_id)
        .then((res) => { if (current) setStalled(Boolean(res.stalled)); })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => { current = false; window.clearInterval(timer); };
  }, [job?.job_id]);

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
        isActive={ACTIVE.has(job.status)}
        progress={progress}
        events={events}
      />
    </div>
  );
}
