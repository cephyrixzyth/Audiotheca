/// <reference lib="webworker" />
/** Runs restoration, the health check and spectrogram pictures off the main thread. */
import { analyzeAudio, needsVoiceModel, noiseCurve, runRepairs, spectrogramImage, toneCurve } from "./restore";
import type { RestoreRequest } from "./restoreClient";
import { loadVoiceModel } from "./restoreModels";
import { estimateDecay, measureOffset } from "./restoreTools";

const post = (data: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(data, transfer);

self.onmessage = async (e: MessageEvent<RestoreRequest>) => {
  const q = e.data;
  try {
    if (q.type === "run") {
      if (needsVoiceModel(q.steps)) post({ progress: 0, label: "Loading the voice model" });
      const voice = needsVoiceModel(q.steps) ? await loadVoiceModel() : undefined;
      const r = runRepairs(q.channels, q.rate, q.steps, (done, label) => post({ progress: done, label }), { voice });
      post({ ok: true, channels: r.channels, report: r.report }, r.channels.map((c) => c.buffer));
    } else if (q.type === "analyze") post({ ok: true, health: analyzeAudio(q.channels, q.rate) });
    else if (q.type === "image") {
      const img = spectrogramImage(q.channels, q.rate, q.start, q.end, q.columns, q.rows);
      post({ ok: true, image: img }, [img.db.buffer]);
    } else if (q.type === "reference") post({ ok: true, curve: toneCurve(q.channels, q.rate), noise: noiseCurve(q.channels, q.rate), t60: estimateDecay(q.channels, q.rate) });
    else if (q.type === "offset") post({ ok: true, offset: measureOffset(q.channels[0], q.reference[0], q.rate) });
    else post({ ok: true, curve: toneCurve(q.channels, q.rate) });
  } catch (err) {
    post({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
