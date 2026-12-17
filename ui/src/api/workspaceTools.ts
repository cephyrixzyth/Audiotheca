import { apiUrl, fetchWithAuth, getJson, issueAccessTicket, postJson, responseError } from "./http";

export function fetchScanInsights(stamp: string): Promise<Record<string, unknown>> {
  return getJson(`/runs/${stamp}/scan-insights`);
}

export function fetchSpecCatalog(section?: string): Promise<{
  summary: Record<string, unknown>;
  entries: Array<Record<string, unknown>>;
}> {
  const query = section ? `?section=${encodeURIComponent(section)}` : "";
  return getJson(`/spec/catalog${query}`);
}

export function fetchMountEvents(limit = 100): Promise<{
  enabled: boolean;
  active?: boolean;
  watchdog_available: boolean;
  roots?: string[];
  events: Array<Record<string, unknown>>;
}> {
  return getJson(`/system/mount-events?limit=${limit}`);
}

export function fetchNetSafe(root?: string): Promise<Record<string, unknown>> {
  const query = root ? `?root=${encodeURIComponent(root)}` : "";
  return getJson(`/system/net-safe${query}`);
}

export function setNetSafePaused(paused: boolean): Promise<{ paused: boolean }> {
  return postJson("/system/net-safe", { paused });
}

export function exportWorkspaceBundle(body: {
  output?: string;
  include_ledger?: boolean;
  include_audit?: boolean;
}): Promise<{ output: string; entries: number; included: string[]; ok: boolean }> {
  return postJson("/tools/bundle/export", body);
}

export async function mediaStreamUrl(path: string): Promise<string> {
  const scope = "/api/media/stream";
  const ticket = await issueAccessTicket({ scope, singleUse: false, resource: path });
  return apiUrl(`/media/stream?path=${encodeURIComponent(path)}&ticket=${encodeURIComponent(ticket)}`);
}

export function fetchAudioWaveform(
  path: string,
  bins = 64,
): Promise<{ peaks: number[]; duration_s?: number; cached?: boolean }> {
  return getJson(`/audio/waveform?path=${encodeURIComponent(path)}&bins=${bins}`);
}

export function fetchAudioAnalyze(path: string): Promise<Record<string, unknown>> {
  return getJson(`/audio/analyze?path=${encodeURIComponent(path)}`);
}

export function fetchAnonymizeStatus(item: Record<string, unknown>): Promise<Record<string, unknown>> {
  return postJson("/ai/anonymize-status", { item });
}

export function scanProcessMemory(pid: number): Promise<Record<string, unknown>> {
  return postJson("/security/memory-scan", { pid });
}

export function exportCueLog(body: {
  markers: Array<Record<string, unknown>>;
  format?: string;
  fps?: number;
  title?: string;
}): Promise<Record<string, unknown>> {
  return postJson("/tools/cue/export", body);
}

export function relocatePaths(body: {
  path?: string;
  paths?: string[];
  target_os?: string;
}): Promise<Record<string, unknown>> {
  return postJson("/tools/path-relocate", body);
}

export function propagateTags(body: {
  paths: string[];
  tags: Record<string, string>;
  remove?: string[];
  dry_run?: boolean;
  confirm_live?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/tools/tag-propagate", body);
}

export interface TagChange {
  key: string;
  old: string | null;
  new: string | null;
  change: "added" | "changed" | "removed";
}

export interface FileTagResult {
  path: string;
  applied: boolean;
  error?: string;
  before?: Record<string, string>;
  after?: Record<string, string>;
  changes?: TagChange[];
}

export interface FileTagsResponse {
  total: number;
  changed: number;
  applied: number;
  dry_run: boolean;
  truncated?: boolean;
  results: FileTagResult[];
}

/** Preview (default) or write sidecar tags on many files, with a per-field diff for each. */
export function writeFileTags(
  paths: string[],
  tags: Record<string, string>,
  remove: string[],
  live = false,
  perFile: Record<string, Record<string, string>> = {},
): Promise<FileTagsResponse> {
  return postJson("/tools/tag-propagate", {
    paths,
    tags,
    remove,
    ...(Object.keys(perFile).length ? { per_file: perFile } : {}),
    dry_run: !live,
    ...(live ? { confirm_live: true } : {}),
  });
}

/** Put back the exact sidecar tags each file had before a write. */
export function restoreFileTags(
  items: { path: string; tags: Record<string, string> }[],
): Promise<{ total: number; restored: number }> {
  return postJson("/tools/tag-restore", { items, confirm_live: true });
}

export function runDistScan(body: {
  workers?: string[];
  root?: string;
  paths?: string[];
  shard?: number;
  limit?: number;
}): Promise<Record<string, unknown>> {
  return postJson("/orchestration/dist-scan", body);
}

export function runCleanSweep(body: {
  root: string;
  patterns?: string[];
  limit?: number;
}): Promise<{ orphans: Array<Record<string, unknown>>; count: number }> {
  return postJson("/tools/clean-sweep", body);
}

export function recommendStorageTier(body: {
  path?: string;
  age_days?: number;
  access_count?: number;
  size_gb?: number;
}): Promise<Record<string, unknown>> {
  return postJson("/storage/tier", body);
}

export function fetchVirtualPaths(): Promise<{ entries: Array<Record<string, unknown>>; count: number }> {
  return getJson("/system/virtual-paths");
}

export function saveVirtualPaths(mappings: Record<string, string>): Promise<Record<string, unknown>> {
  return postJson("/system/virtual-paths", { mappings, persist: true });
}

export function fetchCtxProfile(action = "scan"): Promise<Record<string, unknown>> {
  return getJson(`/system/ctx-profile?action=${encodeURIComponent(action)}`);
}

export function fetchSignalCapture(): Promise<Record<string, unknown>> {
  return getJson("/system/signal-capture");
}

export function fetchDriveCooldown(): Promise<Record<string, unknown>> {
  return getJson("/system/drive-cooldown");
}

/** Saves a Studio bounce as a new file in the library (default folder: "Studio Bounces" in the first root). */
export async function saveStudioBounce(
  blob: Blob,
  name: string,
  folder = "",
): Promise<{ ok: boolean; path: string; name: string; bytes: number }> {
  const qs = new URLSearchParams({ name });
  if (folder.trim()) qs.set("folder", folder.trim());
  const res = await fetchWithAuth(`/studio/bounces?${qs}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: blob,
  });
  if (!res.ok) throw await responseError(res);
  return res.json();
}
