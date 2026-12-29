import { deleteJson, downloadAuthenticated, getJson, postJson, putJson } from "./client";

const q = (params: Record<string, string | number | boolean | null | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
};

export interface UndoBatch {
  batch: string;
  kind: string;
  created: number;
  files: number;
  undone: boolean;
  label?: string;
}

// ── Album lookup ────────────────────────────────────────────────────────────

export interface LookupFolder {
  folder: string;
  album: string;
  artist: string;
  files: { path: string; name: string; tags: Record<string, string[]>; length: number | null }[];
}

export interface LookupResult {
  source: "musicbrainz" | "discogs";
  id: string;
  title: string;
  artist: string;
  date: string;
  country: string;
  tracks?: number;
  format?: string;
  label?: string;
  catno?: string;
  barcode?: string;
  score?: number;
  thumb?: string;
  recording?: string;
}

export interface LookupTrack {
  disc: number;
  discs?: number;
  number: number;
  total: number;
  title: string;
  artist: string;
  length: number | null;
}

export interface LookupRow {
  path: string;
  name: string;
  by: "number" | "title" | "you" | "none";
  score: number;
  length_gap?: number;
  track: LookupTrack | null;
  changes: Record<string, { from: string[]; to: string[] }>;
}

export interface LookupPlan {
  release: { source: string; id: string; album: string; albumartist: string; date: string; label?: string; catalognumber?: string; cover: string | null };
  tracks: LookupTrack[];
  rows: LookupRow[];
  unmatched_tracks: LookupTrack[];
  cover: string;
  fields: string[];
}

export interface LookupOptions {
  folder: string;
  source: string;
  release_id: string;
  cover: "embed" | "file" | "both" | "none";
  keep_existing: boolean;
  fields?: string[];
  pairs?: Record<string, number>;
  skip_paths?: string[];
}

export const fetchLookupSettings = () => getJson<{ discogs: boolean; discogs_from_env: boolean }>("/tag-lookup/settings");
export const saveLookupSettings = (discogs_token: string) => putJson<{ discogs: boolean }>("/tag-lookup/settings", { discogs_token });
export const describeLookupFolder = (folder: string) => getJson<LookupFolder>(`/tag-lookup/folder${q({ folder })}`);
export const searchReleases = (body: { artist?: string; album?: string; barcode?: string; catno?: string; sources: string[]; fingerprint_path?: string }) =>
  postJson<{ results: LookupResult[]; errors: Record<string, string> }>("/tag-lookup/search", body);
export const planLookup = (body: LookupOptions) => postJson<LookupPlan>("/tag-lookup/plan", body);
export const applyLookup = (body: LookupOptions) =>
  postJson<{ batch: string | null; written: number; failed: { path: string; error: string }[]; cover_file: string | null; cover_error: string | null }>(
    "/tag-lookup/apply",
    { ...body, confirm_live: true },
  );
export const fetchLookupBatches = () => getJson<{ batches: UndoBatch[] }>("/tag-lookup/batches");
export const undoLookupBatch = (batch: string) =>
  postJson<{ restored: number; conflicts: { path: string; error: string }[] }>(`/tag-lookup/batches/${encodeURIComponent(batch)}/undo`, { confirm_live: true });

// ── Rename by tags ──────────────────────────────────────────────────────────

export interface RenameRow {
  path: string;
  target: string;
  status: "ok" | "same" | "missing" | "collision" | "exists";
  missing?: string[];
  note?: string;
}

export interface RenameOptions {
  paths: string[];
  template: string;
  destination?: string;
  recursive?: boolean;
  analyse?: boolean;
  spaces?: " " | "_" | "-" | "";
  case?: "keep" | "lower" | "title";
  skip_paths?: string[];
}

export const fetchRenamePresets = () => getJson<{ presets: { label: string; template: string }[]; fields: string[] }>("/tag-rename/presets");
export const planRename = (body: RenameOptions) =>
  postJson<{ template: string; rows: RenameRow[]; summary: Record<string, number>; total: number; needs_analysis: boolean }>("/tag-rename/plan", body);
export const applyRename = (body: RenameOptions) =>
  postJson<{ batch: string | null; moved: number; failed: { path: string; error: string }[] }>("/tag-rename/apply", { ...body, confirm_live: true });
export const fetchRenameBatches = () => getJson<{ batches: UndoBatch[] }>("/tag-rename/batches");
export const undoRenameBatch = (batch: string) =>
  postJson<{ restored: number; conflicts: { path: string; error: string }[] }>(`/tag-rename/batches/${encodeURIComponent(batch)}/undo`, { confirm_live: true });

// ── Music analysis ──────────────────────────────────────────────────────────

export interface MusicAnalysis {
  path: string;
  duration_s: number;
  analysed_s?: number;
  error?: string;
  tempo: { bpm: number | null; confidence: number; estimated?: number; bars?: number; source?: string; note?: string };
  key: { key: string | null; mode?: string; camelot?: string; confidence?: number; alternative?: string | null; note?: string };
  kind: { kind: "loop" | "one-shot" | "phrase" | "track" | null; confidence?: number; why?: string };
  beats?: number[];
  chords?: { start: number; end: number; chord: string }[];
  sections?: { start: number; end: number; label: string }[];
  presence?: Record<string, number>;
  presence_source?: "spectrum" | "stems" | "extension";
  description?: { energy: number; brightness: number; danceability: number; onsets_per_s: number; mood: string[] };
  genre?: { label: string; score: number }[];
}

export interface AnalysisJob {
  id: string;
  state: "running" | "done" | "cancelled";
  total: number;
  done: number;
  failed: number;
  tagged: number;
  errors: { path: string; error: string }[];
}

export const analyseFile = (path: string, refresh = false) => getJson<MusicAnalysis>(`/music-analysis/file${q({ path, refresh: refresh || undefined })}`);
export const startAnalysis = (paths: string[], write_tags: boolean) =>
  postJson<AnalysisJob>("/music-analysis/jobs", { paths, write_tags, ...(write_tags ? { confirm_live: true } : {}) });
export const fetchAnalysisJob = (id: string) => getJson<AnalysisJob>(`/music-analysis/jobs/${encodeURIComponent(id)}`);
export const cancelAnalysisJob = (id: string) => postJson<{ cancelled: boolean }>(`/music-analysis/jobs/${encodeURIComponent(id)}/cancel`, {});

// ── CUE sheets ──────────────────────────────────────────────────────────────

export interface CueSheet {
  sheet: string;
  image?: string;
  tracks?: number;
  title?: string;
  embedded?: boolean;
  error?: string;
}

export interface CueInfo {
  sheet: string;
  image: string;
  duration_s: number;
  sample_rate: number;
  channels: number;
  album: { title: string; performer: string; date: string; genre: string; catalog: string; disc: string };
  tracks: { number: number; title: string; performer: string; start: number; end: number; length: number; gap: number; hidden?: boolean }[];
}

export type CueGaps = "append" | "prepend" | "drop";

export const findCueSheets = (folder: string) => getJson<{ sheets: CueSheet[] }>(`/cue/find${q({ folder })}`);
export const inspectCue = (path: string, gaps: CueGaps) => getJson<CueInfo>(`/cue/inspect${q({ path, gaps })}`);
export const splitCue = (body: { path: string; format: "flac" | "wav"; gaps: CueGaps; out_dir?: string; name_template?: string }) =>
  postJson<{ batch: string; written: string[]; tracks: number; out_dir: string }>("/cue/split", { ...body, confirm_live: true });
export const fetchCueBatches = () => getJson<{ batches: UndoBatch[] }>("/cue/batches");
export const undoCueBatch = (batch: string) => postJson<{ removed: number }>(`/cue/batches/${encodeURIComponent(batch)}/undo`, { confirm_live: true });

// ── Sample packs ────────────────────────────────────────────────────────────

export interface PackRow {
  folder: string;
  name: string;
  files: number;
  bytes: number;
  newest: number;
  licence: string;
  licence_source: "saved" | "detected" | null;
  store: string;
  vendor: string;
  attribution: string;
  restrictions: string;
  order_ref: string;
  purchased: string;
  price: string;
  notes: string;
  licence_files: string[];
  evidence: string;
  detected_note: string;
  usage?: { projects: number; by_path: number; by_name_only: number; used_files: number; last_used: string; names: string[] };
}

export interface PackOverview {
  root: string;
  packs: PackRow[];
  flags: { unknown_licence: number; no_commercial_use: number; credit_required: number; unused: number };
  licences: Record<string, string>;
  projects_indexed: boolean;
  project_count: number;
}

export const fetchPacks = (root: string, depth: number) => getJson<PackOverview>(`/packs${q({ root, depth })}`);
export const savePack = (folder: string, patch: Partial<PackRow>) => putJson<PackRow>("/packs/record", { folder, ...patch });
export const redetectPack = (folder: string) => postJson<Record<string, unknown>>("/packs/detect", { folder });
export const downloadPacks = (root: string, depth: number) => downloadAuthenticated("/packs/export", "sample-packs.csv", { root, depth: String(depth) });
export const moveUnusedPacks = (folders: string[], holding?: string) =>
  postJson<{ batch: string | null; moved: number; skipped: { path: string; error: string }[] }>("/packs/move-unused", { folders, holding, confirm_live: true });
export const fetchPackBatches = () => getJson<{ batches: UndoBatch[] }>("/packs/batches");
export const undoPackBatch = (batch: string) =>
  postJson<{ restored: number; conflicts: { path: string; error: string }[] }>(`/packs/batches/${encodeURIComponent(batch)}/undo`, { confirm_live: true });

// ── Notes and markers ───────────────────────────────────────────────────────

export interface Marker {
  id?: string;
  start: number;
  end: number | null;
  label: string;
  color?: string;
  note?: string;
  source?: string;
}

export interface FileNotes {
  path: string;
  text: string;
  updated_at: number | null;
  markers: Marker[];
  file_markers: Marker[];
}

export const fetchNotes = (path: string) => getJson<FileNotes>(`/library/notes${q({ path })}`);
export const saveNote = (path: string, text: string) => putJson<FileNotes>("/library/notes", { path, text });
export const saveMarker = (path: string, marker: Marker) => postJson<Marker>("/library/markers", { path, ...marker });
export const deleteMarker = (path: string, id: string) => deleteJson<{ deleted: boolean }>(`/library/markers/${encodeURIComponent(id)}${q({ path })}`);
export const importMarkers = (path: string, source: "file" | "audacity", text?: string) =>
  postJson<{ added: number; found: number }>("/library/markers/import", { path, source, text });
export const downloadMarkers = (path: string, format: "csv" | "audacity" | "reaper" | "cue") => {
  const stem = (path.split(/[\\/]/).pop() || "markers").replace(/\.[^.]+$/, "");
  const ext = format === "audacity" ? "txt" : format === "cue" ? "cue" : "csv";
  return downloadAuthenticated("/library/markers/export", `${stem} markers.${ext}`, { path, format });
};
export const searchNotes = (text: string) =>
  getJson<{ results: { path: string; kind: "note" | "marker"; text: string; start?: number }[] }>(`/library/notes/search${q({ q: text })}`);

// ── MIDI and presets ────────────────────────────────────────────────────────

export interface MidiRow {
  path: string;
  name: string;
  error?: string;
  bpm?: number | null;
  bpm_source?: string | null;
  time_signature?: string;
  bars?: number;
  seconds?: number;
  notes?: number;
  kind?: "drums" | "chords" | "melody" | "bass" | "empty";
  key?: string | null;
  key_source?: string | null;
  channels?: number[];
  tracks?: number;
  track_names?: string[];
  instruments?: string[];
  pitch_low?: number | null;
  pitch_high?: number | null;
}

export interface MidiNotes {
  notes: { t: number; d: number; p: number; v: number; c: number }[];
  truncated: boolean;
}

export const indexMidi = (root: string) => postJson<{ files: number; updated: number; removed: number; failed: number }>("/midi-library/index", { root });
export const searchMidi = (params: { root: string; q?: string; kind?: string; key?: string; bpm_min?: number; bpm_max?: number; bars?: number }) =>
  getJson<{ total: number; rows: MidiRow[]; facets: Record<string, Record<string, number>>; indexed: number }>(`/midi-library${q(params)}`);
export const midiFile = (path: string) => getJson<MidiRow & MidiNotes>(`/midi-library/file${q({ path })}`);

export interface PresetRow {
  path: string;
  name: string;
  format: string;
  ext: string;
  plugin: string;
  plugin_from?: string;
  plugin_id?: string;
  vendor?: string;
  author?: string;
  category?: string;
  tags?: string[] | string;
  comment?: string;
  bank?: string;
  error?: string;
}

export const indexPresets = (root: string) => postJson<{ presets: number; updated: number; removed: number }>("/preset-library/index", { root });
export const browsePresets = (params: { root: string; plugin?: string; q?: string; format?: string }) =>
  getJson<{ plugins: { plugin: string; presets: number; formats: string[]; vendor: string }[]; total: number; rows: PresetRow[]; indexed: number }>(
    `/preset-library${q(params)}`,
  );

// ── UCS batch editor ────────────────────────────────────────────────────────

export interface UcsRow {
  path: string;
  name: string;
  cat_id: string;
  fx_name: string;
  creator_id: string;
  source_id: string;
  user_data: string;
  description?: string;
  keywords?: string;
  designer?: string;
  library?: string;
  microphone?: string;
  location?: string;
  from: string;
  suggestions?: { cat_id: string; score: number; label: string }[];
}

export const readUcs = (paths: string[], root?: string) =>
  postJson<{ rows: UcsRow[]; categories_loaded: number }>("/ucs/read", { paths, suggest: true, root });
export const importUcsCategories = (csv: string) => putJson<{ categories: number }>("/ucs/categories", { csv });

// ── Listening, offsite copies, updates ──────────────────────────────────────

export interface ScrobbleStatus {
  services: Record<string, { user?: string; connected?: number }>;
  pending_lastfm: boolean;
  queued: Record<string, { count: number; last_error: string }>;
  encryption: boolean;
}

export const fetchScrobble = () => getJson<ScrobbleStatus>("/scrobble");
export const connectListenBrainz = (token: string) => putJson<ScrobbleStatus>("/scrobble/listenbrainz", { token });
export const startLastfm = (api_key: string, api_secret: string) => postJson<{ approve_url: string }>("/scrobble/lastfm/start", { api_key, api_secret });
export const finishLastfm = () => postJson<ScrobbleStatus>("/scrobble/lastfm/finish", {});
export const disconnectScrobble = (service: string) => deleteJson<ScrobbleStatus>(`/scrobble/${encodeURIComponent(service)}`);
export const flushScrobbles = () => postJson<Record<string, { sent?: number; queued?: number; error?: string }>>("/scrobble/flush", {});
export const fetchPlays = (order: "recent" | "most") => getJson<{ plays: { path: string; count: number; last_played: number }[] }>(`/plays${q({ order })}`);

export interface OffsiteTarget {
  id: string;
  name: string;
  source: string;
  dest: string;
  mode: "copy" | "sync";
  check: "none" | "size" | "checksum" | "download";
  keep_deleted: boolean;
  bwlimit: string;
  excludes: string[];
  cron: string;
  enabled: boolean;
  notify: boolean;
  next_run?: string | null;
  last_run?: { state: string; finished: number | null };
}

export interface OffsiteJob {
  id: string;
  target: string;
  name: string;
  state: "running" | "checking" | "done" | "failed" | "cancelled";
  dry_run: boolean;
  progress: { bytes?: number; totalBytes?: number; transfers?: number; eta?: number | null };
  result?: { copied?: number; deleted?: number; errors?: string[]; differences?: string[]; check?: { ok: boolean; differences: string[]; kind: string } };
}

export interface OffsiteStatus {
  rclone: string | null;
  version: string | null;
  remotes: string[] | null;
  targets: OffsiteTarget[];
  runs: { name: string; state: string; trigger: string; started: number; finished: number | null; copied?: number; errors: string[]; check?: { ok: boolean } | null }[];
  running: OffsiteJob[];
}

export const fetchOffsite = () => getJson<OffsiteStatus>("/offsite");
export const saveOffsiteTarget = (target: Partial<OffsiteTarget>) => putJson<OffsiteTarget>("/offsite/targets", target);
export const deleteOffsiteTarget = (id: string) => deleteJson<{ deleted: boolean }>(`/offsite/targets/${encodeURIComponent(id)}`);
export const runOffsite = (id: string, dry_run: boolean) =>
  postJson<OffsiteJob>(`/offsite/targets/${encodeURIComponent(id)}/run`, dry_run ? { dry_run } : { dry_run, confirm_live: true });
export const fetchOffsiteJob = (id: string) => getJson<OffsiteJob>(`/offsite/jobs/${encodeURIComponent(id)}`);
export const cancelOffsite = (id: string) => postJson<{ cancelled: boolean }>(`/offsite/jobs/${encodeURIComponent(id)}/cancel`, {});

export interface UpdateSource {
  kind: "github" | "page" | "feed" | "manual";
  ref?: string;
  pattern?: string;
  version?: string;
  prerelease?: boolean;
}

export interface ProductUpdateRow {
  key: string;
  vendor: string;
  product: string;
  version: string;
  formats: string[];
  source: UpdateSource | null;
  suggestion: UpdateSource | null;
  result: { status: "update" | "current" | "unknown" | "error"; version?: string; url?: string | null; error?: string; checked_at: number } | null;
}

export const fetchProductUpdates = () =>
  getJson<{ products: ProductUpdateRow[]; enabled: boolean; cron: string; next_check: string | null; checked_at: number | null; updates: number }>("/product-updates");
export const saveUpdateSource = (key: string, source: UpdateSource | null) => putJson<UpdateSource>("/product-updates/source", { key, source });
export const saveUpdateSchedule = (enabled: boolean, cron: string) => putJson<{ enabled: boolean; cron: string }>("/product-updates/schedule", { enabled, cron });
export const checkProductUpdates = (keys?: string[]) => postJson<{ checked: number; updates: number }>("/product-updates/check", keys ? { keys } : {});
