/** Talks to the restoration worker, falling back to the main thread where workers are missing. */
import { analyzeAudio, runRepairs, spectrogramImage, toneCurve } from "./restore";
import type { HealthReport, RepairReport, RepairStep, SpectrogramImage } from "./restore";

type Audio = { channels: Float32Array[]; rate: number };
export type RestoreRequest =
  | ({ type: "run"; steps: RepairStep[] } & Audio)
  | ({ type: "analyze" } & Audio)
  | ({ type: "curve" } & Audio)
  | ({ type: "image"; start: number; end: number; columns: number; rows: number } & Audio);

type Reply = { ok: boolean; error?: string; progress?: number; label?: string; channels?: Float32Array[]; report?: RepairReport; health?: HealthReport; image?: SpectrogramImage; curve?: number[] };

const LIMIT = 10 * 60_000;

function call(q: RestoreRequest, onProgress?: (done: number, label: string) => void, signal?: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./restoreWorker.ts", import.meta.url), { type: "module" });
    } catch {
      try {
        resolve(local(q));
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
    worker.postMessage({ ...q, channels: q.channels.map((c) => c.slice()) });
  });
}

function local(q: RestoreRequest): Reply {
  if (q.type === "run") return { ok: true, ...runRepairs(q.channels, q.rate, q.steps) };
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
export const imageInWorker = async (audio: Audio, start: number, end: number, columns: number, rows: number) =>
  (await call({ type: "image", start, end, columns, rows, ...audio })).image!;
