import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { getOscConfig, saveOscConfig, sendOsc, testOsc, type OscConfig } from "../../api/osc";
import { MACRO_CCS, OscFollower, type OscMessage, type OscOptions } from "../../studio/oscOut";
import type { ClockReading, MirroredControl } from "../../studio/syncOut";
import "./eidolarium.css";

import { t } from "../../i18n";
const DEFAULTS: OscOptions = { prefix: "/prism", tempo: true, beats: true, markers: true, macros: false };

function load(key: string): OscOptions {
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<OscOptions> | null;
    if (!s) return DEFAULTS;
    return {
      prefix: typeof s.prefix === "string" ? s.prefix : DEFAULTS.prefix,
      tempo: s.tempo !== false,
      beats: s.beats !== false,
      markers: s.markers !== false,
      macros: s.macros === true,
    };
  } catch {
    return DEFAULTS;
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Sends tempo, beats, song sections and DJ mixer moves as OSC through the
 * Audiotheca server, to Eidolarium's OSC input or any other OSC app.
 */
export function OscOutPanel({ storageKey, read, markers, controls }: {
  storageKey: string;
  read: () => ClockReading;
  markers?: () => readonly { time: number }[];
  controls?: () => MirroredControl[];
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<OscOptions>(() => load(storageKey));
  const [target, setTarget] = useState<OscConfig | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9000");
  const [on, setOn] = useState(false);
  const [sent, setSent] = useState(0);
  const [message, setMessage] = useState("");
  const readRef = useRef(read);
  const markersRef = useRef(markers);
  const controlsRef = useRef(controls);
  const follower = useRef(new OscFollower(options));
  const edited = useRef(false);
  readRef.current = read;
  markersRef.current = markers;
  controlsRef.current = controls;

  useEffect(() => {
    follower.current.options = options;
    try {
      localStorage.setItem(storageKey, JSON.stringify(options));
    } catch {
      /* Optional preference. */
    }
  }, [options, storageKey]);

  useEffect(() => {
    if (!open || target) return;
    getOscConfig().then((c) => {
      setTarget(c);
      // Keep what the user already typed if the settings arrive late.
      if (edited.current) return;
      setHost(c.host);
      setPort(String(c.port));
    }).catch((e) => setMessage("Could not read the OSC settings: " + errorText(e)));
  }, [open, target]);

  useEffect(() => {
    if (!on) return;
    const f = follower.current;
    f.reset();
    const queue: OscMessage[] = [];
    let busy = false;
    let stopped = false;
    const flush = () => {
      if (busy || !queue.length || stopped) return;
      const batch = queue.splice(0, 64);
      busy = true;
      sendOsc(batch)
        .then((r) => { if (!stopped) setSent((n) => n + r.sent); })
        .catch((e) => {
          if (stopped) return;
          stopped = true;
          setMessage(errorText(e));
          setOn(false);
        })
        .finally(() => {
          busy = false;
          flush();
        });
    };
    const timer = setInterval(() => {
      if (stopped) return;
      queue.push(...f.tick(readRef.current(), markersRef.current?.() ?? [], controlsRef.current?.() ?? []));
      if (queue.length > 256) {
        stopped = true;
        setMessage(`OSC stopped. The server fell behind and ${queue.length} messages could not be sent. Check the connection before restarting.`);
        setOn(false);
        return;
      }
      flush();
    }, 20);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [on]);

  async function checkLoopback() {
    setMessage("Testing UDP on the server…");
    try {
      const { received, sent } = await testOsc();
      setMessage("Server loopback received " + received + " of " + sent + " messages. This checks local UDP only.");
    } catch (e) {
      setMessage(errorText(e));
    }
  }

  async function saveTarget() {
    const n = Number(port);
    if (!host.trim()) return setMessage("Enter the host name or IP address of the computer running Eidolarium.");
    try {
      const c = await saveOscConfig({ enabled: true, host: host.trim(), port: n });
      setTarget(c);
      setMessage(`OSC goes to ${c.host}:${c.port}.`);
    } catch (e) {
      setMessage(errorText(e));
    }
  }

  const set = (patch: Partial<OscOptions>) => setOptions((o) => ({ ...o, ...patch }));
  const ready = !!target?.enabled && !!target.host;

  return (
    <details className="eidolarium-sends" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {t("OSC out")}
        {on && <span className="eidolarium-live">{t("Sending OSC")}</span>}
      </summary>
      <p className="eidolarium-muted">
        {t("Sends tempo, beats")}{markers ? t(", markers as cues") : ""}{controls ? t(" and mixer moves") : ""}{" "}{t("as OSC over the network, through the Audiotheca server. In Eidolarium, turn on its OSC input and enter that computer's address and OSC port here (9000 unless changed). Any other OSC app works too: change the address prefix to match it.")}
      </p>
      <div className="eidolarium-controls">
        <label>
          <span>{t("OSC host")}</span>
          <input value={host} onChange={(e) => { edited.current = true; setHost(e.target.value); }} placeholder="192.168.1.20" aria-label={t("OSC host")} />
        </label>
        <label>
          <span>{t("OSC port")}</span>
          <input value={port} onChange={(e) => { edited.current = true; setPort(e.target.value); }} inputMode="numeric" aria-label={t("OSC port")} />
        </label>
        <Button size="sm" variant="secondary" onClick={() => void saveTarget()}>{t("Save target")}</Button>
        <label>
          <span>{t("Address prefix")}</span>
          <input value={options.prefix} onChange={(e) => set({ prefix: e.target.value })} aria-label={t("OSC address prefix")} />
        </label>
        <label className="eidolarium-check">
          <input type="checkbox" checked={options.tempo} onChange={(e) => set({ tempo: e.target.checked })} />
          <span>{t("Tempo")}</span>
        </label>
        <label className="eidolarium-check">
          <input type="checkbox" checked={options.beats} onChange={(e) => set({ beats: e.target.checked })} />
          <span>{t("Beats")}</span>
        </label>
        {markers && (
          <label className="eidolarium-check">
            <input type="checkbox" checked={options.markers} onChange={(e) => set({ markers: e.target.checked })} />
            <span>{t("Markers as cues")}</span>
          </label>
        )}
        {controls && (
          <label className="eidolarium-check">
            <input type="checkbox" checked={options.macros} onChange={(e) => set({ macros: e.target.checked })} />
            <span>{t("Mixer as macros")}</span>
          </label>
        )}
      </div>
      <div className="eidolarium-actions">
        <Button size="sm" variant={on ? "secondary" : "primary"} disabled={!on && !ready}
          onClick={() => { setMessage(""); setSent(0); setOn(!on); }}>
          {on ? t("Stop OSC") : t("Send OSC")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void checkLoopback()}>{t("Test server loopback")}</Button>
        {on && <span className="eidolarium-muted" role="status">{sent} {sent === 1 ? "message" : "messages"}{" "}{t("accepted locally · UDP delivery unconfirmed")}</span>}
      </div>
      <p className="eidolarium-muted">
        {t("Sends /bpm when the tempo changes and /beat 1 to 4 on each beat")}
        {markers && t(", and /cue/N as the playhead passes marker N, so Eidolarium takes that cue")}.
        {controls && ` Mixer as macros sends /macro/1 to /macro/8 (0 to 1): ${MACRO_CCS.map((m) => m.label.toLowerCase()).join(", ")}.`}
        {!ready && t(" Save a target first; changing it needs an admin account.")}
      </p>
      {message && <p className="eidolarium-message" aria-live="polite">{message}</p>}
    </details>
  );
}
