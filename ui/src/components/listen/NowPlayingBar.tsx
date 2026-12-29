import { useEffect, useState } from "react";
import { Button } from "../../ui";
import { setStarred } from "../../api/listen";
import { listenPlayer } from "./player";
import { Cover, usePlayerState, usePopClose } from "./shared";
import { EQ_FREQUENCIES, EQ_PRESETS, chapterAt, formatTime, type ReplayGainMode } from "./listenLogic";
import { CastMenu } from "./CastMenu";

interface Props {
  panel: "none" | "queue" | "lyrics";
  onPanel: (panel: "none" | "queue" | "lyrics") => void;
  onOpenAlbum: (id: string) => void;
}

const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const SLEEP = [15, 30, 45, 60, 90];

export function NowPlayingBar({ panel, onPanel, onOpenAlbum }: Props) {
  const state = usePlayerState();
  const player = listenPlayer();
  const track = state.queue[state.index];
  const s = state.settings;
  const [pop, setPop] = useState<"none" | "eq" | "more">("none");
  const [scrub, setScrub] = useState<number | null>(null);
  const position = scrub ?? state.position;
  const duration = state.duration || track?.duration || 0;
  const chapters = Array.isArray(track?.chapters) ? track.chapters : [];
  const chapter = chapters.length ? chapterAt(chapters, position) : -1;
  const book = !!track && (track.audiobook > 0 || track.id.startsWith("pe-"));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (e.code === "Space" && !e.ctrlKey && !e.metaKey && document.querySelector(".listen-workspace")) {
        e.preventDefault();
        player.toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [player]);

  if (!track && !state.radio) {
    return <footer className="listen-bar empty"><span>Pick an album or song to start listening.</span></footer>;
  }

  return (
    <footer className="listen-bar" aria-label="Now playing">
      <div className="listen-bar-track">
        {track && !state.radio ? (
          <>
            <button type="button" className="listen-bar-cover" onClick={() => onOpenAlbum(track.album_id)} aria-label={`Open ${track.album}`}>
              <Cover id={track.album_id} size={120} label={track.album} />
            </button>
            <div>
              <strong>{track.title}</strong>
              <small>{track.artist} · {track.album}</small>
              {chapter >= 0 && <small className="listen-chapter">Chapter: {chapters[chapter].title}</small>}
            </div>
            <button type="button" className="listen-icon-btn" aria-pressed={track.starred} aria-label={track.starred ? "Unlove" : "Love"}
              onClick={() => { void setStarred([track.id], !track.starred); track.starred = !track.starred; }}>{track.starred ? "♥" : "♡"}</button>
          </>
        ) : (
          <div><strong>{state.radio?.name}</strong><small>Internet radio</small></div>
        )}
      </div>
      <div className="listen-bar-center">
        <div className="listen-transport">
          <button type="button" className="listen-icon-btn" aria-pressed={s.shuffle} aria-label="Shuffle" title="Shuffle" onClick={() => player.toggleShuffle()}>⤮</button>
          {book && <button type="button" className="listen-icon-btn" aria-label="Back 15 seconds" onClick={() => player.skip(-15)}>↺15</button>}
          <button type="button" className="listen-icon-btn" aria-label="Previous" onClick={() => void player.previous()}>⏮</button>
          <button type="button" className="listen-play" aria-label={state.playing ? "Pause" : "Play"} onClick={() => player.toggle()}>
            {state.buffering ? "…" : state.playing ? "❚❚" : "▶"}
          </button>
          <button type="button" className="listen-icon-btn" aria-label="Next" onClick={() => void player.next()}>⏭</button>
          {book && <button type="button" className="listen-icon-btn" aria-label="Forward 30 seconds" onClick={() => player.skip(30)}>30↻</button>}
          <button type="button" className="listen-icon-btn" aria-pressed={s.repeat !== "off"} aria-label={`Repeat: ${s.repeat}`} title={`Repeat: ${s.repeat}`} onClick={() => player.cycleRepeat()}>
            {s.repeat === "one" ? "🔂" : "🔁"}
          </button>
        </div>
        {!state.radio && (
          <div className="listen-seek">
            <span>{formatTime(position)}</span>
            <div className="listen-seek-track">
              {chapters.map((c, i) => duration > 0 && <i key={i} className="listen-chapter-tick" style={{ left: `${(c.start / duration) * 100}%` }} title={c.title} />)}
              <input type="range" min={0} max={Math.max(1, duration)} step={0.1} value={Math.min(position, duration)} aria-label="Seek"
                onChange={(e) => setScrub(Number(e.target.value))}
                onPointerUp={() => { if (scrub !== null) player.seek(scrub); setScrub(null); }}
                onKeyUp={() => { if (scrub !== null) player.seek(scrub); setScrub(null); }} />
            </div>
            <span>{formatTime(duration)}</span>
          </div>
        )}
        {state.error && <small className="listen-error" role="status">{state.error}</small>}
      </div>
      <div className="listen-bar-right">
        <button type="button" className="listen-icon-btn" aria-pressed={panel === "lyrics"} title="Lyrics" aria-label="Lyrics" onClick={() => onPanel(panel === "lyrics" ? "none" : "lyrics")}>❝</button>
        <button type="button" className="listen-icon-btn" aria-pressed={panel === "queue"} title="Queue" aria-label="Queue" onClick={() => onPanel(panel === "queue" ? "none" : "queue")}>☰</button>
        <button type="button" className="listen-icon-btn" aria-pressed={pop === "eq"} title="Equalizer and sound" aria-label="Equalizer" onClick={() => setPop(pop === "eq" ? "none" : "eq")}>🎚</button>
        <CastMenu />
        <button type="button" className="listen-icon-btn" aria-pressed={pop === "more"} title="Speed, sleep timer, output" aria-label="More playback options" onClick={() => setPop(pop === "more" ? "none" : "more")}>⋯</button>
        <button type="button" className="listen-icon-btn" aria-label={s.muted ? "Unmute" : "Mute"} onClick={() => player.updateSettings({ muted: !s.muted })}>{s.muted || s.volume === 0 ? "🔇" : "🔊"}</button>
        <input type="range" min={0} max={1} step={0.01} value={s.volume} aria-label="Volume" className="listen-volume"
          onChange={(e) => player.updateSettings({ volume: Number(e.target.value), muted: false })} />
      </div>
      {pop === "eq" && <EqPopover onClose={() => setPop("none")} />}
      {pop === "more" && <MorePopover onClose={() => setPop("none")} />}
    </footer>
  );
}

function EqPopover({ onClose }: { onClose: () => void }) {
  const state = usePlayerState();
  const player = listenPlayer();
  const s = state.settings;
  const ref = usePopClose(onClose);
  const label = (f: number) => (f >= 1000 ? `${f / 1000}k` : String(f));
  const [custom, setCustom] = useState<Record<string, number[]>>(() => {
    try { return JSON.parse(localStorage.getItem("audiotheca.listen.eqPresets") || "{}"); } catch { return {}; }
  });
  const presets = { ...EQ_PRESETS, ...custom };
  return (
    <div className="listen-pop eq" ref={ref} role="dialog" aria-label="Equalizer and sound">
      <header>
        <label><input type="checkbox" checked={s.eqEnabled} onChange={(e) => player.updateSettings({ eqEnabled: e.target.checked })} /> Equalizer</label>
        <select aria-label="EQ preset" value={s.eqPreset in presets ? s.eqPreset : ""} onChange={(e) => {
          const gains = presets[e.target.value];
          if (gains) player.updateSettings({ eq: gains.slice(), eqPreset: e.target.value, eqEnabled: true });
        }}>
          <option value="">Custom</option>
          {Object.keys(presets).map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <Button size="sm" onClick={() => {
          const name = window.prompt("Save these EQ settings as");
          if (!name) return;
          const next = { ...custom, [name]: s.eq.slice() };
          setCustom(next);
          localStorage.setItem("audiotheca.listen.eqPresets", JSON.stringify(next));
          player.updateSettings({ eqPreset: name });
        }}>Save preset</Button>
      </header>
      <div className="listen-eq-bands">
        <div className="listen-eq-band">
          <input type="range" min={-12} max={12} step={0.5} value={s.preampDb} aria-label="Preamp" disabled={!s.eqEnabled}
            onChange={(e) => player.updateSettings({ preampDb: Number(e.target.value) })} />
          <small>Pre</small><small>{s.preampDb > 0 ? "+" : ""}{s.preampDb}</small>
        </div>
        {EQ_FREQUENCIES.map((f, i) => (
          <div key={f} className="listen-eq-band">
            <input type="range" min={-12} max={12} step={0.5} value={s.eq[i] ?? 0} aria-label={`${label(f)} Hz`} disabled={!s.eqEnabled}
              onChange={(e) => { const eq = s.eq.slice(); eq[i] = Number(e.target.value); player.updateSettings({ eq, eqPreset: "" }); }} />
            <small>{label(f)}</small><small>{(s.eq[i] ?? 0) > 0 ? "+" : ""}{s.eq[i] ?? 0}</small>
          </div>
        ))}
      </div>
      <div className="listen-eq-opts">
        <label>Volume levelling (ReplayGain)
          <select value={s.replayGain} onChange={(e) => player.updateSettings({ replayGain: e.target.value as ReplayGainMode })}>
            <option value="auto">Auto: album gain inside an album</option>
            <option value="track">Track gain</option>
            <option value="album">Album gain</option>
            <option value="off">Off</option>
          </select>
        </label>
        <label>Untagged songs
          <select value={s.replayGainFallbackDb} onChange={(e) => player.updateSettings({ replayGainFallbackDb: Number(e.target.value) })}>
            {[0, -3, -6, -9].map((v) => <option key={v} value={v}>{v} dB</option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={s.preventClipping} onChange={(e) => player.updateSettings({ preventClipping: e.target.checked })} /> Keep peaks from clipping</label>
        <label>Crossfade
          <select value={s.crossfadeS} onChange={(e) => player.updateSettings({ crossfadeS: Number(e.target.value) })}>
            <option value={0}>Off (gapless)</option>
            {[1, 2, 3, 5, 8, 12].map((v) => <option key={v} value={v}>{v} s</option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={s.gapless} onChange={(e) => player.updateSettings({ gapless: e.target.checked })} /> Gapless playback</label>
        <label><input type="checkbox" checked={s.monoDownmix} onChange={(e) => player.updateSettings({ monoDownmix: e.target.checked })} /> Mono</label>
        <label>Balance
          <input type="range" min={-1} max={1} step={0.05} value={s.balance} onChange={(e) => player.updateSettings({ balance: Number(e.target.value) })} onDoubleClick={() => player.updateSettings({ balance: 0 })} />
        </label>
      </div>
    </div>
  );
}

function MorePopover({ onClose }: { onClose: () => void }) {
  const state = usePlayerState();
  const player = listenPlayer();
  const s = state.settings;
  const ref = usePopClose(onClose);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices?.().then((all) => setDevices(all.filter((d) => d.kind === "audiooutput"))).catch(() => undefined);
  }, []);
  const sleepLeft = state.sleepAt && state.sleepAt > 0 ? Math.max(0, Math.round((state.sleepAt - Date.now()) / 60000)) : null;
  return (
    <div className="listen-pop more" ref={ref} role="dialog" aria-label="Playback options">
      <div className="listen-pop-grid">
        <label>Speed
          <select value={s.speed} onChange={(e) => player.updateSettings({ speed: Number(e.target.value) })}>
            {SPEEDS.map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
        <label>Sleep timer
          <select value={state.sleepAt === -1 ? "end" : sleepLeft !== null ? "on" : ""} onChange={(e) => {
            const v = e.target.value;
            player.setSleepTimer(v === "" ? null : v === "end" ? "end" : Number(v));
          }}>
            <option value="">Off</option>
            {sleepLeft !== null && <option value="on">{sleepLeft} min left</option>}
            {SLEEP.map((m) => <option key={m} value={m}>{m} minutes</option>)}
            <option value="end">End of this song</option>
          </select>
        </label>
        <label>Streaming quality
          <select value={s.maxBitrate} onChange={(e) => player.updateSettings({ maxBitrate: Number(e.target.value) })}>
            <option value={0}>Original files</option>
            {[320, 256, 192, 128, 96, 64].map((v) => <option key={v} value={v}>Up to {v} kbps (converted on the server)</option>)}
          </select>
        </label>
        <label>Output
          <select value={s.outputDevice} onChange={(e) => player.updateSettings({ outputDevice: e.target.value })}
            onFocus={() => { if (!devices.some((d) => d.label)) void navigator.mediaDevices?.getUserMedia?.({ audio: true }).then((st) => { st.getTracks().forEach((t) => t.stop()); return navigator.mediaDevices.enumerateDevices(); }).then((all) => all && setDevices(all.filter((d) => d.kind === "audiooutput"))).catch(() => undefined); }}>
            <option value="">System default</option>
            {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Output ${d.deviceId.slice(0, 6)}`}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}
