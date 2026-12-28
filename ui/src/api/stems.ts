import { getJson, postJson } from "./http";

export interface StemMode {
  id: "two" | "four" | "six";
  label: string;
  stems: string[];
}

export interface StemStatus {
  available: boolean;
  engine: string | null;
  modes: StemMode[];
  install: { summary: string; command: string; notes: string[] } | null;
}

export interface StemJob {
  id: string;
  source: string;
  out_dir: string;
  mode: StemMode["id"];
  status: "running" | "done" | "failed";
  stems: string[];
  error: string | null;
}

export const fetchStemStatus = () => getJson<StemStatus>("/stems/status");
export const startStemSeparation = (path: string, mode: StemMode["id"]) =>
  postJson<StemJob>("/stems/separate", { path, mode });
export const fetchStemJob = (id: string) => getJson<StemJob>(`/stems/jobs/${encodeURIComponent(id)}`);

/** Stems already separated for a library song. */
export const fetchExistingStems = (path: string) =>
  getJson<{ path: string; stems: { name: string; path: string }[] }>(`/stems/existing?path=${encodeURIComponent(path)}`);
