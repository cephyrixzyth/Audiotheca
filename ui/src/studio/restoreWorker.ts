/// <reference lib="webworker" />
/** Runs restoration, the health check and spectrogram pictures off the main thread. */
import { analyzeAudio, runRepairs, spectrogramImage, toneCurve } from "./restore";
import type { RestoreRequest } from "./restoreClient";

const post = (data: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(data, transfer);

self.onmessage = (e: MessageEvent<RestoreRequest>) => {
  const q = e.data;
  try {
    if (q.type === "run") {
      const r = runRepairs(q.channels, q.rate, q.steps, (done, label) => post({ progress: done, label }));
      post({ ok: true, channels: r.channels, report: r.report }, r.channels.map((c) => c.buffer));
    } else if (q.type === "analyze") post({ ok: true, health: analyzeAudio(q.channels, q.rate) });
    else if (q.type === "image") {
      const img = spectrogramImage(q.channels, q.rate, q.start, q.end, q.columns, q.rows);
      post({ ok: true, image: img }, [img.db.buffer]);
    } else post({ ok: true, curve: toneCurve(q.channels, q.rate) });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
