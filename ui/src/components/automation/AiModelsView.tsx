import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import { deleteJson, getJson, postJson, putJson } from "../../api/http";
import { WorkIssue, WorkScope } from "../ReviewWorkbench";

interface AiModel {
  id: string;
  family: "demucs" | "whisper" | "faster-whisper";
  name: string;
  label: string;
  size_mb: number;
  use: string;
  note: string;
  downloaded: boolean;
  disk_bytes: number;
  job: { state: "running" | "done" | "error"; error: string } | null;
}

interface AiOverview {
  families: Record<string, { label: string; installed: boolean; version: string | null; install: string; cache: string }>;
  packages: Record<string, string | null>;
  models: AiModel[];
  gpu: { torch: boolean; version?: string; cuda: boolean; mps: boolean; devices: Array<{ name: string; memory_mb: number }>; error?: string };
  settings: { demucs_model: string; device: string; whisper_model: string };
  free_bytes: Record<string, number | null>;
  python: string;
}

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Local AI models: packages, GPU, cached weights, downloads and defaults. */
export function AiModelsView() {
  const [data, setData] = useState<AiOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback((gpu = false) => {
    getJson<AiOverview>(`/ai-models${gpu ? "?refresh_gpu=true" : ""}`).then(setData).catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => reload(), [reload]);
  const busy = data?.models.some((m) => m.job?.state === "running");
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => reload(), 3000);
    return () => window.clearInterval(id);
  }, [busy, reload]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      reload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (!data) return error ? <WorkIssue message={error} /> : null;
  const gpu = data.gpu;
  const families = Object.entries(data.families);
  return (
    <section>
      <WorkScope
        title="AI models"
        detail="Stem separation and speech-to-text run on this computer. Each needs its Python package and model files, which are downloaded once and kept in the package's cache."
      >
        <Button onClick={() => reload(true)}>Check GPU again</Button>
      </WorkScope>
      {error && <WorkIssue message={error} />}

      <h3>This computer</h3>
      <ul className="count-muted">
        <li>Python {data.python}{gpu.torch ? ` · PyTorch ${gpu.version ?? ""}` : " · PyTorch not installed"}</li>
        <li>
          {gpu.cuda ? `GPU: ${gpu.devices.map((d) => `${d.name} (${Math.round(d.memory_mb / 1024)} GB)`).join(", ")}`
            : gpu.mps ? "GPU: Apple Metal" : "No GPU found; models run on the CPU (slower)."}
          {gpu.error ? ` (${gpu.error})` : ""}
        </li>
        {Object.entries(data.packages).filter(([, v]) => v).map(([k, v]) => <li key={k}>{k} {v}</li>)}
      </ul>

      <h3>Defaults</h3>
      <div className="toolbar">
        <label>Stem separation model{" "}
          <select value={data.settings.demucs_model} onChange={(e) => void act(() => putJson("/ai-models/settings", { demucs_model: e.target.value }))}>
            {data.models.filter((m) => m.family === "demucs" && m.name !== "htdemucs_6s").map((m) => <option key={m.id} value={m.name}>{m.label}</option>)}
          </select>
        </label>
        <label>Speech model{" "}
          <select value={data.settings.whisper_model} onChange={(e) => void act(() => putJson("/ai-models/settings", { whisper_model: e.target.value }))}>
            {[...new Set(data.models.filter((m) => m.family !== "demucs").map((m) => m.name))].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>Run on{" "}
          <select value={data.settings.device} onChange={(e) => void act(() => putJson("/ai-models/settings", { device: e.target.value }))}>
            <option value="auto">Best available</option>
            <option value="cpu">CPU</option>
            <option value="cuda" disabled={!gpu.cuda}>NVIDIA GPU</option>
            <option value="mps" disabled={!gpu.mps}>Apple GPU</option>
          </select>
        </label>
      </div>
      <p className="count-muted">Six-stem separation always uses the six-stem model.</p>

      {families.map(([key, fam]) => (
        <div key={key}>
          <h3>{fam.label} {fam.installed ? <span className="count-muted">{fam.version ?? "installed"}</span> : <span className="count-muted">not installed</span>}</h3>
          {!fam.installed && <p className="count-muted">Install it in Audiotheca's Python environment: <code>{fam.install}</code></p>}
          <table className="data-table">
            <thead><tr><th>Model</th><th>For</th><th>Download</th><th>On disk</th><th /></tr></thead>
            <tbody>
              {data.models.filter((m) => m.family === key).map((m) => (
                <tr key={m.id}>
                  <td>{m.label}<div className="count-muted">{m.note}</div></td>
                  <td>{m.use}</td>
                  <td>about {size(m.size_mb * 1e6)}</td>
                  <td>{m.downloaded ? size(m.disk_bytes) : "—"}</td>
                  <td className="u-nowrap">
                    {m.job?.state === "running" ? <span className="count-muted">Downloading…</span> : m.downloaded ? (
                      <Button size="sm" variant="danger" onClick={() => void act(() => deleteJson(`/ai-models/${encodeURIComponent(m.id)}`))}>Delete</Button>
                    ) : (
                      <Button size="sm" disabled={!fam.installed} onClick={() => void act(() => postJson(`/ai-models/${encodeURIComponent(m.id)}/download`, {}))}>Download</Button>
                    )}
                    {m.job?.state === "error" && <div className="error">{m.job.error}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="count-muted">Cache: <code>{fam.cache}</code>{data.free_bytes[key] != null ? ` · ${size(data.free_bytes[key]!)} free` : ""}</p>
        </div>
      ))}
    </section>
  );
}
