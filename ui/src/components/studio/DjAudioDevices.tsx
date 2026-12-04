import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { browserAudioOutputSupport, listBrowserAudioOutputs } from "../../studio/audioOutputs";
import type { DjEngine } from "../../studio/dj/engine";
import { listInputs, recordingSupport } from "../../studio/recorder";

type Device = { deviceId: string; label: string };

export function DjAudioDevices({ active, getPlayer, onInput }: {
  active: boolean;
  getPlayer: () => DjEngine;
  onInput: (active: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<{ inputs: Device[]; outputs: Device[] }>({ inputs: [], outputs: [] });
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [source, setSource] = useState(false);
  const [volume, setVolume] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const current = useRef<DjEngine | null>(null);
  const request = useRef<AbortController | null>(null);
  const allowed = browserAudioOutputSupport();

  async function refresh() {
    const [inputs, outputs] = await Promise.all([listInputs(), listBrowserAudioOutputs()]);
    const named = (list: Device[]) => list.filter(({ deviceId }) => deviceId && deviceId !== "default");
    setDevices({ inputs: named(inputs), outputs: named(outputs.devices) });
  }

  function closeInput() {
    request.current?.abort();
    current.current?.disconnectInput();
    current.current = null;
    setSource(false);
    setVolume(0);
    onInput(false);
  }

  useEffect(() => {
    if (!active) closeInput();
    return closeInput;
  }, [active]);
  useEffect(() => {
    if (!open || !active) return;
    void refresh();
    const media = navigator.mediaDevices;
    const update = () => { void refresh(); };
    media?.addEventListener("devicechange", update);
    return () => media?.removeEventListener("devicechange", update);
  }, [open, active]);

  async function enableInput() {
    const why = recordingSupport();
    if (why) { setMessage(why); return; }
    const operation = new AbortController();
    request.current = operation;
    setPending(true);
    setMessage("");
    let stream: MediaStream | undefined;
    try {
      const player = getPlayer();
      await player.context.resume();
      if (operation.signal.aborted) return;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: input ? { exact: input } : undefined, channelCount: { ideal: 2 },
          echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (operation.signal.aborted) return;
      player.connectInput(stream);
      current.current = player;
      stream.getAudioTracks().forEach((track) => track.addEventListener("ended", () => {
        if (request.current === operation) closeInput();
      }, { once: true }));
      stream = undefined;
      setSource(true);
      onInput(true);
      void refresh();
    } catch (error) {
      if (!operation.signal.aborted) setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      setPending(false);
    }
  }

  async function chooseOutput() {
    setPending(true);
    try {
      const result = await getPlayer().setOutput(output);
      setMessage(result.status === "selected" ? "DJ output applied." : "The browser could not select that DJ output.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="dj-audio-devices" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>DJ audio devices</summary>
      <div className="dj-toolbar">
        <label className="dj-field">
          <span>DJ playback device</span>
          <select value={output} disabled={!allowed.contextSink || pending} onChange={(event) => setOutput(event.target.value)}>
            <option value="">System default</option>
            {devices.outputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Output " + (index + 1)}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={!allowed.contextSink || pending} onClick={() => void chooseOutput()}>Apply DJ output</Button>
        <label className="dj-field">
          <span>DJ line input</span>
          <select value={input} disabled={pending || source} onChange={(event) => setInput(event.target.value)}>
            <option value="">System default</option>
            {devices.inputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Input " + (index + 1)}</option>)}
          </select>
        </label>
        {source
          ? <Button size="sm" onClick={closeInput}>Disconnect line input</Button>
          : <Button size="sm" disabled={pending} onClick={() => void enableInput()}>Connect line input</Button>}
        <label className="dj-field">
          <span>Line input mix level</span>
          <input type="range" min={0} max={1} step={0.01} value={volume} disabled={!source} onChange={(event) => {
            const level = Number(event.target.value);
            setVolume(level);
            current.current?.setInputGain(level);
          }} />
        </label>
        <Button size="sm" onClick={() => void refresh()}>Refresh DJ devices</Button>
      </div>
      <p className="dj-muted">Line input starts muted. Use headphones or a dedicated line source before raising its level.</p>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
