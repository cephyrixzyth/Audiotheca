import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import {
  addEventWebhook,
  deleteEventWebhook,
  fetchEvents,
  saveEventMqtt,
  testEvents,
  updateEventWebhook,
  type EventsConfig,
} from "../../api/events";
import { WorkIssue, WorkScope } from "../ReviewWorkbench";

import { t } from "../../i18n";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Webhooks, MQTT and Home Assistant: send what happens in Audiotheca to other systems. */
export function EventsView() {
  const [data, setData] = useState<EventsConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  const [hook, setHook] = useState({ name: "", url: "", events: "*" });
  const [mqtt, setMqtt] = useState({ host: "", port: 1883, username: "", password: "", prefix: "audiotheca", ha_prefix: "homeassistant", events: "*" });

  const reload = useCallback(() => {
    fetchEvents()
      .then((d) => {
        setData(d);
        setMqtt((m) => ({ ...m, host: d.mqtt.host, port: d.mqtt.port, username: d.mqtt.username, prefix: d.mqtt.prefix, ha_prefix: d.mqtt.ha_prefix, events: d.mqtt.events.join(", ") }));
      })
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(() => reload(), [reload]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setMsg(done);
      reload();
    } catch (e) {
      setError(errorText(e));
    }
  }
  const list = (text: string) => text.split(/[\s,]+/).filter(Boolean);

  if (!data) return error ? <WorkIssue message={error} /> : null;
  return (
    <section>
      <WorkScope
        title={t("Events")}
        detail={t("Send what happens in Audiotheca (a song starts, a scan or backup finishes, a share link is made) to webhooks, an MQTT broker and Home Assistant. Each webhook is a signed JSON POST.")}
      >
        <Button onClick={() => void act(async () => {
          const r = await testEvents();
          setMsg(r.results.length ? r.results.map((x) => `${x.target}: ${x.ok ? "ok" : x.error}`).join(" · ") : "Nothing is set up to receive events.");
        })}>{t("Send test event")}</Button>
      </WorkScope>
      {data.air_gap && <div className="banner dry">{t("Air-gap mode is on. Events are not sent.")}</div>}
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}

      <h3>{t("Webhooks")}</h3>
      {secret && (
        <div className="banner dry">
          {t("Signing secret for")}{" "}{secret.name}{" "}{t("(shown once):")}{" "}<code>{secret.secret}</code>{t(". Check the")}{" "}<code>{t("X-Audiotheca-Signature")}</code>{" "}{t("header, which is")}{" "}<code>{t("sha256=")}</code>{" "}{t("and the HMAC-SHA256 of the body with this secret.")}
        </div>
      )}
      {data.webhooks.length > 0 && (
        <table className="data-table">
          <thead><tr><th>{t("Name")}</th><th>{t("Address")}</th><th>{t("Events")}</th><th /></tr></thead>
          <tbody>
            {data.webhooks.map((h) => (
              <tr key={h.id}>
                <td>{h.name}</td>
                <td><code>{h.url_masked}</code></td>
                <td><code>{h.events.join(", ")}</code></td>
                <td className="u-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => void act(() => updateEventWebhook(h.id, { enabled: !h.enabled }))}>{h.enabled ? t("Disable") : t("Enable")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => void act(async () => {
                    const r = await updateEventWebhook(h.id, { new_secret: true });
                    if (r.secret) setSecret({ name: h.name, secret: r.secret });
                  })}>{t("New secret")}</Button>
                  <Button size="sm" variant="danger" onClick={() => void act(() => deleteEventWebhook(h.id))}>{t("Delete")}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="form-grid">
        <label className="form-field"><span>{t("Name")}</span><input className="field-input" placeholder={t("Home Assistant")} value={hook.name} onChange={(e) => setHook({ ...hook, name: e.target.value })} /></label>
        <label className="form-field"><span>{t("Address")}</span><input className="field-input" placeholder="https://… or http://homeassistant.local:8123/api/webhook/…" value={hook.url}
          onChange={(e) => setHook({ ...hook, url: e.target.value })} /></label>
        <label className="form-field"><span>{t("Events (* for all, or e.g. listen.* scan.finished)")}</span><input className="field-input" value={hook.events} onChange={(e) => setHook({ ...hook, events: e.target.value })} /></label>
      </div>
      <div className="toolbar">
        <Button variant="primary" disabled={!hook.url.trim()} onClick={() => void act(async () => {
          const made = await addEventWebhook(hook.name, hook.url, list(hook.events));
          setSecret({ name: made.name, secret: made.secret });
          setHook({ name: "", url: "", events: "*" });
        }, "Webhook added.")}>{t("Add")}</Button>
      </div>

      <h3>{t("MQTT and Home Assistant")}</h3>
      <div className="toolbar">
        <label className="checkbox-label"><input type="checkbox" checked={data.mqtt.enabled} onChange={(e) => void act(() => saveEventMqtt({ enabled: e.target.checked }))} />{" "}{t("Publish to MQTT")}</label>
        <label className="checkbox-label"><input type="checkbox" checked={data.mqtt.tls} onChange={(e) => void act(() => saveEventMqtt({ tls: e.target.checked }))} /> TLS</label>
        <label className="checkbox-label"><input type="checkbox" checked={data.mqtt.ha_discovery} onChange={(e) => void act(() => saveEventMqtt({ ha_discovery: e.target.checked }))} />{" "}{t("Home Assistant discovery")}</label>
      </div>
      <div className="form-grid">
        <label className="form-field"><span>{t("Broker host")}</span><input className="field-input" placeholder="homeassistant.local" value={mqtt.host} onChange={(e) => setMqtt({ ...mqtt, host: e.target.value })} /></label>
        <label className="form-field"><span>{t("Port")}</span><input className="field-input" type="number" value={mqtt.port} onChange={(e) => setMqtt({ ...mqtt, port: Number(e.target.value) })} /></label>
        <label className="form-field"><span>{t("User name")}</span><input className="field-input" value={mqtt.username} onChange={(e) => setMqtt({ ...mqtt, username: e.target.value })} /></label>
        <label className="form-field"><span>{t("Password")}</span><input className="field-input" type="password" placeholder={data.mqtt.has_password ? t("Saved; type to change") : ""} value={mqtt.password}
          onChange={(e) => setMqtt({ ...mqtt, password: e.target.value })} autoComplete="new-password" /></label>
        <label className="form-field"><span>{t("Topic prefix")}</span><input className="field-input" value={mqtt.prefix} onChange={(e) => setMqtt({ ...mqtt, prefix: e.target.value })} /></label>
        <label className="form-field"><span>{t("Discovery prefix")}</span><input className="field-input" value={mqtt.ha_prefix} onChange={(e) => setMqtt({ ...mqtt, ha_prefix: e.target.value })} /></label>
        <label className="form-field"><span>{t("Events")}</span><input className="field-input" value={mqtt.events} onChange={(e) => setMqtt({ ...mqtt, events: e.target.value })} /></label>
      </div>
      <div className="toolbar">
        <Button variant="primary" onClick={() => void act(async () => {
          await saveEventMqtt({ host: mqtt.host, port: mqtt.port, username: mqtt.username, password: mqtt.password || undefined,
            prefix: mqtt.prefix, ha_prefix: mqtt.ha_prefix, events: list(mqtt.events) });
          setMqtt((m) => ({ ...m, password: "" }));
        }, "MQTT settings saved.")}>{t("Save")}</Button>
      </div>
      <p className="count-muted">
        {t("Topics:")}{" "}<code>{data.mqtt.prefix}{t("/event/…")}</code>{" "}{t("for every event, and retained")}{" "}<code>{data.mqtt.prefix}/now_playing</code>,{" "}
        <code>{data.mqtt.prefix}/scan</code> and <code>{data.mqtt.prefix}/last_event</code>{t(". With discovery on, Home Assistant shows an Audiotheca device with now-playing, listener, last scan and last event sensors.")}
      </p>

      <h3>{t("Event names")}</h3>
      <ul className="count-muted">
        {Object.entries(data.events).map(([name, text]) => <li key={name}><code>{name}</code>: {text}</li>)}
      </ul>
      <p className="count-muted">{t("Use")}{" "}<code>*</code>{" "}{t("for everything or a pattern such as")}{" "}<code>{t("listen.*")}</code>{t(". Extensions can receive events too by defining")}{" "}<code>{t("on_event(name, data)")}</code>.</p>

      {data.history.length > 0 && (
        <>
          <h3>{t("Recent deliveries")}</h3>
          <ul className="count-muted">
            {data.history.slice(0, 12).map((h, i) => (
              <li key={`${h.ts}-${i}`}>{new Date(h.ts * 1000).toLocaleTimeString()} · {h.event} → {h.target}: {h.ok ? "ok" : h.detail}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
