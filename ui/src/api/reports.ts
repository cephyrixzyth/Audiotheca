import type { JobSnapshot, ScanAuditItem } from "../types";
import { downloadAuthenticated, getJson, postJson } from "./http";

export function fetchScanAudit(
  stamp: string,
  params: { status?: string; flags?: string; q?: string; limit?: number },
): Promise<{ items: ScanAuditItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.flags) qs.set("flags", params.flags);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/audit?${qs}`);
}

export function fetchSkippedItems(
  stamp: string,
  params: { reason?: string; q?: string; limit?: number; offset?: number },
): Promise<{ items: import("../types").SkippedItem[]; total: number; counts: Record<string, number> }> {
  const qs = new URLSearchParams();
  if (params.reason) qs.set("reason", params.reason);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.offset) qs.set("offset", String(params.offset));
  return getJson(`/runs/${stamp}/skipped?${qs}`);
}

export function fetchScanFailures(
  stamp: string,
  params: { q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").ScanFailureItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/scan-failures?${qs}`);
}

export function fetchNestedIssues(
  stamp: string,
  params: { issue_type?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").NestedIssueItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.issue_type) qs.set("issue_type", params.issue_type);
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/nested-issues?${qs}`);
}

export function fetchCoexistence(
  stamp: string,
  params: { issue_type?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").CoexistenceItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.issue_type) qs.set("issue_type", params.issue_type);
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/coexistence?${qs}`);
}

export function fetchInventory(
  stamp: string,
  params: { vendor?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").InventoryItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.vendor) qs.set("vendor", params.vendor);
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/inventory?${qs}`);
}

export function fetchCacheHits(
  stamp: string,
  params: { q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").CacheHitItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/cache-hits?${qs}`);
}

export function fetchCoverageGaps(
  stamp: string,
  params: { reason?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").CoverageGapItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.reason) qs.set("reason", params.reason);
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/coverage-gaps?${qs}`);
}

export function fetchProbeTruncations(
  stamp: string,
  params: { kind?: string; q?: string; limit?: number; offset?: number } = {},
): Promise<{ items: import("../types").ProbeTruncationItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.kind) qs.set("kind", params.kind);
  if (params.q) qs.set("q", params.q);
  if (params.offset) qs.set("offset", String(params.offset));
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/probe-truncations?${qs}`);
}

export function fetchSkipImpact(
  stamp: string,
): Promise<{ phases: import("../types").SkipPhaseImpact[]; feedback_skipped: unknown[] }> {
  return getJson(`/runs/${stamp}/skip-impact`);
}

export function fetchDeepIdentify(
  stamp: string,
  params: { method?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").DeepIdentifyItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.method) qs.set("method", params.method);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/deep-identify?${qs}`);
}

export function fetchVerification(
  stamp: string,
  params: { check?: string; severity?: string; q?: string; limit?: number } = {},
): Promise<{
  items: import("../types").VerificationFinding[];
  total: number;
  scorecard: import("../types").QualityScorecard;
}> {
  const qs = new URLSearchParams();
  if (params.check) qs.set("check", params.check);
  if (params.severity) qs.set("severity", params.severity);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/verification?${qs}`);
}

export function compareRuns(
  stampA: string,
  stampB: string,
  limit = 50,
  offset = 0,
): Promise<import("../types").RunComparison> {
  return getJson(`/runs/compare?stamp_a=${encodeURIComponent(stampA)}&stamp_b=${encodeURIComponent(stampB)}&limit=${limit}&offset=${offset}`);
}

export function invalidateCache(paths: string[]): Promise<{ ok: boolean; removed: string[] }> {
  return postJson("/cache/invalidate", { paths });
}

export function rescanPaths(
  stamp: string,
  payload: { paths: string[]; invalidate_cache?: boolean; dry_run?: boolean },
): Promise<{ ok: boolean; job: JobSnapshot }> {
  return postJson(`/runs/${stamp}/skipped/rescan`, payload);
}

export function queueSkippedInvestigation(
  stamp: string,
  payload: { paths: string[]; bucket?: string },
): Promise<{ ok: boolean; applied: number }> {
  return postJson(`/runs/${stamp}/skipped/queue-investigation`, payload);
}

export interface UnderscoreVendorRow {
  name: string;
  path: string;
  section: string;
  source: string;
  whitelisted: boolean;
}

export function fetchUnderscoreVendors(
  stamp?: string,
): Promise<{ items: UnderscoreVendorRow[]; total: number; whitelisted_count: number }> {
  const qs = stamp ? `?stamp=${encodeURIComponent(stamp)}` : "";
  return getJson(`/underscore-vendors${qs}`);
}

export function addUnderscoreVendors(payload: {
  folders?: string[];
  paths?: string[];
}): Promise<{ ok: boolean; added_folders: string[]; added_paths: string[] }> {
  return postJson("/underscore-vendors", payload);
}

export function removeUnderscoreVendors(payload: {
  folders?: string[];
  paths?: string[];
}): Promise<{ ok: boolean; removed_folders: string[]; removed_paths: string[] }> {
  return postJson("/underscore-vendors/remove", payload);
}

export function rescanUnderscorePaths(
  stamp: string,
  payload: { paths: string[]; invalidate_cache?: boolean; dry_run?: boolean; full_library?: boolean },
): Promise<{ ok: boolean; job: JobSnapshot }> {
  return postJson(`/runs/${stamp}/underscore/rescan`, payload);
}

export function seedKnownUnderscoreVendors(
  folders?: string[],
): Promise<{ ok: boolean; added_folders: string[]; total_folders?: number }> {
  return postJson("/underscore-vendors/seed-known", { folders: folders || [] });
}

export function bulkWhitelistAllUnderscore(
  stamp: string,
  payload?: { dry_run?: boolean; invalidate_cache?: boolean },
): Promise<{ ok: boolean; job: JobSnapshot; count: number; paths: string[] }> {
  return postJson(`/runs/${stamp}/underscore/bulk-whitelist-all`, payload || {});
}

export function fetchSpaceRecoverySummary(stamp: string): Promise<Record<string, unknown>> {
  return getJson(`/runs/${stamp}/space-recovery/summary`);
}

export async function spaceRecoveryReportDownload(filename: string): Promise<void> {
  // Pass the raw filename so ticket scope matches the decoded URL path.
  await downloadAuthenticated(`/space-recovery/reports/${filename}`, filename);
}
