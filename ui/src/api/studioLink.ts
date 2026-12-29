import { getJson, postJson } from "./http";
import type { LinkStatus } from "../studio/networkTempo";

export const fetchStudioLink = () => getJson<LinkStatus>("/studio/link");
export const configureStudioLink = (body: { enabled?: boolean; tempo?: number; quantum?: number; playing?: boolean }) =>
  postJson<LinkStatus>("/studio/link", body);
