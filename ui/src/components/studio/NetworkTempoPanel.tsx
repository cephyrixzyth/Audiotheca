import { useEffect, useRef, useState } from "react";
import { configureStudioLink, fetchStudioLink } from "../../api/studioLink";
import { BeatClock, type LinkStatus } from "../../studio/networkTempo";
import type { ClockReading } from "../../studio/syncOut";
import "./eidolarium.css";

import { t } from "../../i18n";
const POLL_MS = 400;
/** Studio needs a moment to start; bar lines closer than this wait for the next one. */
const LEAD = 0.1;

/**
 * Network tempo sync: the server joins the shared tempo session on the local
 * network (browsers cannot), and Studio follows or leads its tempo and starts
 * on its bar lines.
 */
export function NetworkTempoPanel({ read, setTempo, start, stop }: {
  read: () => ClockReading;
  /** Sets the Studio tempo (one undo step). */
  setTempo: (bpm: number) => void;
  /** Starts Studio playback after `delay` seconds. */
  start: (delay: number) => void;
  stop: () => void;
}) {
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(true);
  const [transport, setTransport] = useState(false);
  const [beat, setBeat] = useState<number | null>(null);
  const clock = useRef(new BeatClock());
  const readRef = useRef(read);
  readRef.current = read;
  const actions = useRef({ setTempo, start, stop });
  actions.current = { setTempo, start, stop };
  const last = useRef<{ playing: boolean; bpm: number; netPlaying?: boolean } | null>(null);
  const opts = useRef({ follow, transport });
  opts.current = { follow, transport };

  useEffect(() => {
    let live = true;
    fetchStudioLink().then((s) => { if (live) setStatus(s); }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);

  const enabled = !!status?.enabled;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const timer = window.setInterval(async () => {
      const sent = performance.now();
      try {
        const s = await fetchStudioLink();
        const received = performance.now();
        if (!live) return;
        setStatus(s);
        if (!s.enabled || s.tempo === undefined || s.beat === undefined) return;
        clock.current.add({ tempo: s.tempo, beat: s.beat, quantum: s.quantum ?? 4, sent, received });
        setBeat(clock.current.beatAt(performance.now()));
        const studio = readRef.current();
        const prev = last.current;
        const { follow: following, transport: linked } = opts.current;
        if (following && Math.abs(studio.bpm - s.tempo) > 0.005) actions.current.setTempo(Math.round(s.tempo * 100) / 100);
        else if (!following && prev && Math.abs(prev.bpm - studio.bpm) > 0.005) await configureStudioLink({ tempo: studio.bpm });
        if (linked) {
          // Start and stop follow the network, and Studio's own starts and stops are shared.
          if (s.playing && prev?.netPlaying === false && !studio.playing) {
            const delay = clock.current.untilNextBar(performance.now(), LEAD);
            if (delay !== null) actions.current.start(delay);
          } else if (!s.playing && prev?.netPlaying && studio.playing) actions.current.stop();
          else if (prev && prev.playing !== studio.playing && studio.playing !== s.playing) await configureStudioLink({ playing: studio.playing });
        }
        last.current = { playing: readRef.current().playing, bpm: readRef.current().bpm, netPlaying: s.playing };
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }, POLL_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, [enabled]);

  async function toggle(on: boolean) {
    setError("");
    clock.current.clear();
    last.current = null;
    try {
      const studio = read();
      setStatus(await configureStudioLink(on ? { enabled: true, tempo: studio.bpm, quantum: Math.max(1, Math.round(studio.barQuarters)) } : { enabled: false }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function startOnBar() {
    const delay = clock.current.untilNextBar(performance.now(), LEAD);
    if (delay === null) return;
    start(delay);
  }

  const quantum = status?.quantum ?? 4;
  const inBar = beat === null ? null : ((beat % quantum) + quantum) % quantum;
  return (
    <details className="eidolarium-sends">
      <summary>
        {t("Network tempo sync")}
        {enabled && <span className="eidolarium-live">{status?.peers ?? 0} other {status?.peers === 1 ? "app" : "apps"}</span>}
      </summary>
      <p className="eidolarium-muted">
        {t("Shares one tempo and bar grid with music apps on the same local network that support Link. The Audiotheca server joins the session, so it must be on that network (in Docker, give the API container host networking).")}
      </p>
      {status && !status.available ? (
        <p className="eidolarium-muted">{t("The server needs the aalink package for this: run")}{" "}<code>{status.install}</code>{" "}{t("in its Python environment and restart it.")}</p>
      ) : (
        <div className="eidolarium-controls">
          <label className="eidolarium-check">
            <input type="checkbox" checked={enabled} disabled={!status} onChange={(e) => void toggle(e.target.checked)} />
            <span>{t("Join network tempo")}</span>
          </label>
          <label className="eidolarium-check">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            <span>{t("Follow the network tempo (off: Studio's tempo leads)")}</span>
          </label>
          <label className="eidolarium-check">
            <input type="checkbox" checked={transport} onChange={(e) => setTransport(e.target.checked)} />
            <span>{t("Start and stop together")}</span>
          </label>
          <button type="button" className="daw-button" disabled={!enabled || beat === null} onClick={startOnBar}>{t("Play on the next bar")}</button>
          {enabled && status?.tempo !== undefined && (
            <p role="status" className="eidolarium-muted">
              {status.tempo.toFixed(2)}{" "}{t("BPM · beat")}{" "}{inBar === null ? "–" : (Math.floor(inBar) + 1)} of {quantum}
              {clock.current.uncertainty !== null && ` · within ${Math.ceil(clock.current.uncertainty)} ms`}
            </p>
          )}
        </div>
      )}
      {error && <p role="alert" className="eidolarium-muted">{error}</p>}
    </details>
  );
}
