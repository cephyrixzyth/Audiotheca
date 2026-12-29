import { deleteJson, fetchWithAuth, getJson, postJson, responseError } from "./http";
import type { Word } from "../studio/model";

export interface TranscriptStatus {
  available: boolean;
  engine: string | null;
  stored: number;
  install: { summary: string; command: string; notes: string[] } | null;
}

export interface TranscriptJob {
  id: string;
  status: "running" | "done" | "failed" | "cancelled";
  total: number;
  done: number;
  skipped: number;
  failed: { path: string; error: string }[];
  current: string | null;
  result: { words: Word[]; engine: string; language: string | null } | null;
  error: string | null;
}

export interface TranscriptRecord {
  path: string;
  words: Word[];
  engine: string | null;
  language: string | null;
  at: number;
}

export interface SpeechHit {
  path: string;
  time: number;
  end: number;
  before: string;
  match: string;
  after: string;
}

export const fetchTranscriptStatus = () => getJson<TranscriptStatus>("/transcripts/status");
export const startTranscripts = (paths: string[], language = "", redo = false) =>
  postJson<TranscriptJob>("/transcripts/start", { paths, language, redo });
export const fetchTranscriptJob = (id: string) => getJson<TranscriptJob>(`/transcripts/jobs/${encodeURIComponent(id)}`);
export const cancelTranscriptJob = (id: string) => postJson<{ ok: boolean }>(`/transcripts/jobs/${encodeURIComponent(id)}/cancel`, {});
export const fetchTranscript = (path: string) => getJson<TranscriptRecord>(`/transcripts/file?path=${encodeURIComponent(path)}`);
export const forgetTranscript = (path: string) => deleteJson<{ ok: boolean }>(`/transcripts/file?path=${encodeURIComponent(path)}`);
export const searchSpeech = (q: string, limit = 200) =>
  getJson<{ query: string; hits: SpeechHit[]; files: number; truncated?: boolean }>(`/transcripts/search?q=${encodeURIComponent(q)}&limit=${limit}`);

/** Sends audio that is not a library file (a Studio clip) to be transcribed. */
export async function transcribeAudio(wav: Blob, language = ""): Promise<TranscriptJob> {
  const res = await fetchWithAuth(`/transcripts/audio?language=${encodeURIComponent(language)}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<TranscriptJob>;
}

/** Polls a job until it ends. */
export async function waitForTranscript(job: TranscriptJob, progress?: (job: TranscriptJob) => void, signal?: { stop: boolean }): Promise<TranscriptJob> {
  let j = job;
  while (j.status === "running") {
    if (signal?.stop) return j;
    progress?.(j);
    await new Promise((r) => setTimeout(r, 1000));
    j = await fetchTranscriptJob(j.id);
  }
  progress?.(j);
  return j;
}
