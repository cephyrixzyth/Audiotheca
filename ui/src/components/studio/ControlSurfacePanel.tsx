import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { MASTER, barAt } from "../../studio/model";
import type { Session } from "../../studio/model";
import {
  HUI_PING,
  HuiDecoder,
  decodeMcu,
  decodeOsc,
  encodeHui,
  encodeMcu,
  faderGain,
  faderPosition,
  moveBank,
  panAfter,
  type SurfaceAction,
  type SurfaceProtocol,
  type SurfaceState,
} from "../../studio/controlSurface";
import type { ControlPhase } from "./Mixer";
import { getJson, putJson } from "../../api/client";

import { t } from "../../i18n";
type Port = { id: string; name?: string | null; state?: string };
type InPort = Port & { onmidimessage: ((e: { data: Uint8Array | null }) => void) | null };
type OutPort = Port & { send(data: number[]): void };
type Access = { inputs: Map<string, InPort>; outputs: Map<string, OutPort>; onstatechange: (() => void) | null };

export interface SurfaceHost {
  control: (strip: string, param: string, value: number, phase: ControlPhase) => void;
  select: (trackId: string) => void;
  toggle: (trackId: string, flag: "solo" | "armed") => void;
  playPause: () => void;
  stop: () => void;
  record: () => void;
  seekBy: (seconds: number) => void;
  undo: () => void;
}

const STORE = "audiotheca.studio.surface.v1";
const GUESS = /mackie|mcu|x-?touch|hui|qcon|platform|faderport|icon|nektar|surface/i;

function loadPrefs(): { protocol: SurfaceProtocol; input: string; output: string } {
  try {
    const p = JSON.parse(localStorage.getItem(STORE) || "{}");
    return { protocol: p.protocol === "hui" ? "hui" : "mcu", input: String(p.input || ""), output: String(p.output || "") };
  } catch {
    return { protocol: "mcu", input: "", output: "" };
  }
}

/**
 * A hardware control surface (Mackie Control or HUI) driving the Studio mixer:
 * motor faders, encoders for pan, mute/solo/arm/select, transport and banks of
 * eight tracks. Lights, faders and scribble strips follow the session.
 */
export function ControlSurfacePanel({ session, selected, playing, recording, cursor, host }: {
  session: Session;
  selected: string;
  playing: boolean;
  recording: boolean;
  cursor: number;
  host: SurfaceHost;
}) {
  const [prefs, setPrefs] = useState(loadPrefs);
  const [ports, setPorts] = useState<{ inputs: Port[]; outputs: Port[] }>({ inputs: [], outputs: [] });
  const [status, setStatus] = useState("");
  const [connected, setConnected] = useState(false);
  const [bank, setBank] = useState(0);
  const access = useRef<Access | null>(null);
  const last = useRef<SurfaceState | undefined>(undefined);
  const touched = useRef(new Map<number, number>()); // strip -> fader value while held
  const idle = useRef(new Map<number, number>()); // timers for surfaces that send no touch
  const hui = useRef(new HuiDecoder());
  const live = useRef({ session, selected, host, bank, protocol: prefs.protocol });
  live.current = { session, selected, host, bank, protocol: prefs.protocol };

  useEffect(() => localStorage.setItem(STORE, JSON.stringify(prefs)), [prefs]);

  const output = (): OutPort | null => {
    const a = access.current;
    if (!a) return null;
    return [...a.outputs.values()].find((p) => p.id === prefs.output) ?? null;
  };

  const stripIdAt = (index: number, absolute: boolean): string | null => {
    if (index === 8 && !absolute) return MASTER;
    return live.current.session.tracks[(absolute ? 0 : live.current.bank) + index]?.id ?? null;
  };

  const onAction = (a: SurfaceAction & { absolute?: boolean; pan?: number }) => {
    const { session: s, host: h } = live.current;
    const stripId = (index: number) => (a.kind === "fader" && index === 8 ? MASTER : stripIdAt(index, !!a.absolute));
    // Absolute (OSC) strips use their own keys for the fader-rest timers.
    const key = (index: number) => (a.absolute ? 1000 + index : index);
    switch (a.kind) {
      case "fader": {
        const id = stripId(a.strip);
        if (!id) return;
        const gain = faderGain(a.value);
        if (!a.absolute && touched.current.has(a.strip)) {
          touched.current.set(a.strip, a.value);
          h.control(id, "volume", gain, "move");
          return;
        }
        // No touch message from this surface: open the move, close it once the fader rests.
        const k = key(a.strip);
        if (!idle.current.has(k)) h.control(id, "volume", gain, "start");
        h.control(id, "volume", gain, "move");
        window.clearTimeout(idle.current.get(k));
        idle.current.set(k, window.setTimeout(() => {
          idle.current.delete(k);
          h.control(id, "volume", gain, "end");
        }, 350));
        return;
      }
      case "touch": {
        const id = stripId(a.strip);
        if (!id) return;
        const strip = a.strip === 8 ? s.master : s.tracks.find((t) => t.id === id);
        const pos = faderPosition(strip?.volume ?? 1);
        if (a.touched) {
          touched.current.set(a.strip, pos);
          h.control(id, "volume", faderGain(pos), "start");
        } else {
          const value = touched.current.get(a.strip) ?? pos;
          touched.current.delete(a.strip);
          h.control(id, "volume", faderGain(value), "end");
        }
        return;
      }
      case "vpot": {
        const id = stripId(a.strip);
        const track = s.tracks.find((t) => t.id === id);
        if (!id || !track) return;
        h.control(id, "pan", a.pan ?? panAfter(track.pan, a.delta), "end");
        return;
      }
      case "button": {
        const id = stripId(a.strip);
        const track = s.tracks.find((t) => t.id === id);
        if (!id || !track) return;
        if (a.button === "mute") h.control(id, "mute", track.mute ? 0 : 1, "switch");
        else if (a.button === "solo") h.toggle(id, "solo");
        else if (a.button === "rec") h.toggle(id, "armed");
        else if (a.button === "select") h.select(id);
        else if (a.button === "vpot") h.control(id, "pan", 0, "end");
        return;
      }
      case "transport":
        if (a.key === "play") h.playPause();
        else if (a.key === "stop") h.stop();
        else if (a.key === "record") h.record();
        else if (a.key === "rewind") h.seekBy(-5);
        else if (a.key === "forward") h.seekBy(5);
        else if (a.key === "undo") h.undo();
        return;
      case "jog":
        h.seekBy(a.delta * 0.25);
        return;
      case "bank":
        setBank((b) => moveBank(b, a.delta, s.tracks.length));
        last.current = undefined; // repaint everything for the new bank
        return;
    }
  };

  const bindInput = () => {
    const a = access.current;
    if (!a) return;
    for (const port of a.inputs.values()) {
      port.onmidimessage = port.id === prefs.input
        ? ({ data }) => {
          if (!data) return;
          const action = live.current.protocol === "hui" ? hui.current.decode(data) : decodeMcu(data);
          if (action) onAction(action);
        }
        : null;
    }
  };

  const connect = async () => {
    setStatus("");
    try {
      if (typeof navigator.requestMIDIAccess !== "function") throw new Error("This browser has no Web MIDI. Use Chrome, Edge or the desktop app.");
      let a: Access;
      try {
        a = (await navigator.requestMIDIAccess({ sysex: true })) as unknown as Access;
      } catch {
        // Without sysex the surface still works; only the scribble strips stay blank.
        a = (await navigator.requestMIDIAccess({ sysex: false })) as unknown as Access;
        setStatus("Scribble strips need MIDI system messages, which the browser did not allow.");
      }
      access.current = a;
      const list = () => {
        const inputs = [...a.inputs.values()].filter((p) => p.state !== "disconnected");
        const outputs = [...a.outputs.values()].filter((p) => p.state !== "disconnected");
        setPorts({ inputs, outputs });
        setPrefs((p) => ({
          ...p,
          input: inputs.some((x) => x.id === p.input) ? p.input : inputs.find((x) => GUESS.test(x.name ?? ""))?.id ?? "",
          output: outputs.some((x) => x.id === p.output) ? p.output : outputs.find((x) => GUESS.test(x.name ?? ""))?.id ?? "",
        }));
      };
      a.onstatechange = list;
      list();
      setConnected(true);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    bindInput();
    last.current = undefined;
    return () => {
      for (const port of access.current?.inputs.values() ?? []) port.onmidimessage = null;
    };
  }, [prefs.input, prefs.protocol, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // Feedback: faders, lights, names and time follow the session.
  useEffect(() => {
    const out = output();
    if (!out) return;
    const strips = session.tracks.slice(bank, bank + 8).map((t, i) => ({
      name: t.name,
      fader: touched.current.has(i) ? touched.current.get(i)! : faderPosition(t.volume),
      pan: t.pan,
      mute: t.mute,
      solo: t.solo,
      rec: t.armed,
      select: t.id === selected,
    }));
    const where = barAt(session, cursor);
    const state: SurfaceState = {
      strips,
      master: touched.current.has(8) ? touched.current.get(8)! : faderPosition(session.master.volume),
      playing,
      recording,
      time: `${String(where.bar).padStart(3, " ")}${String(Math.floor(where.beat) + 1).padStart(2, "0")}${String(Math.floor((where.beat % 1) * 100)).padStart(3, "0")}`,
    };
    const msgs = prefs.protocol === "hui" ? encodeHui(state, last.current) : encodeMcu(state, last.current);
    try {
      for (const m of msgs) out.send(m);
    } catch {
      // A sysex message without sysex permission throws; the rest already went out.
    }
    last.current = state;
  }, [session, selected, playing, recording, cursor, bank, prefs.output, prefs.protocol, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // HUI surfaces drop off without a ping every second.
  useEffect(() => {
    if (prefs.protocol !== "hui" || !connected) return;
    const id = window.setInterval(() => {
      try { output()?.send(HUI_PING); } catch { /* port went away */ }
    }, 1000);
    return () => window.clearInterval(id);
  }, [prefs.protocol, prefs.output, connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // OSC from controller apps arrives through the server; poll while turned on here.
  const [osc, setOsc] = useState<{ enabled: boolean; port: number; running?: boolean; error?: string; last_from?: string } | null>(null);
  const [oscFollow, setOscFollow] = useState(false);
  useEffect(() => {
    void getJson<NonNullable<typeof osc>>("/integrations/osc-in").then(setOsc).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!oscFollow) return;
    let alive = true;
    let after = -1;
    void (async () => {
      while (alive) {
        try {
          const got = await getJson<{ seq: number; messages: Array<{ seq: number; address: string; args: unknown[] }> }>(
            `/integrations/osc-in/messages?after=${Math.max(0, after)}&wait=${after < 0 ? 0 : 20}`);
          if (!alive) break;
          if (after >= 0) for (const m of got.messages) { const a = decodeOsc(m.address, m.args); if (a) onAction(a); }
          after = got.seq;
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
    return () => { alive = false; };
  }, [oscFollow]); // eslint-disable-line react-hooks/exhaustive-deps

  const first = bank + 1;
  const lastStrip = Math.min(session.tracks.length, bank + 8);
  return (
    <details className="daw-surface">
      <summary>{t("Control surface (Mackie Control, HUI)")}{connected && prefs.input ? t(" · on") : ""}</summary>
      {!connected ? (
        <div className="daw-midi-learn-pick">
          <Button size="sm" onClick={() => void connect()}>{t("Connect a control surface")}</Button>
          <small className="daw-hint">{t("Motor faders, pan encoders, mute, solo, arm, select, transport and banks of eight tracks.")}</small>
        </div>
      ) : (
        <>
          <div className="daw-midi-learn-pick">
            <label className="daw-field">
              <span>{t("Protocol")}</span>
              <select aria-label={t("Surface protocol")} value={prefs.protocol} onChange={(e) => setPrefs({ ...prefs, protocol: e.target.value as SurfaceProtocol })}>
                <option value="mcu">{t("Mackie Control")}</option>
                <option value="hui">HUI</option>
              </select>
            </label>
            <label className="daw-field">
              <span>{t("From surface")}</span>
              <select aria-label={t("Surface input")} value={prefs.input} onChange={(e) => setPrefs({ ...prefs, input: e.target.value })}>
                <option value="">{t("None")}</option>
                {ports.inputs.map((p) => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
              </select>
            </label>
            <label className="daw-field">
              <span>{t("To surface")}</span>
              <select aria-label={t("Surface output")} value={prefs.output} onChange={(e) => setPrefs({ ...prefs, output: e.target.value })}>
                <option value="">{t("None")}</option>
                {ports.outputs.map((p) => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
              </select>
            </label>
          </div>
          <div className="daw-midi-learn-pick">
            <Button size="sm" disabled={bank === 0} onClick={() => { setBank(moveBank(bank, -8, session.tracks.length)); last.current = undefined; }}>{t("◀ Bank")}</Button>
            <small className="daw-hint" role="status">{session.tracks.length ? `Tracks ${first}–${lastStrip} on the surface` : t("No tracks yet")}</small>
            <Button size="sm" disabled={bank + 8 >= session.tracks.length} onClick={() => { setBank(moveBank(bank, 8, session.tracks.length)); last.current = undefined; }}>{t("Bank ▶")}</Button>
          </div>
        </>
      )}
      {status && <p className="daw-hint" role="status">{status}</p>}
      <div className="daw-midi-learn-pick">
        <label className="daw-field">
          <span>{t("OSC from a tablet or phone")}</span>
          <input type="checkbox" checked={oscFollow} onChange={(e) => setOscFollow(e.target.checked)} disabled={!osc?.enabled} />
        </label>
        {osc && !osc.enabled && (
          <Button size="sm" onClick={() => void putJson<NonNullable<typeof osc>>("/integrations/osc-in/settings", { enabled: true }).then(setOsc).catch((e) => setStatus(String(e?.message ?? e)))}>
            {t("Listen for OSC on UDP")}{" "}{osc.port}
          </Button>
        )}
        <small className="daw-hint">
          {osc?.enabled
            ? `${osc.running ? "Listening" : "Not listening"} on UDP ${osc.port}${osc.error ? ` (${osc.error})` : ""}. Send /audiotheca/track/1/volume, …/pan, …/mute, …/solo, …/arm, /audiotheca/master/volume and /audiotheca/transport/play|stop|record.`
            : t("Controller apps send OSC to the Audiotheca server; an admin turns the listener on.")}
        </small>
      </div>
    </details>
  );
}
