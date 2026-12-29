import { useCallback, useEffect, useRef, useState } from "react";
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

import { t } from "../../i18n";
const DRAFT_STORAGE = "audiotheca.studio.audio-routing.v1";
const PROFILE_STORAGE = "audiotheca.studio.device-profiles.v1";
type Source = Pick<StudioOutputRoute, "source" | "channel">;
type Row = { speaker: string; slot: number; feed: string; monitor: "" | "left" | "right" };
type Draft = { preset: string; deviceId: string; rows: Row[] };
type DeviceProfile = { name: string; draft: Draft; inputId: string };

const speakerNames: Record<string, string> = {
  FL: "Front left", FR: "Front right", FC: "Front center", LFE: "Subwoofer",
  SL: "Side left", SR: "Side right", BL: "Back left", BR: "Back right",
  TML: "Top middle left", TMR: "Top middle right", TFL: "Top front left",
  TFR: "Top front right", TBL: "Top back left", TBR: "Top back right",
};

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
    return parseDraft(JSON.parse(localStorage.getItem(DRAFT_STORAGE) ?? "null")) ?? initial;
  } catch {
    return initial;
  }
}

function parseDraft(parsed: Partial<Draft> | null): Draft | null {
  if (!parsed || typeof parsed.deviceId !== "string" || !Array.isArray(parsed.rows) ||
    !parsed.rows.length || parsed.rows.length > MAX_SPEAKER_CHANNELS) return null;
  if (!parsed.rows.every((row) => row && typeof row.speaker === "string" &&
    Number.isInteger(row.slot) && typeof row.feed === "string")) return null;
  return {
    preset: parsed.preset && Object.hasOwn(PRESETS, parsed.preset) ? parsed.preset : "custom",
    deviceId: parsed.deviceId,
    rows: parsed.rows.map((row) => ({ ...row, monitor: row.monitor === "left" || row.monitor === "right" ? row.monitor : "" })),
  };
}

function loadProfiles(): DeviceProfile[] {
  try {
    const stored = JSON.parse(localStorage.getItem(PROFILE_STORAGE) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((profile: Partial<DeviceProfile> | null) => {
      if (!profile || typeof profile.name !== "string" || typeof profile.inputId !== "string") return [];
      const draft = parseDraft(profile.draft ?? null);
      return draft ? [{ name: profile.name, inputId: profile.inputId, draft }] : [];
    });
  } catch {
    return [];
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
  const [profiles, setProfiles] = useState(loadProfiles);
  const [selectedProfile, setSelectedProfile] = useState("");
  const [profileName, setProfileName] = useState("");
  const [output, setOutput] = useState(() => player.outputState);
  const [outputs, setOutputs] = useState<{ deviceId: string; label: string }[]>([]);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [deviceNote, setDeviceNote] = useState("");
  const [outputListAvailable, setOutputListAvailable] = useState(false);
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState(false);
  const [testingChannel, setTestingChannel] = useState<number | null>(null);
  const [converterBusy, setConverterBusy] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const cancelProbe = useRef<(() => void) | null>(null);
  const deviceScan = useRef<symbol | null>(null);
  const activeOutputMissing = outputListAvailable && !!output.deviceId &&
    !outputs.some((device) => device.deviceId === output.deviceId);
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
  const currentProfile = profiles.find((profile) => profile.name === selectedProfile);

  function writeProfiles(next: DeviceProfile[]) {
    try {
      localStorage.setItem(PROFILE_STORAGE, JSON.stringify(next));
      setProfiles(next);
      return true;
    } catch {
      setNotice("The profile could not be saved. Check your browser storage settings.");
      return false;
    }
  }

  function saveProfile() {
    const name = profileName.trim();
    const plan = planSpeakerRouting(layout, MAX_SPEAKER_CHANNELS);
    if (plan.status === "unsupported") {
      setNotice(messages[plan.reason]);
      return;
    }
    if (writeProfiles([...profiles.filter((profile) => profile.name !== name), { name, draft, inputId }])) {
      setSelectedProfile(name);
      setNotice(`Saved device profile “${name}”.`);
    }
  }

  function loadProfile(profile: DeviceProfile) {
    setDraft(profile.draft);
    chooseInput(profile.inputId);
    setProfileName(profile.name);
    setNotice(`Loaded “${profile.name}”. Apply routing to switch playback.`);
  }

  const refreshDevices = useCallback(async () => {
    const scan = Symbol("studio devices");
    deviceScan.current = scan;
    const [found, capture] = await Promise.all([listBrowserAudioOutputs(), listInputs()]);
    if (scan !== deviceScan.current) return;
    setOutputs(found.devices.filter((device) => device.deviceId !== "default"));
    setOutputListAvailable(found.status === "available");
    setInputs(capture.filter((device) => device.deviceId !== "" && device.deviceId !== "default"));
    setOutput(player.outputState);
    setDeviceNote(found.status === "available" ? "" : "Use the operating system to choose the default output for this browser.");
  }, [player]);

  useEffect(() => {
    if (!open) return;
    void refreshDevices();
    const media = navigator.mediaDevices;
    const refresh = () => { void refreshDevices(); };
    media?.addEventListener("devicechange", refresh);
    return () => {
      deviceScan.current = null;
      media?.removeEventListener("devicechange", refresh);
    };
  }, [open, refreshDevices]);

  useEffect(() => () => cancelProbe.current?.(), [open, active, playing, recording, activeOutputMissing, player]);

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
    return output.active && !activeOutputMissing && draft.deviceId === output.deviceId && Number.isInteger(row.slot) &&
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
      if (reset) setDraft((current) => ({ ...current, deviceId: "" }));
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
  const savedInputMissing = !!inputId && !inputs.some((device) => device.deviceId === inputId);
  const missingBus = output.patch?.routes.some(({ source }) => typeof source === "object" &&
    !session.tracks.some((track) => track.kind === "bus" && track.id === source.busId));
  const audibleOutputs = (output.patch?.layout ?? SPEAKER_PRESETS.stereo).channels
    .filter((channel) => output.active && channel.outputChannel < player.context.destination.channelCount);
  return (
    <details className="studio-audio-setup" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>{t("Audio setup")}</span>
        {missingBus && <span role="status">{" "}{t("· A routed bus is missing")}</span>}
        {activeOutputMissing && <span role="status">{" "}{t("· Playback device unavailable")}</span>}
      </summary>
      {missingBus && <p role="status">{t("An active route uses a bus absent from this project. Restore system stereo or choose another source and apply routing.")}</p>}
      <h3 className="studio-audio-step">{t("Choose playback and capture")}</h3>
      <div className="studio-audio-actions">
        <label className="daw-field">
          <span>{t("Playback device")}</span>
          <select value={draft.deviceId} disabled={!support.contextSink || busy} onChange={(event) => {
            setDraft((current) => ({ ...current, deviceId: event.target.value }));
          }}>
            <option value="">{t("System default output")}</option>
            {savedOutputMissing && <option value={draft.deviceId}>{t("Saved output device")}</option>}
            {outputs.map(({ deviceId, label }, index) => <option key={deviceId} value={deviceId}>{label || `Output ${index + 1}`}</option>)}
          </select>
        </label>
        <label className="daw-field">
          <span>{t("Capture device")}</span>
          <select disabled={recording || converterBusy} value={inputId} onChange={(event) => chooseInput(event.target.value)}>
            <option value="">{t("System default input")}</option>
            {savedInputMissing && <option value={inputId}>{t("Saved input device")}</option>}
            {inputs.map(({ deviceId, label }, index) => <option key={deviceId} value={deviceId}>{label || `Input ${index + 1}`}</option>)}
          </select>
        </label>
        <Button size="sm" onClick={() => void refreshDevices()}>{t("Refresh devices")}</Button>
        {support.enumerate && <Button size="sm" disabled={busy || authorizing} onClick={() => void authorizeDevices()}>
          {support.choose ? t("Choose a playback device") : t("Authorize audio devices")}
        </Button>}
        <label className="daw-field">
          <span>{t("Speaker layout")}</span>
          <select value={draft.preset} onChange={(event) => {
            const preset = event.target.value;
            setDraft((current) => ({ ...current, preset, rows: PRESETS[preset] ? rowsFor(PRESETS[preset]) : current.rows }));
          }}>
            {Object.entries(PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.name}</option>)}
            <option value="custom">{t("Custom")}</option>
          </select>
        </label>
      </div>
      {deviceNote && <p className="daw-hint">{deviceNote}</p>}
      {(savedOutputMissing || savedInputMissing || activeOutputMissing) && <div className="studio-audio-recovery" role="status">
        <p>{t("A selected audio device was not found. Reconnect it and refresh devices, or switch to system defaults.")}</p>
        {(savedOutputMissing || activeOutputMissing) && <Button size="sm" disabled={busy} onClick={() => void apply(true)}>{t("Switch playback to system stereo")}</Button>}
        {savedInputMissing && <Button size="sm" disabled={busy} onClick={() => chooseInput("")}>{t("Switch capture to system default")}</Button>}
      </div>}
      <p className="daw-hint">{output.maxOutputChannels}{" "}{t("output channels reported ·")}{" "}{player.context.sampleRate}{" "}{t("Hz ·")}{" "}{output.patch?.layout.name ?? t("System stereo")}</p>
      <h3 className="studio-audio-step">{t("Map speakers and check each output")}</h3>
      <p className="daw-hint">{t("Match the output numbers to your interface or mixer. Assign a Studio source to each speaker, then apply routing before playing test tones.")}</p>
      <div className="studio-audio-table">
        <table>
          <thead><tr><th>{t("Speaker")}</th><th>{t("Output channel")}</th><th>{t("Source")}</th><th>{t("Add monitor")}</th><th>{t("Listen")}</th><th /></tr></thead>
          <tbody>{draft.rows.map((row, index) => (
            <tr key={index}>
              <td><input aria-label={`Speaker ${index + 1} name`} value={row.speaker} maxLength={30}
                onChange={(event) => editRow(index, { speaker: event.target.value }, true)} /></td>
              <td><input type="number" aria-label={`Speaker ${index + 1} output channel`} min={1} max={MAX_SPEAKER_CHANNELS}
                value={Number.isFinite(row.slot) ? row.slot : ""} onChange={(event) => editRow(index, { slot: event.target.valueAsNumber }, true)} /></td>
              <td><select aria-label={`Speaker ${index + 1} source`} value={row.feed} onChange={(event) => editRow(index, { feed: event.target.value })}>
                <option value="">{t("Silent")}</option>
                {!!row.feed && !feeds.some((feed) => feed.id === row.feed) && <option value={row.feed}>{t("Source unavailable")}</option>}
                {feeds.map((feed) => <option key={feed.id} value={feed.id}>{feed.label}</option>)}
              </select></td>
              <td><select aria-label={`Speaker ${index + 1} monitor`} value={row.monitor}
                onChange={(event) => editRow(index, { monitor: event.target.value as Row["monitor"] })}>
                <option value="">{t("Off")}</option><option value="left">{t("Left")}</option><option value="right">{t("Right")}</option>
              </select></td>
              <td><Button size="sm" aria-label={`Play test tone on output ${row.slot}`}
                disabled={busy || playing || !canTest(row)} onClick={() => void hearSpeaker(row)}>
                {testingChannel === row.slot ? t("Playing") : t("Test")}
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
        }}>{t("Add speaker")}</Button>
        <Button size="sm" disabled={working} onClick={() => void testLayout()}>{t("Check speakers offline")}</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void apply(false)}>{t("Apply routing")}</Button>
        <Button size="sm" disabled={busy} onClick={() => void apply(true)}>{t("Restore system stereo")}</Button>
      </div>
      <details className="studio-audio-signal">
        <summary>{t("Preview the draft signal path")}</summary>
        <ul aria-label={t("Draft signal path")}>
          {draft.rows.map((row, index) => {
            const source = feeds.find((feed) => feed.id === row.feed)?.label ?? (row.feed ? "Source unavailable" : "Silence");
            const monitor = row.monitor && row.feed !== "monitor:" + row.monitor ? " + Monitor " + row.monitor : "";
            const speaker = Object.hasOwn(speakerNames, row.speaker) ? `${speakerNames[row.speaker]} (${row.speaker})` : row.speaker;
            return <li key={index}>{row.feed || !monitor ? source + monitor : "Monitor " + row.monitor}{" "}{t("→ Output")}{" "}{row.slot || "—"} · {speaker || t("Unnamed speaker")}</li>;
          })}
        </ul>
      </details>
      <p className="daw-hint">{t("Pause the session to hear one output at a time. Start with speaker levels low.")}</p>
      <fieldset className="studio-audio-profiles" disabled={busy}>
        <legend>{t("Device profiles")}</legend>
        <p className="daw-hint">{t("Profiles save device selections and the draft speaker map in this browser. Project bus assignments require the original buses.")}</p>
        <div className="studio-audio-actions">
          <label className="daw-field">
            <span>{t("Saved device profiles")}</span>
            <select value={selectedProfile} onChange={(event) => setSelectedProfile(event.target.value)}>
              <option value="">{t("Choose a profile")}</option>
              {profiles.map(({ name }) => <option key={name}>{name}</option>)}
            </select>
          </label>
          <Button size="sm" disabled={!currentProfile} onClick={() => currentProfile && loadProfile(currentProfile)}>{t("Load device profile")}</Button>
          <Button size="sm" disabled={!currentProfile} onClick={() => {
            if (writeProfiles(profiles.filter((profile) => profile.name !== selectedProfile))) setSelectedProfile("");
          }}>{t("Remove device profile")}</Button>
          <label className="daw-field">
            <span>{t("Device profile name")}</span>
            <input value={profileName} maxLength={64} onChange={(event) => setProfileName(event.target.value)} />
          </label>
          <Button size="sm" disabled={!profileName.trim()} onClick={saveProfile}>
            {profiles.some(({ name }) => name === profileName.trim()) ? t("Update device profile") : t("Save device profile")}
          </Button>
        </div>
      </fieldset>
      {notice && <p role="status">{notice}</p>}
      <ConverterCheck player={player} inputId={inputId} playbackId={output.deviceId} outputs={audibleOutputs} onCapture={setConverterBusy}
        disabled={!active || !open || playing || recording || working || testingChannel !== null || activeOutputMissing} />
    </details>
  );
}
