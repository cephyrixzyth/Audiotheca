import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../ui";
import { controlChanges, SyncSender, type ClockReading, type MirroredControl, type MtcRate, type SyncOptions } from "../../studio/syncOut";
import "./eidolarium.css";

import { t } from "../../i18n";
type Saved = SyncOptions & { port: string; ccChannel: number };
const DEFAULTS: Saved = { port: "", clock: true, mtc: 0, markerChannel: 0, ccChannel: 0 };
const channel = (n: unknown) => (Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 16 ? (n as number) : 0);

function load(key: string): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Saved> | null;
    if (!s) return DEFAULTS;
    return {
      port: typeof s.port === "string" ? s.port : "",
      clock: s.clock !== false,
      mtc: s.mtc === 24 || s.mtc === 25 || s.mtc === 30 ? s.mtc : 0,
      markerChannel: channel(s.markerChannel),
      ccChannel: channel(s.ccChannel),
    };
  } catch {
    return DEFAULTS;
  }
}

/**
 * Sends MIDI clock, MIDI Time Code and marker notes to a MIDI output, so
 * Eidolarium (or lights, visuals and other software) follow the tempo and
 * position of this mix.
 */
export function SyncOutPanel({ heading, storageKey, read, markers, controls, children }: {
  heading: string;
  storageKey: string;
  read: () => ClockReading;
  /** Studio markers; when given, marker notes can be sent. */
  markers?: () => readonly { time: number }[];
  /** Controller values to mirror as MIDI control changes (DJ mixer). */
  controls?: () => MirroredControl[];
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Saved>(() => load(storageKey));
  const [ports, setPorts] = useState<{ id: string; name: string }[]>([]);
  const [sysex, setSysex] = useState(false);
  const [on, setOn] = useState(false);
  const [message, setMessage] = useState("");
  const access = useRef<MIDIAccess | null>(null);
  const sender = useRef<SyncSender | null>(null);
  const readRef = useRef(read);
  const markersRef = useRef(markers);
  const controlsRef = useRef(controls);
  const settingsRef = useRef(settings);
  readRef.current = read;
  markersRef.current = markers;
  controlsRef.current = controls;
  settingsRef.current = settings;
  const supported = typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch {
      /* Optional preference. */
    }
    if (sender.current) sender.current.options = settings;
  }, [settings, storageKey]);

  async function connect() {
    if (access.current) return access.current;
    let midi: MIDIAccess;
    try {
      midi = await navigator.requestMIDIAccess({ sysex: true });
      setSysex(true);
    } catch {
      midi = await navigator.requestMIDIAccess();
      setSysex(false);
    }
    access.current = midi;
    const list = () => setPorts([...midi.outputs.values()].map((p) => ({ id: p.id, name: p.name ?? p.id })));
    midi.onstatechange = list;
    list();
    return midi;
  }

  useEffect(() => {
    if (!on) return;
    const midi = access.current;
    const port = midi?.outputs.get(settings.port);
    if (!port) {
      setOn(false);
      setMessage("Choose a MIDI output first.");
      return;
    }
    const sink = {
      send(data: number[], at?: number) {
        if (data[0] === 0xf0 && !sysex) return;
        try {
          port.send(data, at);
        } catch {
          /* A port that went away; the state change handler reports it. */
        }
      },
    };
    const s = new SyncSender(sink, () => readRef.current(), settings, () => markersRef.current?.() ?? []);
    sender.current = s;
    const sentControls = new Map<number, number>();
    let lastChannel = 0;
    const timer = setInterval(() => {
      s.tick();
      const ch = settingsRef.current.ccChannel;
      if (ch !== lastChannel) sentControls.clear();
      lastChannel = ch;
      const list = ch ? controlsRef.current?.() : undefined;
      if (list) for (const message of controlChanges(list, sentControls, ch)) sink.send(message);
    }, 15);
    return () => {
      clearInterval(timer);
      s.dispose();
      sender.current = null;
    };
    // Options are pushed into the running sender above; restart only for a new port or on/off.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, settings.port, sysex]);

  const set = (patch: Partial<Saved>) => setSettings((s) => ({ ...s, ...patch }));

  return (
    <details className="eidolarium-sends" open={open} onToggle={(e) => {
      setOpen(e.currentTarget.open);
      if (e.currentTarget.open && supported) void connect().catch(() => setMessage("MIDI access was not allowed."));
    }}>
      <summary>
        {heading}
        {on && <span className="eidolarium-live">{t("Sending sync")}</span>}
      </summary>
      {!supported ? (
        <p className="eidolarium-muted">{t("This browser has no Web MIDI, so it cannot send sync. Use Chrome, Edge or the desktop app.")}</p>
      ) : (
        <>
          <p className="eidolarium-muted">
            {t("Sends tempo and position to a MIDI output. Eidolarium follows MIDI clock as a tempo source and time code in its cue list show clock. To reach another app on this computer, create a virtual port (loopMIDI on Windows, the IAC driver on macOS) and pick it in both apps.")}
          </p>
          <div className="eidolarium-controls">
            <label>
              <span>{t("MIDI output")}</span>
              <select value={settings.port} onChange={(e) => set({ port: e.target.value })}>
                <option value="">{t("Choose an output")}</option>
                {!ports.some((p) => p.id === settings.port) && settings.port && <option value={settings.port}>{t("Disconnected output")}</option>}
                {ports.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="eidolarium-check">
              <input type="checkbox" checked={settings.clock} onChange={(e) => set({ clock: e.target.checked })} />
              <span>{t("MIDI clock")}</span>
            </label>
            <label>
              <span>{t("Time code")}</span>
              <select value={settings.mtc} onChange={(e) => set({ mtc: Number(e.target.value) as MtcRate | 0 })}>
                <option value={0}>{t("Off")}</option>
                <option value={24}>{t("MTC 24 fps")}</option>
                <option value={25}>{t("MTC 25 fps")}</option>
                <option value={30}>{t("MTC 30 fps")}</option>
              </select>
            </label>
            {markers && (
              <label>
                <span>{t("Marker notes")}</span>
                <select value={settings.markerChannel} onChange={(e) => set({ markerChannel: Number(e.target.value) })}>
                  <option value={0}>{t("Off")}</option>
                  {Array.from({ length: 16 }, (_, i) => <option key={i + 1} value={i + 1}>{t("Channel")}{" "}{i + 1}</option>)}
                </select>
              </label>
            )}
            {controls && (
              <label>
                <span>{t("Mixer as MIDI CC")}</span>
                <select value={settings.ccChannel} onChange={(e) => set({ ccChannel: Number(e.target.value) })}>
                  <option value={0}>{t("Off")}</option>
                  {Array.from({ length: 16 }, (_, i) => <option key={i + 1} value={i + 1}>{t("Channel")}{" "}{i + 1}</option>)}
                </select>
              </label>
            )}
            {children}
          </div>
          <div className="eidolarium-actions">
            <Button size="sm" variant={on ? "secondary" : "primary"} onClick={() => { setMessage(""); setOn(!on); }}>
              {on ? t("Stop sync") : t("Send sync")}
            </Button>
          </div>
          <p className="eidolarium-muted">
            {t("Clock starts on the next bar line after playback starts or jumps, so a follower's beat 1 lands on the downbeat.")}
            {markers && t(" Marker notes play note 0 for the first marker, 1 for the second and so on, as the playhead passes them.")}
            {controls && t(" Mixer as MIDI CC sends CC 20 crossfader, 21 master, then deck A from CC 22 and deck B from CC 30: volume, filter, low, mid, high, echo, playing. Learn them in Eidolarium's MIDI settings.")}
            {settings.mtc !== 0 && !sysex && t(" Without SysEx permission, time code is sent as quarter frames only.")}
          </p>
          {message && <p className="eidolarium-message" aria-live="polite">{message}</p>}
        </>
      )}
    </details>
  );
}
