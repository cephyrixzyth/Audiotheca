import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "../../ui";
import { browserAudioOutputSupport, listBrowserAudioOutputs } from "../../studio/audioOutputs";
import type { DeckId, DjEngine } from "../../studio/dj/engine";
import { perDeck } from "../../studio/dj/decks";
import { listInputs, recordingSupport } from "../../studio/recorder";

import { t } from "../../i18n";
type Device = { deviceId: string; label: string };

export type HeadphoneCue = { enabled: boolean; decks: Record<DeckId, boolean>; toggle: (deck: DeckId) => void };

export function DjAudioDevices({ active, getPlayer, onInput, onCue, onBooth, decks = ["A", "B"] }: {
  active: boolean;
  /** The decks shown. */
  decks?: readonly DeckId[];
  getPlayer: () => DjEngine;
  onInput: (active: boolean) => void;
  /** Reports the headphone cue so the mixer strips can show and switch it. */
  onCue?: (cue: HeadphoneCue) => void;
  /** Reports whether the booth output is playing, so the mixer's booth level comes alive. */
  onBooth?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<{ inputs: Device[]; outputs: Device[] }>({ inputs: [], outputs: [] });
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [appliedOutput, setAppliedOutput] = useState("");
  const [cueDevice, setCueDevice] = useState("");
  const [cueEnabled, setCueEnabled] = useState(false);
  const [cuePending, setCuePending] = useState(false);
  const [cueDecks, setCueDecks] = useState(() => perDeck(() => false));
  const [cueLevel, setCueLevel] = useState(0.25);
  const [cueMessage, setCueMessage] = useState("");
  const [boothDevice, setBoothDevice] = useState("");
  const [boothOn, setBoothOn] = useState(false);
  const [boothPending, setBoothPending] = useState(false);
  const [boothMessage, setBoothMessage] = useState("");
  const boothRoute = useRef<{ engine: DjEngine; deviceId: string } | null>(null);
  const [source, setSource] = useState(false);
  const [volume, setVolume] = useState(0);
  const [inputPending, setInputPending] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const current = useRef<DjEngine | null>(null);
  const request = useRef<AbortController | null>(null);
  const cueRoute = useRef<{ engine: DjEngine; deviceId: string; masterDeviceId: string } | null>(null);
  const refreshGeneration = useRef<symbol | null>(null);
  const allowed = browserAudioOutputSupport();
  const cueSupported = allowed.mediaElementSink && allowed.contextSink;
  const explicitMaster = !!appliedOutput && appliedOutput !== "communications";
  const cueOutputs = devices.outputs.filter(({ deviceId }) => deviceId !== appliedOutput && deviceId !== "communications"
    && !(boothOn && deviceId === boothDevice));
  const boothOutputs = devices.outputs.filter(({ deviceId }) => deviceId !== appliedOutput && deviceId !== "communications"
    && !((cueEnabled || cuePending) && deviceId === cueDevice));

  async function refresh() {
    const generation = Symbol("DJ devices");
    refreshGeneration.current = generation;
    const [inputs, outputs] = await Promise.all([listInputs(), listBrowserAudioOutputs()]);
    if (refreshGeneration.current !== generation) return;
    const named = (list: Device[]) => list.filter(({ deviceId }) => deviceId && deviceId !== "default");
    const outputDevices = named(outputs.devices);
    setDevices({ inputs: named(inputs), outputs: outputDevices });
    if (outputs.status !== "available") return;
    const hasOutput = (id: string) => outputDevices.some(({ deviceId }) => deviceId === id);
    setAppliedOutput((id) => hasOutput(id) ? id : "");
    setOutput((id) => hasOutput(id) ? id : "");
    setCueDevice((id) => hasOutput(id) ? id : "");
    setBoothDevice((id) => hasOutput(id) ? id : "");
    if (boothRoute.current && !hasOutput(boothRoute.current.deviceId)) {
      closeBooth();
      setBoothMessage("The booth output disconnected.");
    }
    const route = cueRoute.current;
    if (route && (!hasOutput(route.deviceId) || !hasOutput(route.masterDeviceId))) {
      closeCue();
      setCueMessage("An output disconnected. Apply a master and select headphones to resume cueing.");
    }
  }

  function closeInput() {
    request.current?.abort();
    request.current = null;
    setInputPending(false);
    current.current?.disconnectInput();
    current.current = null;
    setSource(false);
    setVolume(0);
    onInput(false);
  }

  function closeCue() {
    cueRoute.current?.engine.stopCueOutput();
    cueRoute.current = null;
    setCueEnabled(false);
    setCuePending(false);
    setCueDecks(perDeck(() => false));
  }

  function closeBooth() {
    boothRoute.current?.engine.stopBoothOutput();
    boothRoute.current = null;
    setBoothOn(false);
    setBoothPending(false);
    onBoothNow.current?.(false);
  }

  async function enableBooth() {
    setBoothPending(true);
    setBoothMessage("");
    let route: NonNullable<typeof boothRoute.current> | undefined;
    try {
      route = { engine: getPlayer(), deviceId: boothDevice };
      boothRoute.current = route;
      await route.engine.startBoothOutput(boothDevice);
      if (boothRoute.current === route) {
        setBoothOn(true);
        onBoothNow.current?.(true);
      }
    } catch (error) {
      if (!route || boothRoute.current === route) {
        closeBooth();
        setBoothMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (boothRoute.current === route) setBoothPending(false);
    }
  }

  async function enableCue() {
    setCuePending(true);
    setCueMessage("");
    let route: NonNullable<typeof cueRoute.current> | undefined;
    try {
      route = { engine: getPlayer(), deviceId: cueDevice, masterDeviceId: appliedOutput };
      cueRoute.current = route;
      route.engine.setCueLevel(cueLevel);
      await route.engine.startCueOutput(cueDevice);
      if (cueRoute.current === route) setCueEnabled(true);
    } catch (error) {
      if (!route || cueRoute.current === route) {
        closeCue();
        setCueMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (cueRoute.current === route) setCuePending(false);
    }
  }

  function toggleCue(deck: DeckId) {
    if (!cueRoute.current) return;
    const next = !cueDecksNow.current[deck];
    cueRoute.current.engine.deck(deck).setCue(next);
    cueDecksNow.current = { ...cueDecksNow.current, [deck]: next };
    setCueDecks(cueDecksNow.current);
  }
  const onBoothNow = useRef(onBooth);
  onBoothNow.current = onBooth;
  const cueDecksNow = useRef(cueDecks);
  cueDecksNow.current = cueDecks;
  // A deck that was taken away comes back uncued, so its Cue button must not stay lit.
  const shownDecks = decks.join("");
  useEffect(() => {
    const now = cueDecksNow.current;
    const gone = (Object.keys(now) as DeckId[]).filter((id) => now[id] && !shownDecks.includes(id));
    if (!gone.length) return;
    cueDecksNow.current = { ...now, ...Object.fromEntries(gone.map((id) => [id, false])) };
    setCueDecks(cueDecksNow.current);
  }, [shownDecks]);
  const toggleNow = useRef(toggleCue);
  toggleNow.current = toggleCue;
  useEffect(() => {
    onCue?.({ enabled: cueEnabled, decks: cueDecks, toggle: (deck) => toggleNow.current(deck) });
  }, [cueDecks, cueEnabled, onCue]);

  const disconnectOnExit = useEffectEvent(closeInput);
  useEffect(() => {
    if (active) return () => disconnectOnExit();
  }, [active]);
  useEffect(() => {
    if (!active) setCueMessage("");
    return closeCue;
  }, [active]);
  useEffect(() => {
    if (!active) setBoothMessage("");
    return closeBooth;
  }, [active]);
  const refreshOutputs = useEffectEvent(refresh);
  useEffect(() => {
    if (!active) return;
    if (open) void refreshOutputs();
    const media = navigator.mediaDevices;
    const update = () => { if (open || cueRoute.current || boothRoute.current) void refreshOutputs(); };
    media?.addEventListener("devicechange", update);
    return () => {
      refreshGeneration.current = null;
      media?.removeEventListener("devicechange", update);
    };
  }, [open, active]);

  async function enableInput() {
    if (request.current) return;
    const why = recordingSupport();
    if (why) { setMessage(why); return; }
    const operation = new AbortController();
    request.current = operation;
    setInputPending(true);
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
      if (request.current === operation) {
        request.current = null;
        setInputPending(false);
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      if (request.current === operation) setInputPending(false);
    }
  }

  async function chooseOutput() {
    setPending(true);
    try {
      const result = await getPlayer().setOutput(output);
      if (result.status === "selected") {
        setAppliedOutput(result.deviceId);
        if (result.deviceId === cueDevice) setCueDevice("");
        if (result.deviceId === boothDevice) setBoothDevice("");
      }
      setMessage(result.status === "selected" ? "DJ output applied." : "The browser could not select that DJ output.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <details className="dj-audio-devices" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>{t("DJ audio devices")}</span>
        <span className="dj-device-summary">{[cueEnabled && "Headphone cue active", boothOn && "Booth output active"].filter(Boolean).join(" · ")
          || t("Headphone cue, booth output and line input")}</span>
      </summary>
      <div className="dj-toolbar">
        <label className="dj-field">
          <span>{t("DJ playback device")}</span>
          <select value={output} disabled={!allowed.contextSink || pending || cueEnabled || cuePending} onChange={(event) => setOutput(event.target.value)}>
            <option value="">{t("System default")}</option>
            {devices.outputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Output " + (index + 1)}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={!allowed.contextSink || pending || cueEnabled || cuePending} onClick={() => void chooseOutput()}>{t("Apply DJ output")}</Button>
        <label className="dj-field">
          <span>{t("DJ line input")}</span>
          <select value={input} disabled={inputPending || source} onChange={(event) => setInput(event.target.value)}>
            <option value="">{t("System default")}</option>
            {devices.inputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Input " + (index + 1)}</option>)}
          </select>
        </label>
        {source && <Button size="sm" onClick={closeInput}>{t("Disconnect line input")}</Button>}
        {inputPending && <Button size="sm" onClick={closeInput}>{t("Cancel line input connection")}</Button>}
        {!source && !inputPending && <Button size="sm" onClick={() => void enableInput()}>{t("Connect line input")}</Button>}
        <label className="dj-field">
          <span>{t("Line input mix level")}</span>
          <input type="range" min={0} max={1} step={0.01} value={volume} disabled={!source} onChange={(event) => {
            const level = Number(event.target.value);
            setVolume(level);
            current.current?.setInputGain(level);
          }} />
        </label>
        <Button size="sm" onClick={() => void refresh()}>{t("Refresh DJ devices")}</Button>
      </div>
      <p className="dj-muted">{t("Line input starts muted. Use headphones or a dedicated line source before raising its level.")}</p>
      <fieldset className="dj-monitor">
        <legend>{t("Headphone cue")}</legend>
        <p className="dj-muted">
          {cueSupported
            ? t("Apply a named master output, then choose a separate headphone device. Cue a playing deck to hear it before the crossfader. Headphone cue stays out of the master and recording.")
            : t("This browser cannot route the master and headphone cue to separate outputs.")}
        </p>
        {cueSupported && (
          <div className="dj-toolbar dj-monitor-controls">
            <label className="dj-field">
              <span>{t("Headphone cue device")}</span>
              <select value={cueDevice} disabled={!explicitMaster || cueEnabled || cuePending} onChange={(event) => {
                setCueDevice(event.target.value);
                setCueMessage("");
              }}>
                <option value="">{t("Choose an output")}</option>
                {cueOutputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Output " + (index + 1)}</option>)}
              </select>
            </label>
            {cueEnabled || cuePending
              ? <Button size="sm" onClick={closeCue}>{cueEnabled ? t("Disable headphone cue") : t("Cancel headphone connection")}</Button>
              : <Button size="sm" disabled={!explicitMaster || !cueOutputs.some(({ deviceId }) => deviceId === cueDevice) || pending} onClick={() => void enableCue()}>{t("Enable headphone cue")}</Button>}
            {decks.map((deck) => (
              <Button key={deck} size="sm" disabled={!cueEnabled} aria-pressed={cueDecks[deck]}
                onClick={() => toggleCue(deck)}>{t("Cue Deck")}{" "}{deck}</Button>
            ))}
            <label className="dj-field">
              <span>{t("Headphone cue level")}{" "}<output>{Math.round(cueLevel * 100)}%</output></span>
              <input aria-label={t("Headphone cue level")} type="range" min={0} max={1} step={0.01} value={cueLevel}
                disabled={!cueEnabled} onChange={(event) => {
                  const level = Number(event.target.value);
                  setCueLevel(level);
                  cueRoute.current?.engine.setCueLevel(level);
                }} />
            </label>
          </div>
        )}
        {cueSupported && !cueOutputs.length && (
          <p className="dj-muted">{t("No separate output is listed. Connect headphones or an interface and refresh DJ devices.")}</p>
        )}
        {cueMessage && <p role="status">{cueMessage}</p>}
      </fieldset>
      <fieldset className="dj-monitor">
        <legend>{t("Booth output")}</legend>
        <p className="dj-muted">
          {allowed.mediaElementSink
            ? t("Play the mix on a second device, such as booth monitors, at its own level. The booth level is on the mixer's master section and the master level does not move it.")
            : t("This browser cannot play the mix on a second output.")}
        </p>
        {allowed.mediaElementSink && (
          <div className="dj-toolbar dj-monitor-controls">
            <label className="dj-field">
              <span>{t("Booth output device")}</span>
              <select value={boothDevice} disabled={boothOn || boothPending} onChange={(event) => {
                setBoothDevice(event.target.value);
                setBoothMessage("");
              }}>
                <option value="">{t("Choose an output")}</option>
                {boothOutputs.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || "Output " + (index + 1)}</option>)}
              </select>
            </label>
            {boothOn || boothPending
              ? <Button size="sm" onClick={closeBooth}>{boothOn ? t("Turn off booth output") : t("Cancel booth connection")}</Button>
              : <Button size="sm" disabled={!boothOutputs.some(({ deviceId }) => deviceId === boothDevice) || pending} onClick={() => void enableBooth()}>{t("Turn on booth output")}</Button>}
          </div>
        )}
        {allowed.mediaElementSink && !boothOutputs.length && (
          <p className="dj-muted">{t("No separate output is listed. Connect a second output and refresh DJ devices.")}</p>
        )}
        {boothMessage && <p role="status">{boothMessage}</p>}
      </fieldset>
      {message && <p role="status">{message}</p>}
    </details>
  );
}
