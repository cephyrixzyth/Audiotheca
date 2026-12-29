import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import {
  castControl,
  castPlay,
  fetchCast,
  fetchCastDevices,
  fetchSnapcast,
  saveCastSettings,
  snapcastControl,
  snapcastPlay,
  snapcastTransport,
  type CastDevice,
  type CastOverview,
  type ListenStatus,
  type RendererStatus,
  type SnapcastOverview,
} from "../../api/listen";
import { listenPlayer } from "./player";
import { usePlayerState, usePopClose } from "./shared";
import { formatTime } from "./listenLogic";

import { t } from "../../i18n";
/* Browser-side casting. Chrome and Edge expose Chromecast through the Remote
   Playback API; Safari exposes AirPlay through its own picker. */
interface RemotePlaybackLike {
  state: "disconnected" | "connecting" | "connected";
  prompt(): Promise<void>;
  watchAvailability?(cb: (available: boolean) => void): Promise<number>;
  cancelWatchAvailability?(id?: number): Promise<void>;
}
type CastableAudio = HTMLAudioElement & {
  remote?: RemotePlaybackLike;
  webkitShowPlaybackTargetPicker?: () => void;
};

function castable(): CastableAudio {
  return listenPlayer().activeElement() as CastableAudio;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function CastMenu() {
  const [open, setOpen] = useState(false);
  const [busyDevice, setBusyDevice] = useState("");
  const close = useCallback(() => setOpen(false), []);
  const [active, setActive] = useState<RendererStatus | null>(null);
  return (
    <>
      <button type="button" className={`listen-icon-btn${active ? " live" : ""}`} aria-pressed={open} title={active ? `Playing on ${active.name}` : t("Play on another device")}
        aria-label={t("Play on another device")} onClick={() => setOpen(!open)}>📡</button>
      {open && <CastPopover onClose={close} busyDevice={busyDevice} setBusyDevice={setBusyDevice} onActive={setActive} />}
    </>
  );
}

function CastPopover({ onClose, busyDevice, setBusyDevice, onActive }: {
  onClose: () => void;
  busyDevice: string;
  setBusyDevice: (id: string) => void;
  onActive: (status: RendererStatus | null) => void;
}) {
  const ref = usePopClose(onClose);
  const state = usePlayerState();
  const player = listenPlayer();
  const [devices, setDevices] = useState<CastDevice[]>([]);
  const [snap, setSnap] = useState<SnapcastOverview | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const audio = castable();
  const [remoteState, setRemoteState] = useState(audio.remote?.state ?? "disconnected");

  const load = useCallback(async (refresh = false) => {
    setSearching(true);
    try {
      const [found, snapcast] = await Promise.all([fetchCastDevices(refresh), fetchSnapcast().catch(() => null)]);
      setDevices(found.devices);
      setSnap(snapcast);
      onActive(found.devices.find((d) => d.session && d.session.state === "PLAYING")?.session ?? null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSearching(false);
    }
  }, [onActive]);

  useEffect(() => { void load(false); }, [load]);

  // Keep speaker status fresh while the menu is open.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (devices.some((d) => d.session)) void fetchCastDevices(false).then((r) => setDevices(r.devices)).catch(() => undefined);
      if (snap?.configured) void fetchSnapcast().then(setSnap).catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(id);
  }, [devices, snap?.configured]);

  useEffect(() => {
    const remote = audio.remote;
    if (!remote) return;
    const update = () => setRemoteState(remote.state);
    const target = remote as unknown as EventTarget;
    target.addEventListener("connect", update);
    target.addEventListener("connecting", update);
    target.addEventListener("disconnect", update);
    return () => {
      target.removeEventListener("connect", update);
      target.removeEventListener("connecting", update);
      target.removeEventListener("disconnect", update);
    };
  }, [audio]);

  const queueIds = state.queue.map((t) => t.id);
  const sendTo = async (device: CastDevice) => {
    if (!queueIds.length) { setError("Queue some songs first."); return; }
    setBusyDevice(device.id);
    setError("");
    try {
      const status = await castPlay(device.id, queueIds, Math.max(0, state.index), state.position);
      player.pause();
      setDevices((list) => list.map((d) => (d.id === device.id ? { ...d, session: status } : d)));
      onActive(status);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyDevice("");
    }
  };

  const control = async (device: CastDevice, action: string, value?: number) => {
    try {
      const status = await castControl(device.id, action, value);
      setDevices((list) => list.map((d) => (d.id === device.id ? { ...d, session: status } : d)));
      if (action === "stop") onActive(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const bringBack = async (device: CastDevice) => {
    const session = device.session;
    await control(device, "stop");
    if (session && session.index >= 0 && state.queue[session.index]) {
      void player.playQueue(state.queue, session.index, session.position);
    }
  };

  const browserCast = async () => {
    setError("");
    try {
      if (audio.remote) await audio.remote.prompt();
      else if (audio.webkitShowPlaybackTargetPicker) audio.webkitShowPlaybackTargetPicker();
      else setError("This browser has no cast button. Chrome and Edge cast to Chromecast; Safari sends to AirPlay.");
    } catch (e) {
      const text = errorText(e);
      if (!/abort|cancel/i.test(text)) setError(text.includes("NotSupported") || text.includes("not supported") ? "No cast devices were found by the browser." : text);
    }
  };

  return (
    <div className="listen-pop cast" ref={ref} role="dialog" aria-label={t("Play on another device")}>
      <header>
        <strong>{t("Play on")}</strong>
        <Button size="sm" onClick={() => void load(true)} disabled={searching}>{searching ? t("Searching…") : t("Search again")}</Button>
      </header>

      <section>
        <h4>{t("This browser")}</h4>
        <p className="listen-hint">{t("Chromecast (Chrome, Edge) or AirPlay (Safari). The device streams straight from this server.")}</p>
        <Button size="sm" onClick={() => void browserCast()}>
          {remoteState === "connected" ? t("Casting from this browser. Change…") : remoteState === "connecting" ? t("Connecting…") : t("Cast or AirPlay…")}
        </Button>
      </section>

      <section>
        <h4>{t("Speakers on the network (UPnP / DLNA)")}</h4>
        {!devices.length && <p className="listen-hint">{searching ? t("Looking for speakers…") : t("No speakers answered. Add one by address in Listen settings if it is on another subnet.")}</p>}
        <ul className="listen-device-list">
          {devices.map((device) => {
            const s = device.session;
            const live = s && s.state !== "STOPPED" && s.state !== "NO_MEDIA_PRESENT";
            return (
              <li key={device.id} className={live ? "live" : ""}>
                <div className="listen-device-name">
                  <strong>{device.name}</strong>
                  <small>{[device.manufacturer, device.model].filter(Boolean).join(" ")}</small>
                </div>
                {live && s ? (
                  <div className="listen-device-controls">
                    <small>{s.track ? `${s.track.title} · ${s.track.artist}` : s.state} {s.duration ? `${formatTime(s.position)} / ${formatTime(s.duration)}` : ""}</small>
                    <div>
                      <button type="button" className="listen-icon-btn" aria-label={t("Previous")} onClick={() => void control(device, "previous")}>⏮</button>
                      {s.state === "PLAYING"
                        ? <button type="button" className="listen-icon-btn" aria-label={t("Pause")} onClick={() => void control(device, "pause")}>⏸</button>
                        : <button type="button" className="listen-icon-btn" aria-label={t("Play")} onClick={() => void control(device, "play")}>▶</button>}
                      <button type="button" className="listen-icon-btn" aria-label={t("Next")} onClick={() => void control(device, "next")}>⏭</button>
                      <button type="button" className="listen-icon-btn" aria-label={t("Stop")} onClick={() => void control(device, "stop")}>⏹</button>
                      {device.volume_control && s.volume !== null && s.volume >= 0 && (
                        <input type="range" min={0} max={100} value={s.volume} aria-label={`${device.name} volume`}
                          onChange={(e) => void control(device, "volume", Number(e.target.value))} />
                      )}
                      <Button size="sm" onClick={() => void bringBack(device)}>{t("Play here")}</Button>
                    </div>
                    {s.error && <small className="listen-error">{s.error}</small>}
                  </div>
                ) : (
                  <Button size="sm" disabled={busyDevice === device.id || !queueIds.length} onClick={() => void sendTo(device)}>
                    {busyDevice === device.id ? t("Sending…") : t("Play queue here")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {snap?.configured && <SnapcastSection snap={snap} setSnap={setSnap} queueIds={queueIds} onError={setError} />}

      {error && <p className="listen-error" role="alert">{error}</p>}
    </div>
  );
}

function SnapcastSection({ snap, setSnap, queueIds, onError }: {
  snap: SnapcastOverview;
  setSnap: (s: SnapcastOverview) => void;
  queueIds: string[];
  onError: (text: string) => void;
}) {
  const state = usePlayerState();
  const player = listenPlayer();
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setSnap(await fetchSnapcast());
    } catch (e) {
      onError(errorText(e));
    }
  };
  const playing = snap.playing;
  return (
    <section>
      <h4>{t("Rooms (Snapcast)")}</h4>
      {snap.error && <p className="listen-error">{snap.error}</p>}
      <div className="listen-snap-transport">
        {playing.playing ? (
          <>
            <small>{playing.track ? `${playing.track.title} · ${playing.track.artist}` : t("Playing")}</small>
            <button type="button" className="listen-icon-btn" aria-label={t("Previous")} onClick={() => void run(() => snapcastTransport("previous"))}>⏮</button>
            <button type="button" className="listen-icon-btn" aria-label={t("Next")} onClick={() => void run(() => snapcastTransport("next"))}>⏭</button>
            <button type="button" className="listen-icon-btn" aria-label={t("Stop")} onClick={() => void run(() => snapcastTransport("stop"))}>⏹</button>
          </>
        ) : (
          <Button size="sm" disabled={!queueIds.length} onClick={() => void run(async () => {
            await snapcastPlay(queueIds, Math.max(0, state.index), state.position);
            player.pause();
          })}>{t("Play queue in rooms")}</Button>
        )}
        {playing.error && <small className="listen-error">{playing.error}</small>}
      </div>
      {snap.groups.map((group) => (
        <div key={group.id} className="listen-snap-group">
          <header>
            <strong>{group.name || group.clients.map((c) => c.name).join(", ") || t("Group")}</strong>
            <select aria-label={t("Source")} value={group.stream_id} onChange={(e) => void run(() => snapcastControl("group_stream", group.id, e.target.value))}>
              {snap.streams.map((s) => <option key={s.id} value={s.id}>{s.id}{s.status === "playing" ? " ▶" : ""}</option>)}
            </select>
            <label><input type="checkbox" checked={group.muted} onChange={(e) => void run(() => snapcastControl("group_mute", group.id, e.target.checked))} />{" "}{t("Mute")}</label>
          </header>
          {group.clients.map((client) => (
            <div key={client.id} className={`listen-snap-client${client.connected ? "" : " muted"}`}>
              <span>{client.name}{client.connected ? "" : t(" (offline)")}</span>
              <input type="range" min={0} max={100} value={client.volume} aria-label={`${client.name} volume`}
                onChange={(e) => void run(() => snapcastControl("client_volume", client.id, Number(e.target.value)))} />
              <button type="button" className="listen-icon-btn" aria-label={client.muted ? `Unmute ${client.name}` : `Mute ${client.name}`}
                onClick={() => void run(() => snapcastControl("client_mute", client.id, !client.muted))}>{client.muted ? "🔇" : "🔊"}</button>
              <label className="listen-snap-latency">{t("Delay")}
                <input type="number" min={-1000} max={1000} step={10} defaultValue={client.latency} aria-label={`${client.name} delay in ms`}
                  onBlur={(e) => void run(() => snapcastControl("client_latency", client.id, Number(e.target.value)))} /> ms
              </label>
              <select aria-label={`Move ${client.name} to group`} value={group.id} onChange={(e) => {
                const target = snap.groups.find((g) => g.id === e.target.value);
                if (target) void run(() => snapcastControl("group_clients", target.id, [...target.clients.map((c) => c.id), client.id]));
              }}>
                {snap.groups.map((g) => <option key={g.id} value={g.id}>{g.name || g.clients.map((c) => c.name).join(", ") || g.id.slice(0, 6)}</option>)}
              </select>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

/** Speaker settings in Listen settings: how speakers reach the server, Snapcast, the DLNA server. */
export function CastSettings({ status }: { status: ListenStatus; onChanged: () => void }) {
  const admin = status.is_admin;
  const [data, setData] = useState<CastOverview | null>(null);
  const [draft, setDraft] = useState({ lan_url: "", manual: "", snapcast_host: "", snapcast_control_port: 1705, snapcast_stream_port: 4953, snapcast_stream_name: "Audiotheca", compat_mp3: false, dlna_name: "Audiotheca" });
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const got = await fetchCast();
      setData(got);
      const s = got.settings;
      setDraft({
        lan_url: s.lan_url, manual: s.manual_renderers.join("\n"), snapcast_host: s.snapcast_host,
        snapcast_control_port: s.snapcast_control_port, snapcast_stream_port: s.snapcast_stream_port,
        snapcast_stream_name: s.snapcast_stream_name, compat_mp3: s.compat_mp3, dlna_name: s.dlna_name,
      });
    } catch (e) {
      setMessage(errorText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (extra: { dlna_enabled?: boolean } = {}) => {
    setMessage("");
    try {
      const saved = await saveCastSettings({
        lan_url: draft.lan_url, manual_renderers: draft.manual.split(/\s+/).filter(Boolean), snapcast_host: draft.snapcast_host,
        snapcast_control_port: Number(draft.snapcast_control_port), snapcast_stream_port: Number(draft.snapcast_stream_port),
        snapcast_stream_name: draft.snapcast_stream_name, compat_mp3: draft.compat_mp3, dlna_name: draft.dlna_name, ...extra,
      });
      setData((d) => (d ? { ...d, ...saved } : d));
      setMessage(saved.dlna.error || "Saved.");
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  if (!data) return null;
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <section className="listen-card-block">
      <h3>{t("Speakers and rooms")}</h3>
      <p>{t("Send the queue to network speakers, TVs and receivers (UPnP / DLNA), to Snapcast rooms, or let them browse the library as a DLNA media server. In Docker the container needs host networking (or its own LAN address) for speakers to be found automatically.")}</p>
      <div className="listen-form-grid">
        <label>{t("Address speakers use to reach this server")}
          <input value={draft.lan_url} disabled={!admin} placeholder={data.suggested_lan_url} onChange={(e) => set({ lan_url: e.target.value })} />
          <small>{t("For example http://192.168.1.10:4210. Leave empty to use the address this page was opened with.")}</small>
        </label>
        <label>{t("Speakers added by address (one description URL per line)")}
          <textarea rows={2} value={draft.manual} disabled={!admin} placeholder="http://192.168.1.40:49152/description.xml" onChange={(e) => set({ manual: e.target.value })} />
        </label>
        <label><input type="checkbox" checked={draft.compat_mp3} disabled={!admin} onChange={(e) => set({ compat_mp3: e.target.checked })} />{" "}{t("Send MP3 to speakers (for speakers that can't play FLAC, Opus or ALAC)")}</label>
        <label>{t("Snapcast server")}
          <input value={draft.snapcast_host} disabled={!admin} placeholder="snapserver.local" onChange={(e) => set({ snapcast_host: e.target.value })} />
        </label>
        <label>{t("Control port")}
          <input type="number" value={draft.snapcast_control_port} disabled={!admin} onChange={(e) => set({ snapcast_control_port: Number(e.target.value) })} />
        </label>
        <label>{t("Audio input port")}
          <input type="number" value={draft.snapcast_stream_port} disabled={!admin} onChange={(e) => set({ snapcast_stream_port: Number(e.target.value) })} />
          <small>{t("Add a TCP source to snapserver.conf: source = tcp://0.0.0.0:")}{draft.snapcast_stream_port}{t("?name=")}{draft.snapcast_stream_name}{"&mode=server&sampleformat=48000:16:2"}</small>
        </label>
        <label>{t("DLNA server name")}
          <input value={draft.dlna_name} disabled={!admin} onChange={(e) => set({ dlna_name: e.target.value })} />
        </label>
      </div>
      <p>{t("DLNA media server:")}{" "}{data.dlna.enabled ? (data.dlna.running ? t("on, answering on the local network") : t("on, not running")) : "off"}{data.dlna.error ? `. ${data.dlna.error}` : ""}</p>
      {admin && (
        <div className="listen-actions">
          <Button onClick={() => void save()}>{t("Save")}</Button>
          <Button onClick={() => void save({ dlna_enabled: !data.dlna.enabled })}>{data.dlna.enabled ? t("Turn DLNA server off") : t("Turn DLNA server on")}</Button>
        </div>
      )}
      {!admin && <p className="listen-hint">{t("Only an admin can change these.")}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
