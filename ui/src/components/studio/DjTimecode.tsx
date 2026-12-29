import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import type { DjControlDispatch } from "../../studio/dj/controls";
import type { DeckId } from "../../studio/dj/decks";
import type { DjEngine } from "../../studio/dj/engine";
import { readTimecode, RPM, TimecodeFollower, TIMECODES } from "../../studio/dj/dvs";

import { t } from "../../i18n";
type Route = {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  splitter: ChannelSplitterNode;
  left: AnalyserNode;
  right: AnalyserNode;
  follower: TimecodeFollower;
  timer: number;
};
type Setup = { device: string; pair: number; vinyl: string; rpm: number; swap: boolean; custom: number };
type Live = { level: number; speed: number; locked: boolean; reverse: boolean };
const DEFAULT_SETUP: Setup = { device: "", pair: 0, vinyl: "serato", rpm: 33.333, swap: false, custom: 1000 };
const KEY = "audiotheca.dj.timecode.v1";

function readSetups(): Partial<Record<DeckId, Setup>> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

/** Timecode vinyl control in relative mode: each deck follows a control record's speed and start and stop. */
export function DjTimecode({ active, decks, engine, dispatch, hasTrack, playing }: {
  active: boolean;
  decks: readonly DeckId[];
  engine: () => DjEngine;
  dispatch: DjControlDispatch;
  hasTrack: (id: DeckId) => boolean;
  playing: (id: DeckId) => boolean;
}) {
  const [setups, setSetups] = useState(readSetups);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [live, setLive] = useState<Partial<Record<DeckId, Live>>>({});
  const [error, setError] = useState("");
  const routes = useRef<Partial<Record<DeckId, Route>>>({});
  const latest = useRef({ setups, hasTrack, playing, dispatch });
  latest.current = { setups, hasTrack, playing, dispatch };
  const setupFor = (id: DeckId) => ({ ...DEFAULT_SETUP, ...setups[id] });

  function save(id: DeckId, patch: Partial<Setup>) {
    const next = { ...setups, [id]: { ...setupFor(id), ...patch } };
    setSetups(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* Optional preference. */ }
  }

  async function listInputs() {
    try {
      const all = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
      setInputs(all.filter((device) => device.kind === "audioinput"));
    } catch {
      setInputs([]);
    }
  }

  function stop(id: DeckId) {
    const route = routes.current[id];
    if (!route) return;
    delete routes.current[id];
    window.clearInterval(route.timer);
    route.source.disconnect();
    route.splitter.disconnect();
    route.stream.getTracks().forEach((track) => track.stop());
    setLive((all) => ({ ...all, [id]: undefined }));
  }

  async function start(id: DeckId) {
    setError("");
    stop(id);
    const setup = setupFor(id);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser cannot capture audio inputs.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(setup.device ? { deviceId: { exact: setup.device } } : {}),
        channelCount: { ideal: Math.max(2, (setup.pair + 1) * 2) },
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
      const context = engine().context;
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const channels = Math.max(2, source.channelCount);
      const splitter = context.createChannelSplitter(Math.max(2, channels));
      const left = context.createAnalyser();
      const right = context.createAnalyser();
      left.fftSize = right.fftSize = 2048;
      source.connect(splitter);
      const first = Math.min(setup.pair * 2, channels - 2);
      splitter.connect(left, first);
      splitter.connect(right, first + 1);
      const a = new Float32Array(left.fftSize);
      const b = new Float32Array(right.fftSize);
      const follower = new TimecodeFollower();
      let wasPlaying = false;
      const timer = window.setInterval(() => {
        const current = { ...DEFAULT_SETUP, ...latest.current.setups[id] };
        const vinyl = TIMECODES.find((code) => code.id === current.vinyl) ?? TIMECODES[0];
        const nominal = (vinyl.id === "custom" ? current.custom : vinyl.frequency) * (current.rpm / 33.333);
        left.getFloatTimeDomainData(a);
        right.getFloatTimeDomainData(b);
        const reading = current.swap ? readTimecode(b, a, context.sampleRate, nominal) : readTimecode(a, b, context.sampleRate, nominal);
        const action = follower.update(reading);
        setLive((all) => ({ ...all, [id]: { level: reading.level, speed: reading.speed, locked: reading.locked, reverse: action.reverse } }));
        const { hasTrack: loaded, playing: isPlaying, dispatch: send } = latest.current;
        if (!loaded(id)) return;
        if (action.play) {
          void send({ type: "speed", deck: id, rate: action.rate });
          if (!isPlaying(id)) void send({ type: "play", deck: id });
          wasPlaying = true;
        } else if (wasPlaying && isPlaying(id)) {
          void send({ type: "pause", deck: id });
          wasPlaying = false;
        }
      }, 40);
      routes.current[id] = { stream, source, splitter, left, right, follower, timer };
      void listInputs();
    } catch (problem) {
      setError(`Deck ${id} timecode: ${problem instanceof Error ? problem.message : String(problem)}`);
    }
  }

  useEffect(() => {
    if (active) return;
    for (const id of Object.keys(routes.current) as DeckId[]) stop(id);
  }, [active]);
  useEffect(() => {
    for (const id of Object.keys(routes.current) as DeckId[]) if (!decks.includes(id)) stop(id);
  }, [decks]);
  useEffect(() => () => { for (const id of Object.keys(routes.current) as DeckId[]) stop(id); }, []);

  return (
    <details className="dj-tool dj-timecode" onToggle={(event) => { if (event.currentTarget.open) void listInputs(); }}>
      <summary>
        {t("Timecode vinyl (DVS)")}
        <span className="dj-device-summary">{Object.keys(routes.current).length ? `On for Deck ${Object.keys(routes.current).join(", ")}` : t("Off")}</span>
      </summary>
      <div className="dj-tool-body">
        <p className="dj-muted">
          {t("Play control records or CDs through an audio interface. Relative mode: each deck follows its record's speed and starts and stops with it. Drop the needle on the deck's waveform, not the record. Browsers cannot play audio backwards, so a deck pauses while its record turns backwards (no scratching). Turn off the interface's monitoring of the timecode channels.")}
        </p>
        {decks.map((id) => {
          const setup = setupFor(id);
          const state = live[id];
          const on = !!routes.current[id];
          return (
            <fieldset key={id} className="dj-monitor">
              <legend>{t("Deck")}{" "}{id}</legend>
              <div className="dj-tool-row">
                <label className="dj-field">
                  <span>{t("Input")}</span>
                  <select aria-label={`Deck ${id} timecode input`} value={setup.device} disabled={on} onChange={(event) => save(id, { device: event.target.value })}>
                    <option value="">{t("Default input")}</option>
                    {inputs.map((input, index) => <option key={input.deviceId} value={input.deviceId}>{input.label || `Input ${index + 1}`}</option>)}
                  </select>
                </label>
                <label className="dj-field">
                  <span>{t("Channels")}</span>
                  <select aria-label={`Deck ${id} timecode channels`} value={setup.pair} disabled={on} onChange={(event) => save(id, { pair: Number(event.target.value) })}>
                    {[0, 1, 2, 3].map((pair) => <option key={pair} value={pair}>{pair * 2 + 1} and {pair * 2 + 2}</option>)}
                  </select>
                </label>
                <label className="dj-field">
                  <span>{t("Control record")}</span>
                  <select aria-label={`Deck ${id} control record`} value={setup.vinyl} onChange={(event) => save(id, { vinyl: event.target.value })}>
                    {TIMECODES.map((code) => <option key={code.id} value={code.id}>{code.label}</option>)}
                  </select>
                </label>
                <label className="dj-field">
                  <span>{t("Speed")}</span>
                  <select aria-label={`Deck ${id} record speed`} value={setup.rpm} onChange={(event) => save(id, { rpm: Number(event.target.value) })}>
                    {RPM.map((rpm) => <option key={rpm} value={rpm}>{rpm === 45 ? "45" : "33⅓"} rpm</option>)}
                  </select>
                </label>
                <label className="dj-field dj-check">
                  <input type="checkbox" checked={setup.swap} onChange={(event) => save(id, { swap: event.target.checked })} />
                  <span>{t("Swap left and right")}</span>
                </label>
                {on
                  ? <Button size="sm" onClick={() => stop(id)}>{t("Stop timecode")}</Button>
                  : <Button size="sm" onClick={() => void start(id)}>{t("Use timecode on Deck")}{" "}{id}</Button>}
                <Button size="sm" variant="ghost" disabled={!state?.locked}
                  title={t("With the record playing at 0 % pitch, take its tone as the 1× speed")}
                  onClick={() => {
                    const vinyl = TIMECODES.find((code) => code.id === setup.vinyl) ?? TIMECODES[0];
                    const base = (vinyl.id === "custom" ? setup.custom : vinyl.frequency) * (setup.rpm / 33.333);
                    if (state?.speed) save(id, { vinyl: "custom", custom: Math.abs(state.speed) * base * (33.333 / setup.rpm) });
                  }}>{t("Calibrate")}</Button>
              </div>
              {on && (
                <p className="dj-muted" aria-live="polite">
                  {!state ? t("Listening…") : !state.locked ? (state.level < 0.01 ? t("No signal. Check the input and channels.") : t("Signal but no timecode: stopped, or the wrong record type."))
                    : `${state.reverse ? "Backwards" : "Playing"} at ${Math.abs(state.speed * 100).toFixed(1)} % · level ${Math.round(state.level * 100)} %`}
                </p>
              )}
            </fieldset>
          );
        })}
        {error && <p className="dj-error" role="alert">{error}</p>}
      </div>
    </details>
  );
}
