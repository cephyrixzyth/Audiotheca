/** Noctiflux bridge: send library files to an Noctiflux server and review what comes back. */
import { getJson, postJson, putJson } from "./client";

export type OutputMode = "review" | "beside" | "replace";

export interface NoctifluxUseCase {
  id: string;
  title: string;
  summary: string;
  extensions: string[];
  kind: string;
  output_ext: string;
  estimated_ratio: number | null;
}

export interface PathMapping {
  local: string;
  remote: string;
}

export interface NoctifluxRoute {
  id?: string;
  name: string;
  enabled: boolean;
  use_cases: string[];
  match: { extensions: string[]; patterns: string[]; under: string[]; min_mb: number | null; max_mb: number | null };
  mode: OutputMode | null;
  worker: string | null;
  stop: boolean;
  auto?: boolean;
}

export interface NoctifluxAutomation {
  enabled: boolean;
  folders: string[];
  interval_minutes: number;
  window_start: string;
  window_end: string;
  settle_seconds: number;
  max_per_pass: number;
  last_run: string | null;
  last_result: AutoPassResult | null;
}

export interface AutoPassResult {
  at?: string;
  skipped?: string;
  scanned?: number;
  matched?: number;
  held_for_next_pass?: number;
  sent?: number;
  dry_run?: boolean;
  error?: string;
  batch?: string;
  planned?: Array<{ path: string; use_case: string; route: string | null }>;
}

export interface NoctifluxBatch {
  id: string;
  created: string;
  source: string;
  jobs: string[];
  finished: string | null;
  summary: { files: number; counts: Record<string, number>; bytes_saved: number } | null;
}

export interface NoctifluxConfig {
  url: string;
  token_set: boolean;
  token_hint: string;
  verify_tls: boolean;
  output_dir: string;
  mappings: PathMapping[];
  callback_url: string;
  callback_enabled: boolean;
  blueprint_format: string;
  blueprints: Record<string, string>;
  modes: Record<string, OutputMode>;
  routes: NoctifluxRoute[];
  auto_refresh: boolean;
  notify_batches: boolean;
  automation: NoctifluxAutomation;
  env_overrides: string[];
  configured: boolean;
  use_cases: NoctifluxUseCase[];
  output_modes: OutputMode[];
  air_gap: boolean;
}

export interface BlueprintState {
  use_case: string;
  title: string;
  id: string | null;
  installed: boolean;
  enabled: boolean;
  name: string | null;
}

export interface VerifyCheck {
  check: string;
  ok: boolean | null;
  detail: string;
}

export type JobState =
  | "sending" | "sent" | "processing" | "done" | "verified" | "applied"
  | "discarded" | "failed" | "no_output" | "error" | "rejected";

export interface NoctifluxJob {
  id: string;
  created: string;
  updated: string;
  state: JobState;
  use_case: string;
  mode: OutputMode;
  route: string | null;
  local_path: string;
  output_dir: string;
  remote_status: string | null;
  failure: string | null;
  original_bytes: number | null;
  final_bytes: number | null;
  outputs: string[];
  verify: { ok: boolean; complete: boolean; checks: VerifyCheck[] } | null;
  applied: { mode: OutputMode; placed: string[]; staged_original: string | null } | null;
}

export interface PlannedSend {
  path: string;
  remote_path: string;
  use_case: string;
  mode: OutputMode;
  original_bytes: number | null;
  estimated_bytes: number | null;
}

export interface SendResult {
  dry_run: boolean;
  planned?: PlannedSend[];
  files?: number;
  original_bytes?: number;
  estimated_saving?: number;
  results?: Array<{ id: string; path: string; ok: boolean; error?: string }>;
  sent?: number;
}

export interface RoutePlan {
  planned: Array<{ path: string; size_mb: number | null; sends: Array<{ use_case: string; mode: OutputMode; route: string }> }>;
  unmatched: string[];
  sends: number;
}

const BASE = "/integrations/noctiflux";

export const fetchNoctiflux = () => getJson<NoctifluxConfig>(BASE);
export const saveNoctifluxSettings = (body: Partial<{
  url: string; token: string; verify_tls: boolean; output_dir: string; mappings: PathMapping[];
  callback_url: string; modes: Record<string, OutputMode>; auto_refresh: boolean; notify_batches: boolean;
}>) => putJson<NoctifluxConfig>(`${BASE}/settings`, body);
export const testNoctiflux = () =>
  postJson<{ ok: boolean; latency_ms?: number; error?: string }>(`${BASE}/test`, {});
export const fetchBlueprintStates = () => getJson<{ blueprints: BlueprintState[] }>(`${BASE}/blueprints`);
export const installBlueprints = (use_cases?: string[]) =>
  postJson<{ installed: number; results: Array<{ use_case: string; ok: boolean; error?: string }> }>(
    `${BASE}/blueprints/install`, use_cases ? { use_cases } : {});
export const chooseBlueprint = (useCase: string, id: string | null) =>
  putJson<NoctifluxConfig>(`${BASE}/blueprints/${encodeURIComponent(useCase)}`, { id });
export const saveRoutes = (routes: NoctifluxRoute[]) => putJson<NoctifluxConfig>(`${BASE}/routes`, { routes });
export const planRoutes = (paths: string[]) => postJson<RoutePlan>(`${BASE}/plan`, { paths });
export const sendToNoctiflux = (body: {
  paths?: string[]; use_case?: string; mode?: OutputMode | null; routed?: boolean;
  dry_run: boolean; confirm_live?: boolean;
}) => postJson<SendResult>(`${BASE}/send`, body);
export const fetchNoctifluxJobs = (state?: string) =>
  getJson<{ jobs: NoctifluxJob[]; counts: Record<string, number>; bytes_saved: number }>(
    `${BASE}/jobs${state ? `?state=${encodeURIComponent(state)}` : ""}`);
export const refreshNoctifluxJobs = () => postJson<{ checked: number; changed: string[] }>(`${BASE}/jobs/refresh`, {});
export const applyNoctifluxJob = (id: string, mode: OutputMode) =>
  postJson<NoctifluxJob>(`${BASE}/jobs/${encodeURIComponent(id)}/apply`, { mode, confirm_live: true });
export const discardNoctifluxJob = (id: string) => postJson<NoctifluxJob>(`${BASE}/jobs/${encodeURIComponent(id)}/discard`, {});
export const retryNoctifluxJob = (id: string) =>
  postJson<SendResult>(`${BASE}/jobs/${encodeURIComponent(id)}/retry`, { confirm_live: true });
export const fetchNoctifluxBatches = () => getJson<{ batches: NoctifluxBatch[] }>(`${BASE}/batches`);
export const saveNoctifluxAutomation = (body: Partial<Omit<NoctifluxAutomation, "last_run" | "last_result">>) =>
  putJson<NoctifluxConfig>(`${BASE}/automation`, body);
export const runNoctifluxAutomation = (dryRun: boolean) =>
  postJson<AutoPassResult>(`${BASE}/automation/run`, dryRun ? { dry_run: true } : { dry_run: false, confirm_live: true });
