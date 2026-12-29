import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { EidolariumSend, type SendState } from "../../studio/eidolarium";
import "./eidolarium.css";

export type { TapOption } from "../../studio/eidolariumTaps";
import type { TapOption } from "../../studio/eidolariumTaps";

import { t } from "../../i18n";
type Row = {
  key: number;
  source: string;
  trim: number;
  stereo: boolean;
  state: SendState;
  offer: string;
  answer: string;
  message: string;
};

type Saved = Pick<Row, "source" | "trim" | "stereo">;

const STATE_TEXT: Record<SendState, string> = {
  idle: "Not paired",
  offering: "Preparing the offer…",
  waiting: "Waiting for Eidolarium's answer",
  connecting: "Connecting…",
  connected: "Sending",
  failed: "Connection lost. Create a new offer to pair again.",
  closed: "Stopped",
};

function load(key: string, fallback: string): Saved[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(parsed)) {
      const rows = parsed.flatMap((r: Partial<Saved> | null) =>
        r && typeof r.source === "string" && typeof r.trim === "number" && Number.isFinite(r.trim)
          ? [{ source: r.source, trim: Math.max(0, Math.min(4, r.trim)), stereo: r.stereo !== false }] : []);
      if (rows.length) return rows.slice(0, 8);
    }
  } catch {
    /* Optional preference. */
  }
  return [{ source: fallback, trim: 1, stereo: true }];
}

let nextKey = 1;

/**
 * Sends one or more points in a mix to Eidolarium. Each row is its own
 * connection with its own source and level; the source can be changed while
 * a row is sending, without pairing again.
 */
export function EidolariumSends({ heading, options, storageKey, getContext, attach, rewire }: {
  heading: string;
  options: TapOption[];
  storageKey: string;
  /** The audio context the sources live in (created on demand). */
  getContext: () => AudioContext;
  /** Connects a source to `input`; returns a function that disconnects it. */
  attach: (source: string, input: AudioNode) => () => void;
  /** Changes when the sources were rebuilt (decks taken away and added back): live sends connect again. */
  rewire?: string;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>(() =>
    load(storageKey, options[0]?.value ?? "master").map((r) => ({ ...r, key: nextKey++, state: "idle", offer: "", answer: "", message: "" })));
  const sends = useRef(new Map<number, { send: EidolariumSend; context: AudioContext; source: string; detach: () => void }>());
  const supported = typeof RTCPeerConnection !== "undefined";

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(rows.map(({ source, trim, stereo }) => ({ source, trim, stereo }))));
    } catch {
      /* Optional preference. */
    }
  }, [rows, storageKey]);

  useEffect(() => {
    const live = sends.current;
    return () => {
      for (const s of live.values()) {
        s.detach();
        s.send.dispose();
      }
      live.clear();
    };
  }, []);

  const wired = useRef(rewire);
  const attachNow = useRef(attach);
  attachNow.current = attach;
  useEffect(() => {
    if (wired.current === rewire) return;
    wired.current = rewire;
    for (const live of sends.current.values()) {
      live.detach();
      live.detach = attachNow.current(live.source, live.send.input);
    }
  }, [rewire]);

  function patch(key: number, change: Partial<Row>) {
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }

  function release(key: number) {
    const s = sends.current.get(key);
    if (!s) return;
    s.detach();
    s.send.dispose();
    sends.current.delete(key);
  }

  function ensure(row: Row) {
    const context = getContext();
    const existing = sends.current.get(row.key);
    if (existing && existing.context === context && existing.send.state !== "closed") return existing.send;
    release(row.key);
    const send = new EidolariumSend(context, { stereo: row.stereo, onState: (state) => patch(row.key, { state }) });
    send.setTrim(row.trim);
    sends.current.set(row.key, { send, context, source: row.source, detach: attach(row.source, send.input) });
    return send;
  }

  async function makeOffer(row: Row) {
    patch(row.key, { message: "", offer: "", answer: "" });
    try {
      release(row.key);
      const send = ensure(row);
      if (getContext().state === "suspended") await getContext().resume().catch(() => undefined);
      const offer = await send.offer();
      patch(row.key, { offer });
      try {
        await navigator.clipboard?.writeText(offer);
        patch(row.key, { message: "Offer copied. Paste it into Eidolarium under Stage › Pair Audiotheca master." });
      } catch {
        patch(row.key, { message: "Copy the offer and paste it into Eidolarium under Stage › Pair Audiotheca master." });
      }
    } catch (error) {
      patch(row.key, { message: error instanceof Error ? error.message : String(error) });
    }
  }

  async function connect(row: Row) {
    const live = sends.current.get(row.key);
    if (!live) return patch(row.key, { message: "Create an offer first." });
    try {
      await live.send.accept(row.answer);
      patch(row.key, { message: "" });
    } catch (error) {
      patch(row.key, { message: error instanceof Error ? error.message : String(error) });
    }
  }

  function reroute(row: Row, source: string) {
    patch(row.key, { source });
    const live = sends.current.get(row.key);
    if (!live) return;
    live.detach();
    live.source = source;
    live.detach = attach(source, live.send.input);
  }

  function stop(row: Row) {
    release(row.key);
    patch(row.key, { state: "closed", offer: "", answer: "", message: "" });
  }

  function remove(row: Row) {
    release(row.key);
    setRows((list) => list.filter((r) => r.key !== row.key));
  }

  const groups = [...new Set(options.map((o) => o.group))];
  const known = new Set(options.map((o) => o.value));
  const live = rows.filter((r) => r.state === "connected").length;

  return (
    <details className="eidolarium-sends" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {heading}
        {live > 0 && <span className="eidolarium-live">{live === 1 ? t("1 send live") : `${live} sends live`}</span>}
      </summary>
      {!supported ? (
        <p className="eidolarium-muted">{t("This browser cannot make WebRTC connections, so it cannot send to Eidolarium.")}</p>
      ) : (
        <>
          <p className="eidolarium-muted">
            {t("Feed Eidolarium's audio input from any point in this mix. Each send is its own connection: create an offer, paste it into Eidolarium (Stage › Pair Audiotheca master), then paste its answer back here. You can change a send's source while it is live without pairing again.")}
          </p>
          <ol className="eidolarium-rows">
            {rows.map((row, index) => {
              const busy = row.state === "offering" || row.state === "connecting";
              return (
                <li key={row.key} className="eidolarium-row" data-state={row.state}>
                  <div className="eidolarium-controls">
                    <label>
                      <span>{t("Send")}{" "}{index + 1} source</span>
                      <select value={row.source} onChange={(e) => reroute(row, e.target.value)}>
                        {!known.has(row.source) && <option value={row.source}>{t("Unavailable source")}</option>}
                        {groups.map((group) => (
                          <optgroup key={group} label={group}>
                            {options.filter((o) => o.group === group).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>{t("Level")}{" "}{Math.round(20 * Math.log10(Math.max(row.trim, 0.001)))}{" "}{t("dB")}</span>
                      <input type="range" min={0} max={2} step={0.01} value={row.trim}
                        onChange={(e) => {
                          const trim = Number(e.target.value);
                          patch(row.key, { trim });
                          sends.current.get(row.key)?.send.setTrim(trim);
                        }} />
                    </label>
                    <label className="eidolarium-check">
                      <input type="checkbox" checked={row.stereo} disabled={row.state !== "idle" && row.state !== "closed" && row.state !== "failed"}
                        onChange={(e) => patch(row.key, { stereo: e.target.checked })} />
                      <span>{t("High-quality stereo")}</span>
                    </label>
                    <span className="eidolarium-state" role="status">{STATE_TEXT[row.state]}</span>
                  </div>
                  <div className="eidolarium-actions">
                    <Button size="sm" disabled={busy} onClick={() => void makeOffer(row)}>
                      {row.state === "connected" ? t("Pair again") : t("Create offer")}
                    </Button>
                    {row.state !== "idle" && row.state !== "closed" && <Button size="sm" onClick={() => stop(row)}>{t("Stop send")}</Button>}
                    {rows.length > 1 && <Button size="sm" variant="ghost" onClick={() => remove(row)}>{t("Remove")}</Button>}
                  </div>
                  {row.offer && row.state === "waiting" && (
                    <div className="eidolarium-pairing">
                      <label>
                        <span>{t("Offer for Eidolarium")}</span>
                        <textarea readOnly rows={3} value={row.offer} onFocus={(e) => e.currentTarget.select()} />
                      </label>
                      <label>
                        <span>{t("Answer from Eidolarium")}</span>
                        <textarea rows={3} value={row.answer} placeholder={t("Paste Eidolarium's answer here")}
                          onChange={(e) => patch(row.key, { answer: e.target.value })} />
                      </label>
                      <Button size="sm" variant="primary" disabled={!row.answer.trim()} onClick={() => void connect(row)}>{t("Connect")}</Button>
                    </div>
                  )}
                  {row.message && <p className="eidolarium-message" aria-live="polite">{row.message}</p>}
                </li>
              );
            })}
          </ol>
          {rows.length < 8 && (
            <Button size="sm" onClick={() => setRows((list) => [...list, {
              key: nextKey++, source: options[0]?.value ?? "master", trim: 1, stereo: true, state: "idle", offer: "", answer: "", message: "",
            }])}>
              {t("Add send")}
            </Button>
          )}
        </>
      )}
    </details>
  );
}
