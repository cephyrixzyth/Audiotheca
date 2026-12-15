import { updateLibraryRoot } from "../platform";
import { getJson, postJson, putJson } from "./http";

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
