import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { encodeWav } from "../../studio/encode";
import type { Transport } from "../../studio/engine";
import { makeLoopbackProbe, type LoopbackMeasurement } from "../../studio/loopback";
import { InputRecorder, recordingSupport } from "../../studio/recorder";
import { startOutputProbe } from "../../studio/speakerDiagnostics";
import type { SpeakerChannel } from "../../studio/speakerRouting";

import { t } from "../../i18n";
const RATES = [44100, 48000, 88200, 96000, 176400, 192000];

type Measurement = { name: string; channels: (LoopbackMeasurement | null)[]; sampleRate: number; adjustmentMs?: number };

function analyze(buffer: AudioBuffer): Promise<Measurement["channels"]> {
  const frames = Math.min(buffer.length, Math.round(buffer.sampleRate * 4));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i).slice(0, frames));
  const worker = new Worker(new URL("../../studio/loopbackWorker.ts", import.meta.url), { type: "module" });
  return new Promise<Measurement["channels"]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<{ channels?: Measurement["channels"]; error?: string }>) => {
      if (data.channels) resolve(data.channels);
      else reject(new Error(data.error ?? "The converter check did not return measurements."));
    };
    worker.onerror = () => reject(new Error("The converter analysis worker could not run."));
    worker.postMessage({ channels, sampleRate: buffer.sampleRate }, channels.map((samples) => samples.buffer));
  }).finally(() => worker.terminate());
}

export function ConverterCheck({ player, inputId, playbackId, outputs, onCapture, disabled }: {
  player: Transport;
  inputId: string;
  playbackId: string;
  outputs: readonly SpeakerChannel[];
  onCapture: (active: boolean) => void;
  disabled: boolean;
}) {
  const [rate, setRate] = useState(48000);
  const [loaded, setLoaded] = useState<Measurement | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [confirmedPath, setConfirmedPath] = useState<string | null>(null);
  const live = useRef<(() => void) | null>(null);
  const output = outputs.find((channel) => channel.outputChannel === selectedSlot) ?? outputs[0];
  const path = JSON.stringify([inputId, playbackId, output?.outputChannel, output?.speaker]);
  const confirmed = confirmedPath === path;
  useEffect(() => {
    setConfirmedPath(null);
  }, [path]);
  useEffect(() => {
    if (disabled) live.current?.();
    return () => live.current?.();
  }, [disabled, player, path]);

  function downloadProbe() {
    const blob = encodeWav([makeLoopbackProbe(rate)], rate, 24);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Audiotheca line probe ${rate} Hz.wav`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function measure(file: File) {
    setWorking(true);
    setError("");
    setLoaded(null);
    try {
      const context = new OfflineAudioContext(1, 1, rate);
      const recording = await context.decodeAudioData(await file.arrayBuffer());
      setLoaded({ name: file.name, channels: await analyze(recording), sampleRate: recording.sampleRate });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(false);
    }
  }

  async function measureLive() {
    if (!output || disabled || !confirmed || working || live.current || player.playing) return;
    const why = recordingSupport();
    if (why) {
      setError(why);
      return;
    }
    const context = player.context;
    const recorder = new InputRecorder(context, player.monitor);
    const halt = new AbortController();
    let probe: ReturnType<typeof startOutputProbe> | undefined;
    let timer: number | undefined;
    const cancel = () => {
      if (halt.signal.aborted) return;
      halt.abort();
      window.clearTimeout(timer);
      probe?.stop();
      recorder.close();
      if (live.current === cancel) {
        live.current = null;
        setWorking(false);
        onCapture(false);
      }
    };
    live.current = cancel;
    setWorking(true);
    onCapture(true);
    setLoaded(null);
    setError("");
    try {
      await context.resume();
      if (halt.signal.aborted) return;
      await recorder.open(inputId || undefined);
      if (halt.signal.aborted || player.playing) return;
      if (!recorder.ready) throw new Error("The capture device could not be opened.");
      recorder.start();
      const when = context.currentTime + 0.25;
      probe = startOutputProbe(context, makeLoopbackProbe(context.sampleRate), output.outputChannel, when);
      await new Promise<void>((resolve) => {
        halt.signal.addEventListener("abort", () => resolve(), { once: true });
        timer = window.setTimeout(resolve, 1650);
      });
      if (halt.signal.aborted) return;
      const take = recorder.stopWithClock();
      if (!take) throw new Error("No samples were received from the capture device.");
      const channels = await analyze(take.buffer);
      if (halt.signal.aborted) return;
      const adjustmentMs = take.firstFrameTime === null ? undefined : (take.firstFrameTime - when) * 1000;
      setLoaded({ name: output.speaker + " live return", channels, sampleRate: take.buffer.sampleRate, adjustmentMs });
    } catch (err) {
      if (!halt.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      cancel();
    }
  }

  return (
    <details className="studio-converter-check">
      <summary>{t("Converter loopback check")}</summary>
      <ol className="daw-hint">
        <li>{t("Select the capture device above and apply playback routing.")}</li>
        <li>{t("Patch the selected line output to a line input. Keep direct monitoring off and start with levels low.")}</li>
        <li>{t("Confirm the cable and run the check. It sends a low-level probe to the selected output and finds the return on each captured input.")}</li>
      </ol>
      <div className="studio-audio-actions">
        <label className="daw-field">
          <span>{t("Loopback playback channel")}</span>
          <select value={output?.outputChannel ?? ""} disabled={working || !outputs.length}
            onChange={(event) => setSelectedSlot(Number(event.target.value))}>
            {!outputs.length && <option value="">{t("No active output")}</option>}
            {outputs.map((channel) => <option key={channel.outputChannel} value={channel.outputChannel}>
              {channel.outputChannel + 1} · {channel.speaker}
            </option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={confirmed} disabled={working}
          onChange={(event) => setConfirmedPath(event.target.checked ? path : null)} />{" "}{t("Line cable connected and direct monitoring off")}</label>
        <Button size="sm" disabled={disabled || working || !confirmed || !output} onClick={() => void measureLive()}>{t("Run live loopback")}</Button>
        {working && live.current && <Button size="sm" onClick={() => live.current?.()}>{t("Cancel loopback")}</Button>}
      </div>
      <p className="daw-hint">{t("For a separate recorder, download the probe and open the captured audio. The signal needs to begin within four seconds.")}</p>
      <div className="studio-audio-actions">
        <label className="daw-field">
          <span>{t("Probe sample rate")}</span>
          <select value={rate} disabled={working} onChange={(event) => {
            setRate(Number(event.target.value));
            setLoaded(null);
          }}>
            {RATES.map((sampleRate) => <option key={sampleRate} value={sampleRate}>{sampleRate}{" "}{t("Hz")}</option>)}
          </select>
        </label>
        <Button size="sm" onClick={downloadProbe}>{t("Download test signal")}</Button>
        <label className="daw-field">
          <span>{t("Captured return")}</span>
          <input type="file" accept="audio/*,.wav,.aiff,.aif,.flac" disabled={working} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void measure(file);
          }} />
        </label>
      </div>
      {working && <p role="status">{t("Finding the probe…")}</p>}
      {error && <p role="alert">{error}</p>}
      {loaded && (
        <>
          <p className="daw-hint">{loaded.name}{" "}{t("· analyzed at")}{" "}{loaded.sampleRate}{" "}{t("Hz")}</p>
          <table className="studio-converter-results">
            <thead><tr><th>{t("Input")}</th><th>{loaded.adjustmentMs === undefined ? t("Offset") : t("Estimated round trip")}</th><th>{t("Gain")}</th><th>{t("Correlation")}</th><th>{t("Polarity")}</th><th>{t("Clipped samples")}</th></tr></thead>
            <tbody>{loaded.channels.map((channel, index) => (
              <tr key={index}>
                <th scope="row">{index + 1}</th>
                {channel ? <>
                  <td>{(channel.offsetMs + (loaded.adjustmentMs ?? 0)).toFixed(2)} ms</td><td>{channel.gainDb.toFixed(2)}{" "}{t("dB")}</td>
                  <td>{(channel.correlation * 100).toFixed(1)}%</td><td>{channel.polarity}</td><td>{channel.clippedSamples}</td>
                </> : <td colSpan={5}>{t("Probe not detected")}</td>}
              </tr>
            ))}</tbody>
          </table>
          <p className="daw-hint">{loaded.adjustmentMs === undefined
            ? t("The offset includes recording lead-in. Use live playback and capture for a round-trip estimate.")
            : t("This round-trip estimate includes browser and operating system buffering as well as your hardware.")}</p>
        </>
      )}
    </details>
  );
}
