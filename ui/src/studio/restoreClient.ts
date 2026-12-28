/** Talks to the restoration worker, falling back to the main thread where workers are missing. */
import { analyzeAudio, needsVoiceModel, noiseCurve, runRepairs, spectrogramImage, toneCurve } from "./restore";
import { loadVoiceModel } from "./restoreModels";
import { estimateDecay, measureOffset } from "./restoreTools";
import type { HealthReport, RepairReport, RepairStep, SpectrogramImage } from "./restore";

type Audio = { channels: Float32Array[]; rate: number };
export type RestoreRequest =
  | ({ type: "run"; steps: RepairStep[] } & Audio)
  | ({ type: "analyze" } & Audio)
  | ({ type: "curve" } & Audio)
  | ({ type: "reference" } & Audio)
  | ({ type: "offset"; reference: Float32Array[] } & Audio)
  | ({ type: "image"; start: number; end: number; columns: number; rows: number } & Audio);

type Reply = { ok: boolean; error?: string; progress?: number; label?: string; channels?: Float32Array[]; report?: RepairReport; health?: HealthReport; image?: SpectrogramImage; curve?: number[]; noise?: number[]; t60?: number; offset?: { ms: number; inverted: boolean; corr: number } };

const LIMIT = 10 * 60_000;

function call(q: RestoreRequest, onProgress?: (done: number, label: string) => void, signal?: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./restoreWorker.ts", import.meta.url), { type: "module" });
    } catch {
      try {
        local(q).then(resolve, reject);
      } catch (err) {
        reject(err);
      }
      return;
    }
    const done = () => {
      clearTimeout(timer);
      worker.terminate();
      signal?.removeEventListener("abort", stop);
    };
    const stop = () => {
      done();
      reject(new DOMException("Stopped.", "AbortError"));
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("Restoration took longer than ten minutes and was stopped. Try a shorter clip."));
    }, LIMIT);
    signal?.addEventListener("abort", stop);
    worker.onmessage = (e: MessageEvent<Reply>) => {
      if (e.data.progress !== undefined && e.data.ok === undefined) {
        onProgress?.(e.data.progress, e.data.label ?? "");
        return;
      }
      done();
      if (e.data.ok) resolve(e.data);
      else reject(new Error(e.data.error ?? "Restoration failed."));
    };
    worker.onerror = (e) => {
      done();
      reject(new Error(e.message || "Restoration failed."));
    };
    // Copies, so the clip's own audio is never moved into the worker.
    worker.postMessage({ ...q, channels: q.channels.map((c) => c.slice()), ...(q.type === "offset" ? { reference: q.reference.map((c) => c.slice()) } : {}) });
  });
}

async function local(q: RestoreRequest): Promise<Reply> {
  if (q.type === "run") return { ok: true, ...runRepairs(q.channels, q.rate, q.steps, undefined, { voice: needsVoiceModel(q.steps) ? await loadVoiceModel() : undefined }) };
  if (q.type === "reference") return { ok: true, curve: toneCurve(q.channels, q.rate), noise: noiseCurve(q.channels, q.rate), t60: estimateDecay(q.channels, q.rate) };
  if (q.type === "offset") return { ok: true, offset: measureOffset(q.channels[0], q.reference[0], q.rate) };
  if (q.type === "analyze") return { ok: true, health: analyzeAudio(q.channels, q.rate) };
  if (q.type === "image") return { ok: true, image: spectrogramImage(q.channels, q.rate, q.start, q.end, q.columns, q.rows) };
  return { ok: true, curve: toneCurve(q.channels, q.rate) };
}

export async function repairInWorker(audio: Audio, steps: RepairStep[], onProgress?: (done: number, label: string) => void, signal?: AbortSignal) {
  const r = await call({ type: "run", steps, ...audio }, onProgress, signal);
  return { channels: r.channels!, report: r.report ?? [] };
}
export const analyzeInWorker = async (audio: Audio) => (await call({ type: "analyze", ...audio })).health!;
export const curveInWorker = async (audio: Audio) => (await call({ type: "curve", ...audio })).curve!;
/** Everything the chain can match to another clip: its tone, its noise floor and its room's decay. */
export async function referenceInWorker(audio: Audio) {
  const r = await call({ type: "reference", ...audio });
  return { curve: r.curve!, noise: r.noise!, t60: r.t60 ?? 0 };
}
/** How far `audio` sits behind `reference` (ms) and whether it is upside down. */
export const offsetInWorker = async (audio: Audio, reference: Float32Array[]) => (await call({ type: "offset", reference, ...audio })).offset!;
export const imageInWorker = async (audio: Audio, start: number, end: number, columns: number, rows: number) =>
  (await call({ type: "image", start, end, columns, rows, ...audio })).image!;
