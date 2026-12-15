import { getJson, postJson } from "./http";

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
