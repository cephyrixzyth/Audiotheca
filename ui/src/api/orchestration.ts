import { getJson, postJson } from "./http";

export function fetchNodeSyncStatus(nodeId = "local"): Promise<Record<string, unknown>> {
  return getJson(`/orchestration/node-sync?node_id=${encodeURIComponent(nodeId)}`);
}

export function registerNodeSyncPeer(params: {
  peer_id: string;
  host?: string;
  library_root?: string;
}): Promise<Record<string, unknown>> {
  return postJson("/orchestration/node-sync/peers", params);
}

export function compareNodeSyncManifest(manifest: Record<string, unknown>): Promise<Record<string, unknown>> {
  return postJson("/orchestration/node-sync/compare", { manifest });
}

export function fetchEnvironmentBlueprintYaml(): Promise<{ yaml: string; format: string }> {
  return getJson("/environment/blueprint/yaml");
}

export function validateStagingRoot(path: string): Promise<{
  path: string;
  valid: boolean;
  writable: boolean;
  delete_candidates: string;
  quarantine: string;
}> {
  return postJson("/scan/staging/validate", { path });
}

export interface DropResult {
  path: string;
  action: "browse" | "audition" | "installer_inspect" | "carve_strings" | "path_accepted" | "error";
  result?: Record<string, unknown>;
  error?: string;
}

export function postExplorerDrop(paths: string[]): Promise<{ ok: boolean; count: number; routed: DropResult[] }> {
  return postJson("/explorer/drop", { paths });
}

export function fetchMetricsHistory(limit = 60): Promise<Record<string, unknown>> {
  return getJson(`/system/metrics/history?limit=${limit}`);
}

export function fetchVendorHints(path: string): Promise<Record<string, unknown>> {
  return getJson(`/tools/vendor-hints?path=${encodeURIComponent(path)}`);
}

export function runAcousticNearDupes(
  paths: string[],
  threshold?: number,
): Promise<{
  scanned: number;
  fingerprinted: number;
  threshold: number;
  group_count: number;
  groups: Array<{
    kind: string;
    similarity: number;
    paths: string[];
    count: number;
    cross_format?: boolean;
    exts?: string[];
    mode?: string;
    backend?: string;
  }>;
  errors?: Array<{ path: string; error?: string }>;
  mode: string;
}> {
  return postJson("/audio/near-dupes", { paths, threshold });
}

export function runFuzzyPackDupes(
  paths: string[],
  threshold = 70,
): Promise<{
  scanned: number;
  group_count: number;
  groups: Array<Record<string, unknown>>;
  threshold: number;
  mode: string;
}> {
  return postJson("/tools/fuzzy-hash", { paths, threshold });
}

export function lookupAcoustId(body: {
  path?: string;
  fingerprint?: string;
  duration?: number;
}): Promise<Record<string, unknown>> {
  return postJson("/audio/acoustid-lookup", body);
}

export function fetchBrowseFacets(
  root: string,
  limit = 200,
): Promise<{
  ok: boolean;
  root: string;
  count: number;
  entries: Array<{
    path: string;
    name: string;
    type: string;
    bpm?: number | null;
    key?: string | null;
    tags: string[];
  }>;
  facets: {
    type: Array<{ value: string; count: number }>;
    bpm: Array<{ value: string; count: number }>;
    key: Array<{ value: string; count: number }>;
  };
}> {
  const qs = new URLSearchParams({ root, limit: String(limit) });
  return getJson(`/browse/facets?${qs.toString()}`);
}

export function reconcileLicenses(body?: {
  paths?: string[];
  manifests?: string[];
}): Promise<{
  ok: boolean;
  licensed_count: number;
  orphaned_count: number;
  licensed: Array<Record<string, unknown>>;
  orphaned: Array<Record<string, unknown>>;
  manifest: Record<string, unknown>;
}> {
  return postJson("/installations/license-reconcile", body ?? {});
}

export function fetchPeHints(path: string): Promise<Record<string, unknown>> {
  return postJson("/security/pe-hints", { path });
}

export function planVendorResearch(query: string, preset = "kvr"): Promise<Record<string, unknown>> {
  return postJson("/vendors/research", { query, preset });
}

export function planWebSpiderLookup(query: string, preset?: string): Promise<Record<string, unknown>> {
  return postJson("/ai/web-spider/plan", { query, preset });
}

export function runWebSpiderLookup(query: string, preset?: string): Promise<Record<string, unknown>> {
  return postJson("/ai/web-spider/run", { query, preset });
}

export function generateTagsFromText(body: { text?: string; path?: string; max_tags?: number }): Promise<{ tags: string[] }> {
  return postJson("/ai/tag-generate", body);
}

export function parseNfoFile(path?: string, text?: string): Promise<{ parsed: Record<string, unknown>; path?: string | null }> {
  return postJson("/ai/nfo-parse", path ? { path } : { text });
}

export function fetchCloudCacheStatus(): Promise<Record<string, unknown>> {
  return getJson("/storage/cloud-cache/status");
}

export function fetchS3StorageStatus(): Promise<{ status: Record<string, unknown>; probe: Record<string, unknown> }> {
  return getJson("/storage/s3");
}
