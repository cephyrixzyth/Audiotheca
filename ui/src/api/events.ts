import { deleteJson, getJson, postJson, putJson } from "./http";

export interface EventWebhook {
  id: string;
  name: string;
  events: string[];
  enabled: boolean;
  url_masked: string;
  has_secret: boolean;
}

export interface EventMqtt {
  enabled: boolean;
  host: string;
  port: number;
  tls: boolean;
  username: string;
  has_password: boolean;
  prefix: string;
  ha_discovery: boolean;
  ha_prefix: string;
  events: string[];
}

export interface EventsConfig {
  webhooks: EventWebhook[];
  mqtt: EventMqtt;
  events: Record<string, string>;
  history: Array<{ ts: number; event: string; target: string; ok: boolean; detail: string }>;
  air_gap: boolean;
}

export const fetchEvents = () => getJson<EventsConfig>("/events");
export const addEventWebhook = (name: string, url: string, events: string[]) =>
  postJson<{ id: string; name: string; events: string[]; secret: string }>("/events/webhooks", { name, url, events });
export const updateEventWebhook = (id: string, body: { enabled?: boolean; name?: string; events?: string[]; new_secret?: boolean }) =>
  putJson<{ ok: boolean; secret?: string }>(`/events/webhooks/${encodeURIComponent(id)}`, body);
export const deleteEventWebhook = (id: string) => deleteJson(`/events/webhooks/${encodeURIComponent(id)}`);
export const saveEventMqtt = (body: Partial<EventMqtt> & { password?: string; clear_password?: boolean }) =>
  putJson<EventMqtt>("/events/mqtt", body);
export const testEvents = () => postJson<{ results: Array<{ target: string; ok: boolean; error?: string }> }>("/events/test", {});
