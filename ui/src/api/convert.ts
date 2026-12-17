import { getJson, postJson } from "./http";

export type ConvertFormat = "wav" | "aiff" | "flac" | "mp3" | "ogg";

export interface ConvertStatus {
  available: boolean;
  formats: { id: ConvertFormat; label: string; ext: string; depths?: number[]; bitrates?: number[] }[];
  sample_rates: number[];
  channels: ("keep" | "mono" | "stereo")[];
  install: { summary: string; notes: string[] } | null;
}

export interface ConvertOptions {
  format: ConvertFormat;
  sample_rate: number;
  channels: "keep" | "mono" | "stereo";
  normalize: boolean;
  bit_depth?: number;
  bitrate?: number;
}

export interface ConvertResult {
  source: string;
  target: string;
  ok: boolean;
  error?: string;
}

export interface ConvertJob {
  id: string;
  status: "running" | "done" | "stopped";
  total: number;
  done: number;
  results: ConvertResult[];
  options: ConvertOptions;
}

export const fetchConvertStatus = () => getJson<ConvertStatus>("/convert/status");
export const previewConvert = (paths: string[], options: ConvertOptions) =>
  postJson<{ dry_run: true; options: ConvertOptions; plan: { source: string; target: string }[]; skipped: number }>("/convert", {
    paths,
    ...options,
    dry_run: true,
  });
export const startConvert = (paths: string[], options: ConvertOptions) =>
  postJson<{ dry_run: false; job: ConvertJob }>("/convert", { paths, ...options, dry_run: false });
export const fetchConvertJob = (id: string) => getJson<ConvertJob>(`/convert/jobs/${encodeURIComponent(id)}`);
export const cancelConvert = (id: string) => postJson<ConvertJob>(`/convert/jobs/${encodeURIComponent(id)}/cancel`, {});
