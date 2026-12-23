import { getWsBase } from "../platform";
import type { FeedbackApplyEstimate, JobHistoryEntry, JobProgress, JobSnapshot, ProgressEvent, ReferenceExtrasSummary } from "../types";
import { getJson, issueAccessTicket, postJson } from "./http";

export function fetchJobs(): Promise<JobSnapshot[]> {
  return getJson("/jobs");
}

export function fetchJob(jobId: string): Promise<JobSnapshot> {
  return getJson(`/jobs/${jobId}`);
}

export function fetchJobEvents(
  jobId: string,
  after = 0,
): Promise<{ events: ProgressEvent[]; total: number; after: number; oldest?: number; missed?: boolean; next_cursor?: number }> {
  return getJson(`/jobs/${jobId}/events?after=${after}`);
}

export function fetchJobProgress(jobId: string): Promise<JobProgress> {
  return getJson(`/jobs/${jobId}/progress`);
}

export function fetchJobHistory(limit = 50): Promise<{ jobs: JobHistoryEntry[] }> {
  return getJson(`/jobs/history?limit=${limit}`);
}

export function fetchFeedbackEstimate(stamp?: string): Promise<FeedbackApplyEstimate> {
  const q = stamp ? `?stamp=${encodeURIComponent(stamp)}` : "";
  return getJson(`/feedback/estimate${q}`);
}

export function fetchReferenceExtras(
  stamp: string,
  roots?: string[],
): Promise<ReferenceExtrasSummary> {
  const rootsParam = roots?.length ? roots.map(encodeURIComponent).join(",") : "";
  const q = rootsParam ? `?roots=${rootsParam}` : "";
  return getJson(`/runs/${stamp}/duplicates/reference-extras${q}`);
}

export function fetchReferenceConfig(
  stamp: string,
): Promise<{
  stamp: string;
  configured: boolean;
  reference_roots: string[];
  reference_mode: string;
}> {
  return getJson(`/runs/${stamp}/duplicates/reference-config`);
}

export function saveReferenceConfig(
  stamp: string,
  body: { reference_roots: string[]; reference_mode?: string },
): Promise<{
  stamp: string;
  reference_roots: string[];
  reference_mode: string;
  updated: string;
}> {
  return postJson(`/runs/${stamp}/duplicates/reference-config`, body);
}

export function startScan(params: {
  dry_run?: boolean;
  /** Required by the API for a live scan. */
  confirm_live?: boolean;
  root?: string;
  scan_options?: {
    pause_between_phases?: boolean;
    approve_live_actions?: boolean;
    skip_phases?: string[];
    staging_root?: string;
    extra_scan_roots?: string[];
    target_paths?: string[];
    invalidate_cache_paths?: string[];
    reference_roots?: string[];
    reference_mode?: "keep_reference";
    verbose_log?: boolean;
  };
}): Promise<JobSnapshot> {
  return postJson("/jobs", params);
}

export function controlScanJob(
  jobId: string,
  action: "pause" | "stop" | "continue",
): Promise<JobSnapshot> {
  return postJson(`/jobs/${jobId}/control`, { action });
}

export async function jobEventsUrl(jobId: string): Promise<string> {
  const scope = `/api/jobs/${jobId}/events`;
  const ticket = await issueAccessTicket({ scope, singleUse: false });
  return `${await getWsBase()}/api/jobs/${jobId}/events?ticket=${encodeURIComponent(ticket)}`;
}
