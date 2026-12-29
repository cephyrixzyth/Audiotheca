import { downloadAuthenticated, getJson, postJson, putJson } from "./client";

export type HealthStatus = "ok" | "info" | "warning" | "error";

export interface HealthIssue {
  code: string;
  severity: HealthStatus;
  label: string;
  detail: string;
  confidence?: string;
  source?: string;
  cutoff_hz?: number;
}

export interface HealthMetrics {
  duration_s?: number;
  integrated_lufs?: number | null;
  lra?: number | null;
  true_peak_db?: number | null;
  sample_peak_db?: number | null;
  plr_db?: number | null;
  dr?: number | null;
  clipped_runs?: number;
  effective_bits?: number | null;
  spectrum?: { cutoff_hz: number; nyquist_hz: number; drop_db: number } | null;
  stereo?: { correlation: number | null } | null;
  format?: { decoder: string; codec: string; sample_rate: number; channels: number; lossless: boolean; bits_per_sample: number | null };
}

export interface HealthRow {
  path: string;
  folder: string;
  status: HealthStatus;
  checked_at: number;
  issues: HealthIssue[];
  metrics: HealthMetrics;
}

export interface HealthCounts {
  files: number;
  status: Record<HealthStatus, number>;
  issues: Record<string, number>;
}

export interface HealthOptions {
  decode: boolean;
  qc: boolean;
  loudness: boolean;
  source: boolean;
  recheck: boolean;
  silence_db: number;
  long_silence_s: number;
  edge_silence_s: number;
  clip_run: number;
  dc_offset_db: number;
  workers: number;
}

export interface HealthJob {
  id: string;
  status: "running" | "done" | "stopped" | "failed";
  total: number;
  done: number;
  skipped: number;
  counts: Record<HealthStatus, number>;
  problems: { path: string; status: HealthStatus; issues: string[] }[];
  error: string | null;
  started: number;
  finished: number | null;
}

export interface HealthServerStatus {
  decoders: { soundfile: boolean; ffmpeg: boolean; wave: boolean };
  loudness: boolean;
  note: string | null;
  issues: Record<string, { severity: HealthStatus; label: string; group: string }>;
  defaults: HealthOptions;
  running: HealthJob | null;
}

export interface FolderLoudness {
  folder: string;
  files: number;
  seconds: number;
  album_lufs: number | null;
  quietest_lufs: number | null;
  loudest_lufs: number | null;
  lra_max: number | null;
  true_peak_db: number | null;
  dr: number | null;
  problems: number;
  errors: number;
  fake_lossless: number;
  clipping: number;
}

export const fetchHealthStatus = () => getJson<HealthServerStatus>("/library-health/status");
export const startHealthCheck = (paths: string[], options: Partial<HealthOptions>) =>
  postJson<HealthJob>("/library-health/jobs", { paths, options });
export const fetchHealthJob = (id: string) => getJson<HealthJob>(`/library-health/jobs/${encodeURIComponent(id)}`);
export const cancelHealthJob = (id: string) => postJson<HealthJob>(`/library-health/jobs/${encodeURIComponent(id)}/cancel`, {});

export function fetchHealthResults(filter: { folder?: string; issue?: string; status?: string; search?: string; offset?: number; limit?: number }) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) if (value !== undefined && value !== "") params.set(key, String(value));
  return getJson<{ total: number; rows: HealthRow[]; counts: HealthCounts }>(`/library-health/results?${params}`);
}

export const fetchFileHealth = (path: string) =>
  getJson<{ path: string; result: HealthRow | null }>(`/library-health/file?path=${encodeURIComponent(path)}`);
export const checkFileNow = (path: string) => postJson<HealthRow>("/library-health/check-file", { path });

export function fetchFolderLoudness(folder?: string) {
  const query = folder ? `?folder=${encodeURIComponent(folder)}` : "";
  return getJson<{ folders: FolderLoudness[]; count: number }>(`/library-health/folders${query}`);
}

export function downloadHealthExport(format: "csv" | "json" | "dr", filter: { folder?: string; issue?: string } = {}) {
  const extra: Record<string, string> = { format };
  if (filter.folder) extra.folder = filter.folder;
  if (filter.issue) extra.issue = filter.issue;
  const name = { csv: "library-health.csv", json: "library-health.json", dr: "dynamic-range-log.txt" }[format];
  return downloadAuthenticated("/library-health/export", name, extra);
}

// ── Volume tags (ReplayGain / R128) ───────────────────────────────────────────

export interface VolumeTagOptions {
  preset: string;
  target_lufs?: number;
  mode: "both" | "track" | "album" | "remove";
  peak: "sample" | "true";
  album_by: "folder" | "tag";
  prevent_clipping: boolean;
  skip_existing: boolean;
  reference_tag: boolean;
}

export interface VolumeTagRow {
  path: string;
  status: "ready" | "skip" | "needs_check";
  reason?: string;
  before: Record<string, string>;
  after: Record<string, string | null>;
  lufs?: number;
  album_lufs?: number;
  track_gain?: number;
  album_gain?: number;
  limited?: boolean;
}

export interface VolumeTagPlan {
  rows: VolumeTagRow[];
  summary: Record<string, number>;
  albums: number;
}

export interface VolumeTagBatch {
  batch: string;
  created: number;
  files: number;
  undone: boolean;
  options?: VolumeTagOptions & { target_lufs: number };
}

export const fetchVolumePresets = () =>
  getJson<{ presets: Record<string, { label: string; target: number }>; formats: string[] }>("/replaygain/presets");
export const planVolumeTags = (paths: string[], options: VolumeTagOptions) =>
  postJson<VolumeTagPlan>("/replaygain/plan", { paths, ...options });
export const applyVolumeTags = (paths: string[], options: VolumeTagOptions) =>
  postJson<{ batch: string | null; written: number; failed: { path: string; error: string }[] }>("/replaygain/apply", {
    paths,
    ...options,
    confirm_live: true,
  });
export const fetchVolumeBatches = () => getJson<{ batches: VolumeTagBatch[] }>("/replaygain/batches");
export const undoVolumeBatch = (batch: string) =>
  postJson<{ restored: number; conflicts: { path: string; error: string }[] }>(
    `/replaygain/batches/${encodeURIComponent(batch)}/undo`,
    { confirm_live: true },
  );

// ── Checksum watch (bit rot) ─────────────────────────────────────────────────

export interface IntegritySettings {
  enabled: boolean;
  cron: string;
  roots: string[];
  notify: boolean;
  accept_edits: boolean;
  max_gb_per_run: number;
  throttle_mb_s: number;
  audio_only: boolean;
  embedded: boolean;
  last_run: { at: number; status: string; corrupt: number; missing: number; moved: number; new: number; verified: number; edited: number } | null;
}

export interface IntegrityRun {
  id: string;
  root: string;
  trigger: string;
  started: number;
  finished: number | null;
  status: string;
  walked: number | null;
  hashed: number | null;
  bytes: number | null;
  new: number | null;
  verified: number | null;
  edited: number | null;
  corrupt: number | null;
  missing: number | null;
  moved: number | null;
  error: string | null;
}

export interface IntegrityJob {
  id: string;
  status: "running" | "done" | "stopped" | "failed";
  phase: string;
  current: string;
  stats: Record<string, number>;
  results: (IntegrityRun & { pending?: number })[];
}

export interface IntegritySummary {
  settings: IntegritySettings;
  next_run: string | null;
  files: number;
  bytes: number;
  oldest_check: number | null;
  states: Record<string, number>;
  roots: { root: string; files: number; bytes: number; oldest_check: number | null }[];
  runs: IntegrityRun[];
  open: Record<string, number>;
  running: IntegrityJob | null;
  scheduler_enabled: boolean;
}

export interface IntegrityProblem {
  id: number;
  path: string;
  kind: "corrupt" | "missing" | "changed" | "unreadable" | "moved" | "edited";
  detail: string;
  at: number;
}

export const fetchIntegrity = () => getJson<IntegritySummary>("/integrity");
export const saveIntegritySettings = (patch: Partial<IntegritySettings>) => putJson<IntegritySummary>("/integrity/settings", patch);
export const runIntegrity = (paths?: string[]) => postJson<IntegrityJob>("/integrity/run", paths?.length ? { paths } : {});
export const fetchIntegrityJob = (id: string) => getJson<IntegrityJob>(`/integrity/jobs/${encodeURIComponent(id)}`);
export const cancelIntegrity = (id: string) => postJson<IntegrityJob>(`/integrity/jobs/${encodeURIComponent(id)}/cancel`, {});
export const fetchIntegrityProblems = () => getJson<{ problems: IntegrityProblem[] }>("/integrity/problems");
export const resolveIntegrity = (paths: string[], action: "accept" | "forget" | "dismiss") =>
  postJson<{ done: number; failed: { path: string; error: string }[] }>("/integrity/resolve", { paths, action });
export const verifyChecksumFile = (path: string) =>
  postJson<{ file: string; algo: string; counts: { ok: number; mismatch: number; missing: number }; problems: { name: string; status: string }[] }>(
    "/integrity/verify-file",
    { path },
  );
export function downloadManifest(root: string, algo: "sha256" | "md5" | "sfv") {
  const base = root.split(/[\\/]/).filter(Boolean).pop() || "library";
  return downloadAuthenticated("/integrity/manifest", `${base}.${algo}`, { root, algo });
}
