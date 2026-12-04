import { getApiBase, getWsBase, isTauri, updateLibraryRoot } from "../platform";
import type {
  ArchiveDiffResponse,
  ArchivePeekResponse,
  DuplicateGroup,
  InvestigationItem,
  CustomBucketResult,
  FeedbackApplyEstimate,
  JobHistoryEntry,
  JobProgress,
  JobSnapshot,
  ProgressEvent,
  ReferenceExtrasSummary,
  RestructureItem,
  RunListItem,
  RunSummary,
  SceneRenameItem,
  ScanAuditItem,
} from "../types";

async function apiUrl(path: string): Promise<string> {
  const base = await getApiBase();
  return `${base}${path}`;
}

let cachedToken: string | null = null;
let sessionReady = false;
let authInFlight: Promise<void> | null = null;

function clearAuthLatch(): void {
  sessionReady = false;
  cachedToken = null;
}

async function ensureAuth(): Promise<void> {
  if (sessionReady || cachedToken) return;
  if (authInFlight) return authInFlight;

  authInFlight = (async () => {
    // Prefer HttpOnly session cookie (Docker behind nginx / same-origin proxy).
    const sessionRes = await fetch(await apiUrl("/auth/session"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (sessionRes.ok) {
      sessionReady = true;
      const data = (await sessionRes.json()) as { token?: string };
      if (data.token) {
        cachedToken = data.token;
      }
      return;
    }

    // Localhost / Tauri bearer bootstrap (never bake the long-lived token into the UI bundle).
    const res = await fetch(await apiUrl("/auth/token"), { credentials: "include" });
    if (!res.ok) {
      throw new Error("Could not establish a session with the local library service.");
    }
    const data = (await res.json()) as { token: string };
    cachedToken = data.token;
    sessionReady = true;
  })().finally(() => {
    authInFlight = null;
  });

  return authInFlight;
}

async function fetchWithAuth(path: string, init?: RequestInit, retried = false): Promise<Response> {
  const res = await fetch(await apiUrl(path), {
    ...init,
    credentials: "include",
    headers: await authHeaders(init?.headers),
  });
  if (res.status === 401 && !retried) {
    clearAuthLatch();
    await ensureAuth();
    return fetchWithAuth(path, init, true);
  }
  return res;
}

/** Short-lived ticket for query-string surfaces (WS / media / downloads). */
async function issueAccessTicket(options?: {
  scope?: string;
  singleUse?: boolean;
  resource?: string;
}): Promise<string> {
  const issue = async (): Promise<Response> =>
    fetch(await apiUrl("/auth/ticket"), {
      method: "POST",
      credentials: "include",
      headers: await authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        scope: options?.scope || "",
        single_use: Boolean(options?.singleUse),
        resource: options?.resource || "",
      }),
    });

  let res = await issue();
  if (res.status === 401) {
    clearAuthLatch();
    await ensureAuth();
    res = await issue();
  }
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || "Failed to issue access ticket");
  }
  const data = (await res.json()) as { ticket: string };
  return data.ticket;
}

const ADMIN_TOKEN_KEY = "audiotheca.adminToken";
let adminToken = "";
try {
  adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? "";
} catch {
  adminToken = "";
}

/** Admin token for destructive actions when the server sets AUDIOTHECA_ADMIN_TOKEN (kept for this tab only). */
export function setAdminToken(token: string): void {
  adminToken = token.trim();
  try {
    if (adminToken) sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* storage unavailable: keep it in memory */
  }
}

export function hasAdminToken(): boolean {
  return adminToken.length > 0;
}

async function authHeaders(extra?: HeadersInit): Promise<HeadersInit> {
  await ensureAuth();
  const headers: Record<string, string> = { ...(extra as Record<string, string>) };
  if (cachedToken) {
    headers.Authorization = `Bearer ${cachedToken}`;
  }
  if (adminToken) {
    headers["X-Audiotheca-Admin"] = adminToken;
  }
  return headers;
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetchWithAuth(path);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function putJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchWithAuth(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function deleteJson<T>(path: string): Promise<T> {
  const res = await fetchWithAuth(path, { method: "DELETE" });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || res.statusText);
  }
  return res.json() as Promise<T>;
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchWithAuth(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(detail || res.statusText);
  }
  return res.json() as Promise<T>;
}

export function fetchRuns(): Promise<RunListItem[]> {
  return getJson("/runs");
}

export function fetchRun(stamp: string): Promise<RunSummary> {
  return getJson(`/runs/${stamp}`);
}

export interface VendorGap {
  prefix: string;
  suggested_company: string;
  count: number;
  keywords: string[];
  id_methods: Record<string, number>;
  sample_items: string[];
}

export interface InvestigationGroup {
  group_key: string;
  count: number;
  bucket: string;
  id_method: string;
  sample_items: string[];
  paths: string[];
  sections: Record<string, number>;
}

export function fetchVendorGaps(stamp: string, minCount = 1): Promise<{ gaps: VendorGap[]; total: number }> {
  return getJson(`/runs/${stamp}/vendor-gaps?min_count=${minCount}`);
}

export function bulkAddVendorGaps(
  stamp: string,
  prefixes: string[],
): Promise<{ ok: boolean; added: string[]; count: number }> {
  return postJson(`/runs/${stamp}/vendor-gaps/bulk-add`, { prefixes });
}

export function fetchInvestigationGroups(
  stamp: string,
  opts?: { bucket?: string; group_by?: string; q?: string; limit?: number },
): Promise<{ groups: InvestigationGroup[]; total: number; group_by: string }> {
  const qs = new URLSearchParams();
  if (opts?.bucket) qs.set("bucket", opts.bucket);
  if (opts?.group_by) qs.set("group_by", opts.group_by);
  if (opts?.q) qs.set("q", opts.q);
  if (opts?.limit) qs.set("limit", String(opts.limit));
  return getJson(`/runs/${stamp}/investigation/groups?${qs}`);
}

export function bulkCorrectInvestigation(
  stamp: string,
  payload: {
    paths: string[];
    action: string;
    value?: string;
    reason?: string;
    keywords?: string[];
  },
): Promise<{ ok: boolean; count: number; state: InvestigationFeedbackState }> {
  return postJson(`/runs/${stamp}/investigation/bulk-correct`, payload);
}

export function fetchBuckets(stamp: string): Promise<Record<string, number>> {
  return getJson(`/runs/${stamp}/buckets`);
}

export interface InvestigationFeedbackState {
  corrections: Array<Record<string, unknown>>;
  path_vendor_overrides: Record<string, string>;
  path_bucket_overrides: Record<string, string>;
  resolved_paths: string[];
  parent_links: Record<string, string>;
  custom_buckets: Record<string, string>;
  bucket_options: string[];
  correction_actions: string[];
  correction_reasons: string[];
}

export function fetchInvestigationFeedback(stamp: string): Promise<InvestigationFeedbackState> {
  return getJson(`/runs/${stamp}/investigation/feedback`);
}

export function correctInvestigation(
  stamp: string,
  payload: {
    path: string;
    action: string;
    value?: string;
    reason?: string;
    note?: string;
    item_name?: string;
    old_bucket?: string;
    keywords?: string[];
  },
): Promise<{ ok: boolean; state: InvestigationFeedbackState }> {
  return postJson(`/runs/${stamp}/investigation/correct`, payload);
}

/** Build a ticketed URL scoped to an API path. Downloads should use singleUse. */
async function ticketedApiUrl(
  apiPath: string,
  options?: {
    singleUse?: boolean;
    extraQuery?: Record<string, string>;
  },
): Promise<string> {
  const singleUse = Boolean(options?.singleUse);
  let normalized = apiPath.startsWith("/api/")
    ? apiPath
    : `/api${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
  const qIndex = normalized.indexOf("?");
  if (qIndex >= 0) {
    normalized = normalized.slice(0, qIndex);
  }
  // Scope must match FastAPI's decoded request.url.path (unencoded segments).
  const scopePath = normalized;
  const ticket = await issueAccessTicket({ scope: scopePath, singleUse });
  const encodedPath = normalized
    .split("/")
    .map((part) => {
      if (!part) return "";
      try {
        return encodeURIComponent(decodeURIComponent(part));
      } catch {
        return encodeURIComponent(part);
      }
    })
    .join("/");
  const relative = encodedPath.startsWith("/api/") ? encodedPath.slice(4) : encodedPath;
  const base = await apiUrl(relative);
  const url = new URL(base, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  url.searchParams.set("ticket", ticket);
  if (options?.extraQuery) {
    for (const [key, value] of Object.entries(options.extraQuery)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** Issue a fresh single-use ticket and trigger a browser download (call on click). */
export async function downloadAuthenticated(
  apiPath: string,
  filename?: string,
  extraQuery?: Record<string, string>,
): Promise<void> {
  const href = await ticketedApiUrl(apiPath, { singleUse: true, extraQuery });
  const anchor = document.createElement("a");
  anchor.href = href;
  if (filename) anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export async function investigationFeedbackExportDownload(stamp: string): Promise<void> {
  await downloadAuthenticated(`/runs/${stamp}/investigation/export`, `investigation_${stamp}.csv`);
}

export function fetchInvestigation(
  stamp: string,
  params: { bucket?: string; section?: string; q?: string; limit?: number; offset?: number },
): Promise<{ items: InvestigationItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.bucket) qs.set("bucket", params.bucket);
  if (params.section) qs.set("section", params.section);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.offset) qs.set("offset", String(params.offset));
  return getJson(`/runs/${stamp}/investigation?${qs}`);
}

export function fetchDuplicates(
  stamp: string,
  params: { confidence?: string; q?: string; limit?: number; offset?: number },
): Promise<{ groups: DuplicateGroup[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.confidence) qs.set("confidence", params.confidence);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.offset) qs.set("offset", String(params.offset));
  return getJson(`/runs/${stamp}/duplicates?${qs}`);
}

export function fetchRestructure(
  stamp: string,
  params: { status?: string; section?: string; q?: string; limit?: number },
): Promise<{ items: RestructureItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.section) qs.set("section", params.section);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/restructure?${qs}`);
}

export function fetchRestructureFeedback(stamp: string): Promise<{
  stamp: string;
  path_dest_overrides: Record<string, string>;
  section_approvals: string[];
  active_approval_stamp: string;
  corrections: Array<Record<string, string>>;
}> {
  return getJson(`/runs/${stamp}/restructure/feedback`);
}

export function overrideRestructureDest(
  stamp: string,
  payload: {
    path: string;
    destination: string;
    item_name?: string;
    old_destination?: string;
  },
): Promise<{ ok: boolean; state: { path_dest_overrides: Record<string, string>; section_approvals: string[] } }> {
  return postJson(`/runs/${stamp}/restructure/override`, payload);
}

export function approveRestructureSection(
  stamp: string,
  section: string,
): Promise<{ ok: boolean; state: { path_dest_overrides: Record<string, string>; section_approvals: string[] } }> {
  return postJson(`/runs/${stamp}/restructure/approve-section`, { section });
}

export function executeRestructure(
  stamp: string,
  payload: { dry_run?: boolean; root?: string; confirm_live?: boolean },
): Promise<RestructureExecuteResponse> {
  return runExecuteTask(`/runs/${stamp}/restructure/execute`, payload);
}

interface ExecuteTask<T> {
  task_id: string;
  status: "running" | "done" | "failed";
  result: T | null;
  error: string | null;
  elapsed_s: number;
}

const EXECUTE_POLL_MS = 2000;
const EXECUTE_POLL_MAX_MISSES = 15;

/**
 * Start a long file operation on the service and wait for its result.
 * Staging hashes every copy, which can outlast what a browser or proxy keeps one
 * request open for, so the service runs it as a task and this polls it.
 */
async function runExecuteTask<T>(path: string, payload: object): Promise<T> {
  const started = await postJson<T & { pending?: boolean; task_id?: string }>(path, {
    ...payload,
    background: true,
  });
  if (!started.pending || !started.task_id) return started;
  let misses = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, EXECUTE_POLL_MS));
    let task: ExecuteTask<T>;
    try {
      task = await getJson<ExecuteTask<T>>(`/execute-tasks/${started.task_id}`);
      misses = 0;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("Task not found") || ++misses >= EXECUTE_POLL_MAX_MISSES) throw err;
      continue;
    }
    if (task.status === "done" && task.result) return task.result;
    if (task.status === "failed") throw new Error(task.error || "The operation failed on the service.");
  }
}

export function fetchSceneRenames(stamp: string): Promise<SceneRenameItem[]> {
  return getJson(`/runs/${stamp}/scene-renames`);
}

export function fetchSceneFeedback(stamp: string): Promise<{
  approved_renames: string[];
  rejected_paths: Record<string, string>;
  name_overrides: Record<string, string>;
  missing_part01: Record<string, string>;
  reject_reasons: string[];
}> {
  return getJson(`/runs/${stamp}/scene-renames/feedback`);
}

export function approveSceneRename(
  stamp: string,
  payload: { source_path: string; scene_id?: string },
): Promise<{ ok: boolean; state: { approved_renames: string[] } }> {
  return postJson(`/runs/${stamp}/scene-renames/approve`, payload);
}

export function rejectSceneRename(
  stamp: string,
  payload: { source_path: string; scene_id?: string; reason?: string; note?: string },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/scene-renames/reject`, payload);
}

export function overrideSceneName(
  stamp: string,
  payload: { source_path: string; proposed_name: string; scene_id?: string; old_name?: string },
): Promise<{ ok: boolean; state: { name_overrides: Record<string, string> } }> {
  return postJson(`/runs/${stamp}/scene-renames/override`, payload);
}

export function flagSceneMissingPart01(
  stamp: string,
  payload: { source_path: string; scene_id?: string },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/scene-renames/missing-part01`, payload);
}

export function executeSceneRenames(
  stamp: string,
  payload: { dry_run?: boolean; confirm_live?: boolean },
): Promise<SceneExecuteResponse> {
  return postJson(`/runs/${stamp}/scene-renames/execute`, payload);
}

export function fetchArchiveFeedback(stamp: string): Promise<{
  rejected_archives: Record<string, string>;
  confirmed_deletes: Record<string, string>;
  keeper_choice: Record<string, string>;
  reject_reasons: string[];
}> {
  return getJson(`/runs/${stamp}/archive-peek/feedback`);
}

export function rejectArchiveVerdict(
  stamp: string,
  payload: {
    archive_path: string;
    archive_name?: string;
    item_name?: string;
    reason?: string;
    note?: string;
  },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/archive-peek/reject`, payload);
}

export function confirmArchiveDelete(
  stamp: string,
  payload: { archive_path: string; archive_name?: string; item_name?: string; note?: string },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/archive-peek/confirm`, payload);
}

export function setArchiveKeeper(
  stamp: string,
  payload: { archive_path: string; keeper: "archive" | "folder"; archive_name?: string; item_name?: string },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/archive-peek/keeper`, payload);
}

export function executeArchiveStaging(
  stamp: string,
  payload: { dry_run?: boolean; root?: string; confirm_live?: boolean },
): Promise<{
  ok: boolean;
  dry_run: boolean;
  staged: number;
  failed: number;
  results: Array<Record<string, unknown>>;
  error?: string;
}> {
  return postJson(`/runs/${stamp}/archive-peek/execute`, payload);
}

export function fetchArchivePeek(
  stamp: string,
  params: { verdict?: string; q?: string; limit?: number; offset?: number },
): Promise<ArchivePeekResponse> {
  const qs = new URLSearchParams();
  if (params.verdict) qs.set("verdict", params.verdict);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.offset) qs.set("offset", String(params.offset));
  return getJson(`/runs/${stamp}/archive-peek?${qs}`);
}

export function fetchArchiveDiff(
  stamp: string,
  params: { archive_path: string; folder_path: string; limit?: number },
): Promise<ArchiveDiffResponse> {
  const qs = new URLSearchParams({
    archive_path: params.archive_path,
    folder_path: params.folder_path,
  });
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/archive-diff?${qs}`);
}

export interface DuplicateRejection {
  dedup_key: string;
  paths: string[];
  fingerprint?: string;
  reason: string;
  note?: string;
  created?: string;
}

export interface ManualDuplicateFinding {
  path_a: string;
  path_b: string;
  relationship?: string;
  note?: string;
  created?: string;
}

export function fetchDecisions(stamp: string): Promise<{
  decisions: Record<string, string>;
  keepers: Record<string, string>;
  rejections: DuplicateRejection[];
  manual_findings: ManualDuplicateFinding[];
  reject_reasons: string[];
  saved: boolean;
}> {
  return getJson(`/runs/${stamp}/decisions`);
}

export function saveDecisions(
  stamp: string,
  decisions: Record<string, string>,
): Promise<{ ok: boolean; count: number; path: string; unresolved?: string[] }> {
  return postJson(`/runs/${stamp}/decisions`, { decisions });
}

export function rejectDuplicateGroup(
  stamp: string,
  payload: {
    dedup_key: string;
    paths: string[];
    fingerprint?: string;
    reason?: string;
    note?: string;
  },
): Promise<{ ok: boolean; dedup_key: string }> {
  return postJson(`/runs/${stamp}/duplicates/reject`, payload);
}

export function addManualDuplicate(
  stamp: string,
  payload: {
    path_a: string;
    path_b: string;
    relationship?: string;
    note?: string;
  },
): Promise<{ ok: boolean }> {
  return postJson(`/runs/${stamp}/duplicates/manual`, payload);
}

export type ExecuteResultItem = {
  dedup_key?: string;
  path: string;
  ok: boolean;
  dry_run?: boolean;
  staged_to?: string;
  error?: string;
};

export type RestructureExecuteResultItem = {
  path: string;
  section?: string;
  ok: boolean;
  dry_run?: boolean;
  destination?: string;
  relative_dest?: string;
  error?: string;
  batch_id?: string;
};

export type RestructureExecuteResponse = {
  ok: boolean;
  dry_run: boolean;
  moved: number;
  failed: number;
  approved_sections?: string[];
  library_root?: string;
  batch_id?: string;
  results: RestructureExecuteResultItem[];
  error?: string;
};

export type SceneExecuteResultItem = {
  path: string;
  scene_id?: string;
  ok: boolean;
  dry_run?: boolean;
  proposed_name?: string;
  destination?: string;
  error?: string;
  batch_id?: string;
};

export type SceneExecuteResponse = {
  ok: boolean;
  partial?: boolean;
  dry_run: boolean;
  renamed: number;
  failed: number;
  batch_id?: string;
  results: SceneExecuteResultItem[];
  error?: string;
};

export type DuplicateExecuteResponse = {
  ok: boolean;
  dry_run: boolean;
  staged: number;
  failed: number;
  results: ExecuteResultItem[];
  error?: string;
  library_root?: string;
  delete_dir?: string;
  batch_id?: string;
};

export function executeDuplicateStaging(
  stamp: string,
  payload: { dry_run?: boolean; root?: string; confirm_live?: boolean },
): Promise<DuplicateExecuteResponse> {
  return runExecuteTask(`/runs/${stamp}/duplicates/execute`, payload);
}

export async function downloadDecisionsDownload(stamp: string): Promise<void> {
  await downloadAuthenticated(`/runs/${stamp}/decisions/download`, `approved_${stamp}.json`);
}

export async function feedbackExportDownload(
  stamp?: string,
  format: "csv" | "json" = "csv",
  module: "duplicates" | "investigation" | "all" = "duplicates",
): Promise<void> {
  const qs: Record<string, string> = { format, module };
  if (stamp) qs.stamp = stamp;
  const suffix = format === "json" ? "json" : "csv";
  await downloadAuthenticated(`/feedback/export`, `feedback_${module}.${suffix}`, qs);
}

export async function unifiedFeedbackExportDownload(stamp?: string): Promise<void> {
  await feedbackExportDownload(stamp, "csv", "all");
}

export function fetchFeedbackSummary(stamp?: string): Promise<Record<string, number>> {
  const qs = stamp ? `?stamp=${encodeURIComponent(stamp)}` : "";
  return getJson(`/feedback/summary${qs}`);
}

export interface FeedbackExecuteHistoryItem {
  module: string;
  tab: string;
  op: string;
  path: string;
  destination: string;
  dry_run: boolean;
  ok: boolean;
  status: string;
  created: string;
  batch_id: string;
  stamp: string;
}

export interface FeedbackExecuteHistory {
  stamp: string | null;
  total: number;
  live_count: number;
  by_module: Record<string, number>;
  items: FeedbackExecuteHistoryItem[];
  last_at: string | null;
}

export function fetchFeedbackExecuteHistory(
  stamp?: string,
  limit = 8,
): Promise<FeedbackExecuteHistory> {
  const qs = new URLSearchParams();
  if (stamp) qs.set("stamp", stamp);
  qs.set("limit", String(limit));
  return getJson(`/feedback/execute-history?${qs}`);
}

export function fetchVendors(): Promise<{
  known: string[];
  user_added: Array<{ company: string; keywords: string[]; category?: string }>;
}> {
  return getJson("/vendors");
}

export function addVendor(payload: {
  company: string;
  keywords: string[];
  category?: string;
}): Promise<{ ok: boolean; vendor: { company: string; keywords: string[] } }> {
  return postJson("/vendors", payload);
}

export function testVendorKeyword(
  keyword: string,
  sample: string,
): Promise<{ keyword: string; matches: boolean; match_span?: string; reason: string }> {
  return postJson("/vendors/test", { keyword, sample });
}

export interface HarvestCandidate {
  sources?: string[];
  harvest_id: string;
  company: string;
  keywords: string[];
  category: string;
  source_url: string;
  source_label: string;
  confidence: string;
  notes: string;
  status: string;
  already_known: boolean;
}

export interface HarvestSourcePreset {
  id: string;
  label: string;
  urls: string[];
  default_category: string;
  notes?: string;
}

export function fetchHarvestSources(): Promise<{
  presets: HarvestSourcePreset[];
  categories: string[];
  default_urls: string[];
}> {
  return getJson("/vendors/harvest/sources");
}

export function fetchHarvestCandidates(includeKnown = true): Promise<{
  pending: HarvestCandidate[];
  total_pending: number;
  last_run: Record<string, unknown> | null;
  updated: string;
}> {
  return getJson(`/vendors/harvest/candidates?include_known=${includeKnown ? "true" : "false"}`);
}

export function runVendorHarvest(params: {
  urls?: string[];
  preset_id?: string;
  category?: string;
  include_known?: boolean;
}): Promise<{ ok: boolean; added: number; total_pending: number; results: Array<Record<string, unknown>> }> {
  return postJson("/vendors/harvest", params);
}

export function approveHarvestCandidates(
  harvestIds: string[],
): Promise<{ ok: boolean; count: number }> {
  return postJson("/vendors/harvest/approve", { harvest_ids: harvestIds });
}

export function rejectHarvestCandidates(
  harvestIds: string[],
): Promise<{ ok: boolean; rejected: number }> {
  return postJson("/vendors/harvest/reject", { harvest_ids: harvestIds });
}

export async function vendorResearchExportDownload(includeKnown = false): Promise<void> {
  await downloadAuthenticated(`/vendors/harvest/export`, "harvest_inbox.csv", {
    include_known: includeKnown ? "true" : "false",
    status: "pending",
  });
}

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

export function defineCustomBucket(params: {
  name: string;
  description?: string;
}): Promise<CustomBucketResult> {
  return postJson("/feedback/custom-buckets", params);
}

export function startScan(params: {
  dry_run?: boolean;
  root?: string;
  scan_options?: {
    pause_between_phases?: boolean;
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

export function fetchScanOptions(): Promise<{
  skippable_phases: string[];
  phase_descriptions: Record<string, string>;
}> {
  return getJson("/scan/options");
}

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
  params: { q?: string; limit?: number } = {},
): Promise<{ items: import("../types").ScanFailureItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/scan-failures?${qs}`);
}

export function fetchNestedIssues(
  stamp: string,
  params: { issue_type?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").NestedIssueItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.issue_type) qs.set("issue_type", params.issue_type);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/nested-issues?${qs}`);
}

export function fetchCoexistence(
  stamp: string,
  params: { issue_type?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").CoexistenceItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.issue_type) qs.set("issue_type", params.issue_type);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/coexistence?${qs}`);
}

export function fetchInventory(
  stamp: string,
  params: { vendor?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").InventoryItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.vendor) qs.set("vendor", params.vendor);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/inventory?${qs}`);
}

export function fetchCacheHits(
  stamp: string,
  params: { q?: string; limit?: number } = {},
): Promise<{ items: import("../types").CacheHitItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/cache-hits?${qs}`);
}

export function fetchCoverageGaps(
  stamp: string,
  params: { reason?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").CoverageGapItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.reason) qs.set("reason", params.reason);
  if (params.q) qs.set("q", params.q);
  if (params.limit) qs.set("limit", String(params.limit));
  return getJson(`/runs/${stamp}/coverage-gaps?${qs}`);
}

export function fetchProbeTruncations(
  stamp: string,
  params: { kind?: string; q?: string; limit?: number } = {},
): Promise<{ items: import("../types").ProbeTruncationItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params.kind) qs.set("kind", params.kind);
  if (params.q) qs.set("q", params.q);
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
): Promise<import("../types").RunComparison> {
  return getJson(`/runs/compare?stamp_a=${encodeURIComponent(stampA)}&stamp_b=${encodeURIComponent(stampB)}`);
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

export async function jobEventsUrl(jobId: string): Promise<string> {
  const scope = `/api/jobs/${jobId}/events`;
  const ticket = await issueAccessTicket({ scope, singleUse: false });
  return `${await getWsBase()}/api/jobs/${jobId}/events?ticket=${encodeURIComponent(ticket)}`;
}

export async function openInExplorer(path: string): Promise<void> {
  if (isTauri()) {
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(path);
    return;
  }
  await postJson("/explorer", { path });
}

export interface BrowseEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number | null;
  vendor?: string;
  status?: string;
  id_method?: string;
  investigation_bucket?: string;
}

export interface DirectoryPage {
  path: string;
  parent: string | null;
  entries: BrowseEntry[];
  next_cursor: string | null;
  total: number;
  partial: boolean;
  observed_at: string;
  skipped: number;
}

export interface SearchPage {
  query: string;
  root: string | null;
  scanned: number;
  count: number;
  truncated: boolean;
  next_cursor: string | null;
  skipped: number;
  observed_at: string;
  entries: BrowseEntry[];
}

export function browseDirectory(path = "", cursor = ""): Promise<DirectoryPage> {
  const qs = new URLSearchParams({ path, cursor });
  return getJson(`/browse?${qs}`);
}

export function browseDirectoryEnriched(path = "", stamp = "", cursor = ""): Promise<DirectoryPage> {
  const qs = new URLSearchParams({ path, stamp, cursor });
  return getJson(`/browse/enriched?${qs}`);
}

export function browseTreeChildren(path = "", cursor = ""): Promise<Omit<DirectoryPage, "entries"> & { children: BrowseEntry[] }> {
  const qs = new URLSearchParams({ path, cursor });
  return getJson(`/browse/tree?${qs}`);
}

export function browseSearch(query: string, root = "", limit = 200, cursor = "", stamp = ""): Promise<SearchPage> {
  const qs = new URLSearchParams({ q: query, root, limit: String(limit), cursor, stamp });
  return getJson(`/browse/search?${qs}`);
}

export async function listArchiveContents(path: string, limit = 200): Promise<{
  path: string;
  archive_tool_available: boolean;
  error: string | null;
  entries: string[];
  count: number;
}> {
  const qs = new URLSearchParams({ path, limit: String(limit) });
  return getJson(`/archive/list?${qs}`);
}

export function startSecurityScan(params: {
  root: string;
  use_clamav?: boolean;
  max_files?: number;
}): Promise<{ ok: boolean; findings: import("../types").MalwareFinding[]; total: number; report: string }> {
  return postJson("/security/scan", params);
}

export function fetchLatestSecurityScan(): Promise<{
  report: string | null;
  root?: string;
  scanned_at?: string;
  findings: import("../types").MalwareFinding[];
  total: number;
}> {
  return getJson("/security/latest");
}

export function lookupSecurityHash(hash: string): Promise<{ hash: string; urls: Record<string, string> }> {
  return getJson(`/security/lookup?hash=${encodeURIComponent(hash)}`);
}

export function quarantineSecurityThreats(params: {
  root: string;
  paths: string[];
  confirm_live: boolean;
}): Promise<{ ok: boolean; results: { path: string; status: string; destination?: string; detail?: string }[] }> {
  return postJson("/security/quarantine", params);
}

export function deleteSecurityThreats(params: {
  paths: string[];
  confirm_live: boolean;
}): Promise<{ ok: boolean; results: { path: string; status: string; detail?: string }[] }> {
  return postJson("/security/delete", params);
}

export function shredSecurityThreats(params: {
  paths: string[];
  confirm_live: boolean;
  passes?: number;
}): Promise<{ ok: boolean; results: Array<{ path: string; deleted?: boolean; passes?: number }> }> {
  return postJson("/security/shred", params);
}

export function analyzeQuarantine(params: {
  path: string;
  root?: string;
}): Promise<{
  path: string;
  repairable: boolean;
  recommendation: string;
  injection_blocks: string[];
  mode: string;
}> {
  return postJson("/security/quarantine/analyze", params);
}

export function evaluateExecutionPolicy(params: {
  path: string;
  action?: string;
}): Promise<{ path: string; allowed: boolean; reasons: string[] }> {
  return postJson("/security/execution/evaluate", params);
}

export function fetchAntiPhoneBlock(params?: {
  domains?: string[];
  vendors?: string[];
}): Promise<{ domains: string[]; hosts_text: string; count: number }> {
  return postJson("/security/anti-phone", params ?? {});
}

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

export function runAcousticDedupe(paths: string[]): Promise<Record<string, unknown>> {
  return postJson("/audio/acoustic-dedupe", { paths });
}

export function runAcousticNearDupes(
  paths: string[],
  threshold = 0.85,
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

export function fetchEnvironment(): Promise<import("../types").EnvironmentPayload> {
  return getJson("/environment");
}

export function fetchHealth(): Promise<{
  status: string;
  api_version?: string;
  ui_version?: string;
  engine_version: string;
  archive_tool: string | null;
  environment?: import("../types").EnvironmentSummary;
  warnings: string[];
}> {
  return getJson("/health");
}

export function repairEnvironment(params: {
  action: string;
  dry_run?: boolean;
  confirm_live?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/environment/repair", params);
}

export function repairAllEnvironment(params: {
  dry_run?: boolean;
  confirm_live?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/environment/repair-all", params);
}

export function installEnvironmentDependencies(params: {
  dry_run?: boolean;
  confirm_live?: boolean;
}): Promise<{
  ok: boolean;
  dry_run?: boolean;
  attempted?: number;
  succeeded?: number;
  log?: string[];
  manual_hints?: string[];
  results?: Record<string, unknown>[];
}> {
  return postJson("/environment/install", params);
}

export function fetchLibraryRoots(): Promise<{
  roots: string[];
  configured?: boolean;
  read_only?: string[];
  read_only_hint?: string;
}> {
  return getJson("/security/library-roots");
}

export async function saveLibraryRoots(roots: string[]): Promise<{ ok: boolean; roots: string[]; configured: boolean }> {
  const result = await putJson<{ ok: boolean; roots: string[]; configured: boolean }>("/security/library-roots", { roots });
  if (result.ok && result.roots[0]) updateLibraryRoot(result.roots[0]);
  return result;
}

export function exportEnvironmentManifest(): Promise<Record<string, unknown>> {
  return postJson("/environment/manifest/export", {});
}

export function importEnvironmentManifest(params: {
  manifest: Record<string, unknown>;
  dry_run?: boolean;
  confirm_live?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/environment/manifest/import", params);
}

export function fetchAiLookupCache(limit = 100): Promise<{ items: import("../types").AiLookupResult[] }> {
  return getJson(`/ai/lookup/cache?limit=${limit}`);
}

export function fetchAiLookupStatus(): Promise<import("../types").AiLookupStatus> {
  return getJson("/ai/lookup/status");
}

export function queryAiLookup(body: {
  path: string;
  root?: string;
  section?: string;
}): Promise<{ result: import("../types").AiLookupResult }> {
  return postJson("/ai/lookup/query", body);
}

export function confirmAiLookup(body: {
  lookup_id: string;
  accepted: boolean;
  reasoning?: string;
}): Promise<{ result: import("../types").AiLookupResult }> {
  return postJson("/ai/lookup/confirm", body);
}

export interface InstallationRecord {
  install_id: string;
  product_key: string;
  display_name: string;
  install_path: string;
  tags: string[];
  notes_html: string;
  dependencies: Array<{ name: string; kind?: string; required?: boolean; notes?: string }>;
  local_version: string;
  manifest_version: string;
  update_status: string;
  product_url?: string;
  docs_url?: string;
}

export function fetchInstallations(): Promise<{ installs: InstallationRecord[]; default_tags: string[] }> {
  return getJson("/installations");
}

export function upsertInstallation(installId: string, body: Partial<InstallationRecord>): Promise<InstallationRecord> {
  return putJson(`/installations/${encodeURIComponent(installId)}`, body);
}

export function checkInstallationVersion(installId: string): Promise<{
  check: {
    product_key: string;
    install_path: string;
    exe_path: string | null;
    local_version: string;
    manifest_version: string;
    update_status: string;
  };
  install: InstallationRecord;
}> {
  return getJson(`/installations/${encodeURIComponent(installId)}/version-check`);
}

export function refreshVersionManifest(body: {
  product_key: string;
  display_name?: string;
  expected_version?: string;
  install_path?: string;
}): Promise<{ ok: boolean; entry: { expected_version?: string; display_name?: string } }> {
  return postJson("/installations/manifest/refresh", body);
}

export function syncVersionManifestCatalog(url: string): Promise<{ ok: boolean; merged: number; url: string }> {
  return postJson("/installations/manifest/sync", { url });
}

export function importManifestCatalog(catalog: unknown): Promise<{ ok: boolean; merged: number }> {
  return postJson("/installations/manifest/sync", { catalog });
}

export function fetchInstallationPresets(): Promise<{ presets: Array<{ name: string; snapshot: Record<string, unknown> }> }> {
  return getJson("/installations/presets/list");
}

export function saveInstallationPreset(name: string, snapshot: Record<string, unknown>): Promise<{ name: string; snapshot: Record<string, unknown> }> {
  return postJson("/installations/presets", { name, snapshot });
}

export function runReferenceDedupeEngine(body: {
  reference_roots: string[];
  scan_roots: string[];
}): Promise<{
  reference_keys: number;
  extra_count: number;
  extra_groups: number;
  extras: Array<{ dedup_key: string; full_path: string; reference_matches: string[] }>;
}> {
  return postJson("/reference-dedupe/engine-scan", body);
}

export function exportDawSideBlueprint(home?: string, apiBase?: string): Promise<Record<string, unknown>> {
  const body: Record<string, string> = {};
  if (home) body.home = home;
  if (apiBase) body.api_base = apiBase;
  return postJson("/tools/daw-side/blueprint", body);
}

export function installDawSidecar(body: {
  home?: string;
  dry_run?: boolean;
  confirm_live?: boolean;
  copy_to_system?: boolean;
  api_base?: string;
  timeout_sec?: number;
}): Promise<Record<string, unknown>> {
  return postJson("/tools/daw-side/install", body);
}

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

export function fetchAudioBwf(path: string): Promise<Record<string, unknown>> {
  return getJson(`/audio/bwf?path=${encodeURIComponent(path)}`);
}

export function fetchAnonymizeStatus(item: Record<string, unknown>): Promise<Record<string, unknown>> {
  return postJson("/ai/anonymize-status", { item });
}

export function fetchConfidenceTier(body: {
  id_confidence?: string;
  id_method?: string;
}): Promise<Record<string, unknown>> {
  return postJson("/ai/confidence-tier", body);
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
  dry_run?: boolean;
}): Promise<Record<string, unknown>> {
  return postJson("/tools/tag-propagate", body);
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
  if (!res.ok) {
    const detail = await res.text();
    let message = detail;
    try {
      message = (JSON.parse(detail) as { detail?: string }).detail || detail;
    } catch {
      /* plain text */
    }
    throw new Error(message || res.statusText);
  }
  return res.json();
}
