import { downloadAuthenticated, getJson, postJson } from "./http";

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
