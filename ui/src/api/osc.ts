/** OSC out: the server sends OSC over UDP for the Studio and DJ pages. */
import { getJson, postJson, putJson } from "./client";
import type { OscMessage } from "../studio/oscOut";

export interface OscConfig {
  enabled: boolean;
  host: string;
  port: number;
  air_gap?: boolean;
}

export const getOscConfig = () => getJson<OscConfig>("/integrations/osc");
export const saveOscConfig = (patch: Partial<OscConfig>) => putJson<OscConfig>("/integrations/osc/settings", patch);
export const sendOsc = (messages: OscMessage[]) => postJson<{ ok: boolean; sent: number }>("/integrations/osc/send", { messages });
export const testOsc = () => postJson<{ sent: number; received: number }>("/integrations/osc/loopback", {});
