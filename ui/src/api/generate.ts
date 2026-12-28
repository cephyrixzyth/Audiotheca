import { fetchWithAuth, getJson, postJson, responseError } from "./http";

export type GenerateKind = "music" | "sfx" | "voice";

export interface GenerateStatus {
  generate: string | null;
  voice: string | null;
  kinds: { id: GenerateKind; label: string }[];
  max_seconds: number;
  help: { summary: string; notes: string[] } | null;
}

export interface GenerateJob {
  id: string;
  kind: GenerateKind;
  prompt: string;
  voice: string;
  seconds: number;
  status: "running" | "done" | "failed";
  path: string | null;
  error: string | null;
  engine: string;
}

export const fetchGenerateStatus = () => getJson<GenerateStatus>("/generate/status");
export const startGenerate = (kind: "music" | "sfx", prompt: string, seconds: number) =>
  postJson<GenerateJob>("/generate/start", { kind, prompt, seconds });
export const fetchGenerateJob = (id: string) => getJson<GenerateJob>(`/generate/jobs/${encodeURIComponent(id)}`);

/** Sends a WAV recording to be re-voiced; the result arrives as a job. */
export async function startVoiceConversion(wav: Blob, voice: string, name: string): Promise<GenerateJob> {
  const qs = new URLSearchParams({ voice, name });
  const res = await fetchWithAuth(`/generate/voice?${qs}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<GenerateJob>;
}
