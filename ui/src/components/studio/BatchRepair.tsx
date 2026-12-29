/**
 * Runs the current repair chain over every audio file in a library folder
 * and saves the results as new files in a folder of their own. Originals
 * are never changed or overwritten.
 */
import { useRef, useState } from "react";
import { browseDirectory, mediaStreamUrl, saveStudioBounce } from "../../api/client";
import { encodeWav } from "../../studio/encode";
import { batchSteps, REPAIRS } from "../../studio/restore";
import type { RepairStep } from "../../studio/restore";
import { repairInWorker } from "../../studio/restoreClient";
import { Button } from "../../ui";

import { t } from "../../i18n";
const AUDIO = /\.(wav|wave|bwf|aif|aiff|aifc|mp3|flac|ogg|oga|m4a|aac|opus|caf)$/i;
const MAX_FILES = 2000;

type Row = { path: string; name: string; state: "waiting" | "working" | "done" | "failed" | "skipped"; note?: string };

const join = (folder: string, name: string) => {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return folder.replace(/[\\/]+$/, "") + sep + name;
};
const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

/** The rate the file was recorded at, read from a WAV or FLAC header, so it is decoded without resampling. */
export function nativeRate(bytes: ArrayBuffer): number {
  const v = new DataView(bytes);
  const tag = (at: number, len: number) => String.fromCharCode(...new Uint8Array(bytes, at, Math.min(len, Math.max(0, bytes.byteLength - at))));
  if (bytes.byteLength > 44 && tag(0, 4) === "RIFF" && tag(8, 4) === "WAVE") {
    let at = 12;
    while (at + 8 <= bytes.byteLength) {
      const id = tag(at, 4), size = v.getUint32(at + 4, true);
      if (id === "fmt " && at + 16 <= bytes.byteLength) return v.getUint32(at + 12, true);
      at += 8 + size + (size % 2);
    }
  }
  if (bytes.byteLength > 26 && tag(0, 4) === "fLaC") {
    // STREAMINFO: the rate is the top 20 bits after min/max block and frame sizes.
    return (v.getUint8(18) << 12) | (v.getUint8(19) << 4) | (v.getUint8(20) >> 4);
  }
  return 48000;
}

async function listAudio(folder: string, deep: boolean, signal: AbortSignal) {
  const found: string[] = [];
  const queue = [folder];
  while (queue.length && found.length < MAX_FILES) {
    const dir = queue.shift()!;
    let cursor = "";
    do {
      if (signal.aborted) return found;
      const page = await browseDirectory(dir, cursor);
      for (const e of page.entries) {
        if (e.is_dir) {
          if (deep && !/(^|[\\/])Restored$/.test(e.path)) queue.push(e.path);
        } else if (AUDIO.test(e.name)) found.push(e.path);
      }
      cursor = page.next_cursor ?? "";
    } while (cursor && found.length < MAX_FILES);
  }
  return found.slice(0, MAX_FILES);
}

export function BatchRepair({ steps, folderHint }: { steps: RepairStep[]; folderHint: string }) {
  const [folder, setFolder] = useState(folderHint);
  const [deep, setDeep] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState("");
  const [running, setRunning] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const usable = batchSteps(steps);
  const clipOnly = steps.filter((s) => s.on && (s.kind === "spectral" || s.kind === "redraw"));
  const dropped = clipOnly.length;

  async function run() {
    const root = folder.trim();
    if (!root || !usable.length) return;
    const ctl = new AbortController();
    stop.current = ctl;
    setRunning(true);
    setStatus("Looking for audio files…");
    const outFolder = join(root, "Restored");
    try {
      const files = await listAudio(root, deep, ctl.signal);
      const list: Row[] = files.map((path) => ({ path, name: baseName(path), state: "waiting" }));
      setRows(list);
      if (!files.length) {
        setStatus("No audio files in that folder.");
        return;
      }
      let done = 0, failed = 0;
      for (const [i, row] of list.entries()) {
        if (ctl.signal.aborted) break;
        const mark = (patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        mark({ state: "working" });
        try {
          const response = await fetch(await mediaStreamUrl(row.path), { credentials: "include", signal: ctl.signal });
          if (!response.ok) throw new Error("HTTP " + response.status);
          const bytes = await response.arrayBuffer();
          const rate = nativeRate(bytes);
          const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
          const channels = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c));
          const out = await repairInWorker({ channels, rate: audio.sampleRate }, usable, (p, label) =>
            setStatus(`File ${i + 1} of ${list.length}: ${label} (${Math.round(p * 100)}%)`), ctl.signal);
          const stem = row.name.replace(/\.[^.]+$/, "");
          const blob = encodeWav(out.channels, audio.sampleRate, 24);
          const saved = await saveStudioBounce(blob, `${stem} (restored).wav`, outFolder);
          mark({ state: "done", note: saved.name });
          done++;
        } catch (e) {
          if (ctl.signal.aborted) {
            mark({ state: "skipped", note: "Stopped" });
            break;
          }
          mark({ state: "failed", note: e instanceof Error ? e.message : String(e) });
          failed++;
        }
      }
      setStatus(`${ctl.signal.aborted ? "Stopped. " : ""}Restored ${done} of ${list.length} files into ${outFolder}${failed ? `; ${failed} failed` : ""}.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      stop.current = null;
    }
  }

  return (
    <details className="daw-batch">
      <summary>{t("Batch: run this chain over a library folder")}</summary>
      <p className="daw-hint">
        {t("Every audio file in the folder goes through the chain above and is saved as a new 24-bit WAV in a \"Restored\" folder inside it. The originals are never changed.")}
      </p>
      <div className="daw-restore-actions">
        <label className="daw-param daw-batch-folder">
          <span>{t("Library folder")}</span>
          <input type="text" aria-label={t("Library folder to restore")} value={folder} placeholder="/music/transfers" disabled={running} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <label className="daw-check">
          <input type="checkbox" checked={deep} disabled={running} onChange={(e) => setDeep(e.target.checked)} />
          {t("Include subfolders")}
        </label>
        {running ? (
          <Button size="sm" onClick={() => stop.current?.abort()}>{t("Stop")}</Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!folder.trim() || !usable.length} onClick={() => void run()}>
            {t("Restore every file")}
          </Button>
        )}
      </div>
      {dropped > 0 && (
        <small className="daw-hint">
          {dropped} {dropped === 1 ? t("module works") : t("modules work")}{" "}{t("on one clip only (")}{[...new Set(clipOnly.map((s) => REPAIRS[s.kind].label))].join(", ")}{t(") and")}{" "}{dropped === 1 ? "is" : "are"}{" "}{t("left out of the batch.")}
        </small>
      )}
      {status && <small role="status">{status}</small>}
      {rows.length > 0 && (
        <ol className="daw-batch-list" aria-label={t("Batch files")}>
          {rows.slice(0, 400).map((r) => (
            <li key={r.path} className={"is-" + r.state}>
              <span>{r.name}</span> <small>{r.state === "waiting" ? "" : r.state === "working" ? t("working…") : r.note ?? r.state}</small>
            </li>
          ))}
          {rows.length > 400 && <li className="daw-hint">{t("…and")}{" "}{rows.length - 400} more</li>}
        </ol>
      )}
    </details>
  );
}
