import { getJson, postJson, putJson } from "./http";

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
  truncated?: boolean;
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
