import type { ArchiveDiffResponse, ArchivePeekResponse, DuplicateGroup, InvestigationItem, RestructureItem, RunListItem, RunSummary, SceneRenameItem } from "../types";
import { downloadAuthenticated, getJson, postJson, runExecuteTask } from "./http";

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
  /** Indexed DAW projects that reference this copy (or a file inside it). */
  used_by_projects?: number;
  projects?: string[];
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
  /** How many discards are used by indexed DAW projects. */
  in_projects?: number;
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

export type KeeperRuleKind =
  | "prefer_folder"
  | "avoid_words"
  | "newest"
  | "oldest"
  | "highest_quality"
  | "largest"
  | "shortest_path"
  | "engine";

export interface KeeperRule {
  kind: KeeperRuleKind;
  folders?: string[];
  words?: string[];
}

export interface KeeperRuleRow {
  dedup_key: string;
  keeper: string | null;
  reason: string;
  changed: boolean;
  previous: string | null;
  copies: number;
}

export interface KeeperRulesResponse {
  rules: KeeperRule[];
  applied: boolean;
  /** Keepers saved before this apply, for Undo. Null on a preview. */
  previous: Record<string, string> | null;
  summary: { groups: number; chosen: number; already_decided: number; undecided: number; rejected_skipped: number };
  rows: KeeperRuleRow[];
}

/** Preview (apply=false) or save keeper choices picked by an ordered list of rules. */
export function runKeeperRules(
  stamp: string,
  rules: KeeperRule[],
  options: { overwrite?: boolean; apply?: boolean } = {},
): Promise<KeeperRulesResponse> {
  return postJson(`/runs/${stamp}/duplicates/keeper-rules`, {
    rules,
    overwrite: !!options.overwrite,
    apply: !!options.apply,
  });
}
