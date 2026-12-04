import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { browserAudioOutputSupport, listBrowserAudioOutputs } from "../../studio/audioOutputs";
import type { Transport } from "../../studio/engine";
import type { Session } from "../../studio/model";
import { listInputs, recordingSupport } from "../../studio/recorder";
import { createSpeakerProbe, inspectSpeakerProbe, makeSpeakerTone, startOutputProbe } from "../../studio/speakerDiagnostics";
import { connectSpeakerRouting, MAX_SPEAKER_CHANNELS, planSpeakerRouting, SPEAKER_PRESETS, type SpeakerLayout } from "../../studio/speakerRouting";
import type { StudioOutputFailureReason, StudioOutputPatch, StudioOutputRoute } from "../../studio/studioOutput";
import { ConverterCheck } from "./ConverterCheck";
import "./audioSetup.css";

const DRAFT_STORAGE = "audiotheca.studio.audio-routing.v1";
type Source = Pick<StudioOutputRoute, "source" | "channel">;
type Row = { speaker: string; slot: number; feed: string; monitor: "" | "left" | "right" };
type Draft = { preset: string; deviceId: string; rows: Row[] };

const PRESETS: Record<string, SpeakerLayout> = {
  mono: SPEAKER_PRESETS.mono,
  stereo: SPEAKER_PRESETS.stereo,
  headphones: { ...SPEAKER_PRESETS.stereo, name: "Headphones" },
  "2.1": { name: "2.1", channels: [...SPEAKER_PRESETS.stereo.channels, { speaker: "LFE", outputChannel: 2 }] },
  quad: SPEAKER_PRESETS.quad,
  "5.1": SPEAKER_PRESETS["5.1"],
  "7.1": SPEAKER_PRESETS["7.1"],
  "5.1.2": SPEAKER_PRESETS["5.1.2"],
  "7.1.4": SPEAKER_PRESETS["7.1.4"],
};

function rowsFor(layout: SpeakerLayout): Row[] {
  return layout.channels.map(({ speaker, outputChannel }, index) => ({
    speaker, slot: outputChannel + 1,
    feed: index === 0 ? "master:left" : index === 1 ? "master:right" : "",
    monitor: "",
  }));
}

function savedDraft(): Draft {
  const initial = { preset: "stereo", deviceId: "", rows: rowsFor(SPEAKER_PRESETS.stereo) };
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFT_STORAGE) ?? "null");
    if (!parsed || typeof parsed.deviceId !== "string" || !Array.isArray(parsed.rows) ||
      !parsed.rows.length || parsed.rows.length > MAX_SPEAKER_CHANNELS) return initial;
    const rows = parsed.rows.filter((row: Row) => row && typeof row.speaker === "string" &&
      Number.isInteger(row.slot) && typeof row.feed === "string");
    if (rows.length !== parsed.rows.length) return initial;
    return {
      preset: Object.hasOwn(PRESETS, parsed.preset) ? parsed.preset : "custom",
      deviceId: parsed.deviceId,
      rows: rows.map((row: Row) => ({ ...row, monitor: row.monitor === "left" || row.monitor === "right" ? row.monitor : "" })),
    };
  } catch {
    return initial;
  }
}

const messages: Record<StudioOutputFailureReason, string> = {
  "invalid-layout": "Use a unique speaker name and output channel for each row.",
  "invalid-patch": "Choose at least one valid source for this route.",
  "unknown-bus": "A source bus is missing from this project.",
  "output-unavailable": "This endpoint does not report usable output channels.",
  "insufficient-output-channels": "This endpoint exposes fewer channels than the patch requires.",
  "destination-rejected": "The audio host rejected the channel configuration.",
  "sink-unsupported": "This browser cannot select a different output device.",
  "sink-denied": "The browser declined access to this output device.",
  "sink-unavailable": "The selected device is unavailable.",
  "sink-failed": "The audio host could not switch devices.",
  "rollback-failed": "The previous route could not be restored. Select the system default to recover.",
  closed: "The Studio audio engine is closed.",
};

export function StudioAudioSetup({ player, session, inputId, chooseInput, recording, active, playing }: {
  player: Transport;
  session: Session;
  inputId: string;
  chooseInput: (deviceId: string) => void;
  recording: boolean;
  active: boolean;
  playing: boolean;
}) {
  const [draft, setDraft] = useState(savedDraft);
  const [output, setOutput] = useState(() => player.outputState);
  const [outputs, setOutputs] = useState<{ deviceId: string; label: string }[]>([]);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [deviceNote, setDeviceNote] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState(false);
  const [testingChannel, setTestingChannel] = useState<number | null>(null);
  const [converterBusy, setConverterBusy] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const cancelProbe = useRef<(() => void) | null>(null);
  const support = browserAudioOutputSupport();
  const feeds: { id: string; label: string; route: Source }[] = [
    ...["master", "monitor"].flatMap((source) => (["left", "right"] as const).map((channel) => ({
      id: source + ":" + channel,
      label: (source === "master" ? "Master " : "Monitor and count-in ") + channel,
      route: { source: source as "master" | "monitor", channel },
    }))),
    ...session.tracks.filter((track) => track.kind === "bus").flatMap((track) => (["left", "right"] as const).map((channel) => ({
      id: track.id + ":" + channel,
      label: track.name + " · " + channel,
      route: { source: { busId: track.id }, channel },
    }))),
  ];
  const layout: SpeakerLayout = {
    name: PRESETS[draft.preset]?.name ?? "Custom",
    channels: draft.rows.map((row) => ({ speaker: row.speaker, outputChannel: row.slot - 1 })),
  };

  async function refreshDevices() {
    const [found, capture] = await Promise.all([listBrowserAudioOutputs(), listInputs()]);
    setDevices(found, capture);
  }

  function setDevices(found: Awaited<ReturnType<typeof listBrowserAudioOutputs>>, capture: MediaDeviceInfo[]) {
    setOutputs(found.devices.filter((device) => device.deviceId !== "default"));
    setInputs(capture.filter((device) => device.deviceId !== "" && device.deviceId !== "default"));
    setOutput(player.outputState);
    setDeviceNote(found.status === "available" ? "" : "Use the operating system to choose the default output for this browser.");
  }

  useEffect(() => {
    if (!open) return;
    void refreshDevices();
    const media = navigator.mediaDevices;
    const refresh = () => { void refreshDevices(); };
    media?.addEventListener("devicechange", refresh);
    return () => media?.removeEventListener("devicechange", refresh);
  }, [open, player]);

  useEffect(() => () => cancelProbe.current?.(), [open, active, playing, recording, player]);

  async function authorizeDevices() {
    setAuthorizing(true);
    try {
      const why = recordingSupport();
      if (why) throw new Error(why);
      const chooser = navigator.mediaDevices as MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };
      if (chooser.selectAudioOutput) {
        const device = await chooser.selectAudioOutput();
        setDraft((current) => ({ ...current, deviceId: device.deviceId }));
      } else {
        const permission = await chooser.getUserMedia({ audio: true });
        permission.getTracks().forEach((track) => track.stop());
      }
      await refreshDevices();
    } catch (error) {
      setDeviceNote(error instanceof Error ? error.message : String(error));
    } finally {
      setAuthorizing(false);
    }
  }

  function canTest(row: Row) {
    return output.active && draft.deviceId === output.deviceId && Number.isInteger(row.slot) &&
      row.slot > 0 && row.slot <= player.context.destination.channelCount &&
      (!output.patch || output.patch.layout.channels.some((channel) => channel.outputChannel === row.slot - 1));
  }

  async function hearSpeaker(row: Row) {
    if (!active || player.playing || !canTest(row) || cancelProbe.current) return;
    const halt = new AbortController();
    let probe: ReturnType<typeof startOutputProbe> | undefined;
    const cancel = () => {
      halt.abort();
      probe?.stop();
      if (cancelProbe.current === cancel) {
        cancelProbe.current = null;
        setTestingChannel(null);
      }
    };
    cancelProbe.current = cancel;
    setTestingChannel(row.slot);
    setNotice("");
    try {
      await player.context.resume();
      if (halt.signal.aborted || player.playing || !canTest(row)) return;
      probe = startOutputProbe(player.context, makeSpeakerTone(player.context.sampleRate, row.speaker),
        row.slot - 1, player.context.currentTime);
      await probe.ended;
    } catch (error) {
      if (!halt.signal.aborted) setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      cancel();
    }
  }

  function editRow(index: number, values: Partial<Row>, custom = false) {
    setDraft((current) => ({
      ...current,
      preset: custom ? "custom" : current.preset,
      rows: current.rows.map((row, i) => i === index ? { ...row, ...values } : row),
    }));
  }

  async function apply(reset: boolean) {
    const routes: StudioOutputRoute[] = [];
    for (const row of draft.rows) {
      const feed = feeds.find((entry) => entry.id === row.feed);
      if (row.feed && !feed && !reset) {
        setNotice(messages["unknown-bus"]);
        return;
      }
      if (feed) routes.push({ ...feed.route, speaker: row.speaker });
      if (row.monitor && !(feed?.route.source === "monitor" && feed.route.channel === row.monitor)) {
        routes.push({ source: "monitor", channel: row.monitor, speaker: row.speaker });
      }
    }
    const patch: StudioOutputPatch | null = reset ? null : { deviceId: draft.deviceId, layout, routes };
    setWorking(true);
    setNotice("");
    try {
      const result = await player.setOutputPatch(patch);
      setOutput(result.state);
      if (result.status === "rejected") {
        const needed = result.requiredOutputChannels;
        setNotice(messages[result.reason] + (needed ? ` Required ${needed}, available ${result.maxOutputChannels ?? 0}.` : ""));
        return;
      }
      try {
        if (reset) localStorage.removeItem(DRAFT_STORAGE);
        else localStorage.setItem(DRAFT_STORAGE, JSON.stringify(draft));
      } catch {
        setNotice("Routing applied for this visit. Browser storage is unavailable.");
        return;
      }
      setNotice(reset ? "System stereo output restored." : "Speaker routing applied and saved.");
    } catch (error) {
      setOutput(player.outputState);
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  }

  async function testLayout() {
    const plan = planSpeakerRouting(layout, MAX_SPEAKER_CHANNELS);
    if (plan.status === "unsupported") {
      setNotice(messages[plan.reason]);
      return;
    }
    setWorking(true);
    setNotice("");
    try {
      const probes = createSpeakerProbe(layout.channels.length);
      const context = new OfflineAudioContext(plan.requiredOutputChannels, probes[0].length, 48000);
      const buffer = context.createBuffer(probes.length, probes[0].length, context.sampleRate);
      probes.forEach((samples, index) => buffer.getChannelData(index).set(samples));
      const source = context.createBufferSource();
      source.buffer = buffer;
      const connection = connectSpeakerRouting(context, source, probes.length, layout);
      if (connection.status === "unsupported") throw new Error("The browser could not render this route.");
      source.start();
      const audio = await context.startRendering();
      const rendered = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
      const check = inspectSpeakerProbe(layout, rendered);
      setNotice(check.status === "passed"
        ? `Offline signal check passed for ${layout.channels.length} assigned speakers. Unassigned outputs stayed silent.`
        : "The offline check detected an unexpected signal.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  }

  const busy = recording || working || converterBusy || testingChannel !== null;
  const savedOutputMissing = !!draft.deviceId && !outputs.some((device) => device.deviceId === draft.deviceId);
  const missingBus = output.patch?.routes.some(({ source }) => typeof source === "object" &&
    !session.tracks.some((track) => track.kind === "bus" && track.id === source.busId));
  const audibleOutputs = (output.patch?.layout ?? SPEAKER_PRESETS.stereo).channels
    .filter((channel) => output.active && channel.outputChannel < player.context.destination.channelCount);
  return (
    <details className="studio-audio-setup" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>Audio setup</span>
        {missingBus && <span role="status"> · A routed bus is missing</span>}
      </summary>
      {missingBus && <p role="status">An active route uses a bus absent from this project. Restore system stereo or choose another source and apply routing.</p>}
      <div className="studio-audio-actions">
        <label className="daw-field">
          <span>Playback device</span>
          <select value={draft.deviceId} disabled={!support.contextSink || busy} onChange={(event) => {
            setDraft((current) => ({ ...current, deviceId: event.target.value }));
          }}>
            <option value="">System default output</option>
            {savedOutputMissing && <option value={draft.deviceId}>Saved output device</option>}
            {outputs.map(({ deviceId, label }, index) => <option key={deviceId} value={deviceId}>{label || `Output ${index + 1}`}</option>)}
          </select>
        </label>
        <label className="daw-field">
          <span>Capture device</span>
          <select disabled={recording || converterBusy} value={inputId} onChange={(event) => chooseInput(event.target.value)}>
            <option value="">System default input</option>
            {!!inputId && !inputs.some((device) => device.deviceId === inputId) && <option value={inputId}>Saved input device</option>}
            {inputs.map(({ deviceId, label }, index) => <option key={deviceId} value={deviceId}>{label || `Input ${index + 1}`}</option>)}
          </select>
        </label>
        <Button size="sm" onClick={() => void refreshDevices()}>Refresh devices</Button>
        {support.enumerate && <Button size="sm" disabled={busy || authorizing} onClick={() => void authorizeDevices()}>
          {support.choose ? "Choose a playback device" : "Authorize audio devices"}
        </Button>}
        <label className="daw-field">
          <span>Speaker layout</span>
          <select value={draft.preset} onChange={(event) => {
            const preset = event.target.value;
            setDraft((current) => ({ ...current, preset, rows: PRESETS[preset] ? rowsFor(PRESETS[preset]) : current.rows }));
          }}>
            {Object.entries(PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.name}</option>)}
            <option value="custom">Custom</option>
          </select>
        </label>
      </div>
      {deviceNote && <p className="daw-hint">{deviceNote}</p>}
      <p className="daw-hint">{output.maxOutputChannels} output channels reported · {player.context.sampleRate} Hz · {output.patch?.layout.name ?? "System stereo"}</p>
      <div className="studio-audio-table">
        <table>
          <thead><tr><th>Speaker</th><th>Output channel</th><th>Source</th><th>Add monitor</th><th>Listen</th><th /></tr></thead>
          <tbody>{draft.rows.map((row, index) => (
            <tr key={index}>
              <td><input aria-label={`Speaker ${index + 1} name`} value={row.speaker} maxLength={30}
                onChange={(event) => editRow(index, { speaker: event.target.value }, true)} /></td>
              <td><input type="number" aria-label={`Speaker ${index + 1} output channel`} min={1} max={MAX_SPEAKER_CHANNELS}
                value={Number.isFinite(row.slot) ? row.slot : ""} onChange={(event) => editRow(index, { slot: event.target.valueAsNumber }, true)} /></td>
              <td><select aria-label={`Speaker ${index + 1} source`} value={row.feed} onChange={(event) => editRow(index, { feed: event.target.value })}>
                <option value="">Silent</option>
                {!!row.feed && !feeds.some((feed) => feed.id === row.feed) && <option value={row.feed}>Source unavailable</option>}
                {feeds.map((feed) => <option key={feed.id} value={feed.id}>{feed.label}</option>)}
              </select></td>
              <td><select aria-label={`Speaker ${index + 1} monitor`} value={row.monitor}
                onChange={(event) => editRow(index, { monitor: event.target.value as Row["monitor"] })}>
                <option value="">Off</option><option value="left">Left</option><option value="right">Right</option>
              </select></td>
              <td><Button size="sm" aria-label={`Play test tone on output ${row.slot}`}
                disabled={busy || playing || !canTest(row)} onClick={() => void hearSpeaker(row)}>
                {testingChannel === row.slot ? "Playing" : "Test"}
              </Button></td>
              <td><Button size="sm" aria-label={`Remove speaker ${index + 1}`} disabled={draft.rows.length <= 1}
                onClick={() => setDraft((current) => ({ ...current, preset: "custom", rows: current.rows.filter((_, i) => i !== index) }))}>×</Button></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="studio-audio-actions">
        <Button size="sm" disabled={draft.rows.length >= MAX_SPEAKER_CHANNELS} onClick={() => {
          const slot = Array.from({ length: MAX_SPEAKER_CHANNELS }, (_, i) => i + 1).find((n) => !draft.rows.some((row) => row.slot === n));
          if (slot) setDraft((current) => ({
            ...current, preset: "custom", rows: [...current.rows, { speaker: "Output " + slot, slot, feed: "", monitor: "" }],
          }));
        }}>Add speaker</Button>
        <Button size="sm" disabled={working} onClick={() => void testLayout()}>Check speakers offline</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void apply(false)}>Apply routing</Button>
        <Button size="sm" disabled={busy} onClick={() => void apply(true)}>Restore system stereo</Button>
      </div>
      <p className="daw-hint">Pause the session to hear one output at a time. Start with speaker levels low.</p>
      {notice && <p role="status">{notice}</p>}
      <ConverterCheck player={player} inputId={inputId} outputs={audibleOutputs} onCapture={setConverterBusy}
        disabled={!active || !open || playing || recording || working || testingChannel !== null} />
    </details>
  );
}
