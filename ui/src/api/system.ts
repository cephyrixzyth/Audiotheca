import type { ProgressEvent } from "../types";
import { getJson, postJson } from "./http";

export function fetchSystemMetrics(root?: string): Promise<{
  cpu_percent?: number;
  ram_total_gb?: number;
  ram_used_gb?: number;
  ram_used_pct?: number;
  disk_free_gb?: number;
  disk_used_pct?: number;
  disk_free_pct?: number;
  network_latency_ms?: number;
  psutil?: boolean;
}> {
  const qs = root ? `?root=${encodeURIComponent(root)}` : "";
  return getJson(`/system/metrics${qs}`);
}

export function fetchDualSystemMetrics(root?: string): Promise<{
  host?: Record<string, unknown>;
  remote?: Record<string, unknown> | null;
  dual?: boolean;
}> {
  const qs = root ? `?root=${encodeURIComponent(root)}` : "";
  return getJson(`/system/metrics/dual${qs}`);
}

export function fetchRuntimePolicy(): Promise<{ air_gap: boolean; outbound_allowed: boolean; path_mask: boolean }> {
  return getJson("/system/runtime-policy");
}

export function fetchAuditLog(tail = 200): Promise<{ entries: Array<Record<string, unknown>> }> {
  return getJson(`/system/audit-log?tail=${tail}`);
}

export function fetchTransactionLedger(limit = 200): Promise<{ entries: Array<Record<string, unknown>> }> {
  return getJson(`/system/transaction-ledger?limit=${limit}`);
}

export interface RollbackResult {
  batch_id: string;
  dry_run: boolean;
  rolled_back: number;
  failed: number;
  results: Array<{ entry_id: string; src: string; dst: string; ok: boolean; error?: string }>;
}

export function rollbackBatch(batch: string, entries?: string[]): Promise<RollbackResult> {
  return postJson("/transactions/rollback", {
    batch_id: batch,
    dry_run: entries === undefined,
    confirm_live: entries !== undefined,
    entry_ids: entries,
  });
}

export function fetchSystemProcesses(): Promise<Record<string, unknown>> {
  return getJson("/system/processes");
}

export function hardResetSystem(body: {
  kill_orphan_engines?: boolean;
  kill_api_ports?: boolean;
  keep_current_api?: boolean;
  clear_lock?: boolean;
  clear_artifacts?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/system/hard-reset", body);
}

export function fetchSessionLogs(): Promise<
  { id: string; kind: string; size_bytes: number; modified_at?: number }[]
> {
  return getJson("/system/session-logs");
}

export function fetchSessionLog(
  logId: string,
  tail = 2000,
): Promise<{
  id: string;
  kind: string;
  lines: string[];
  events: ProgressEvent[];
  truncated?: boolean;
  total_lines?: number;
}> {
  return getJson(`/system/session-logs/${encodeURIComponent(logId)}?tail=${tail}`);
}
