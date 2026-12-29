import { apiUrl, fetchWithAuth, getJson, responseError } from "./http";

export type AccountUser = {
  kind: "user" | "local";
  id: number | null;
  username: string;
  display_name: string;
  role: "admin" | "member";
  owner: boolean;
};

export type AuthState = {
  accounts_enabled: boolean;
  login_required: boolean;
  setup_allowed: boolean;
  /** Creating the first admin from a browser needs the one-time code printed in the server log. */
  setup_code_required?: boolean;
  signed_in: boolean;
  user: AccountUser | null;
  /** The language an admin set for everyone; people can pick their own. */
  default_language?: string;
};

export type ManagedUser = {
  id: number;
  username: string;
  display_name: string;
  role: "admin" | "member";
  disabled: boolean;
  owner: boolean;
  created_at: number;
  last_login_at: number | null;
};

export type ProjectAccess = "owner" | "view" | "comment" | "edit";
export type AccountProject = { id: string; name: string; size: number; created_at: number; updated_at: number; access?: ProjectAccess; shared?: boolean; owner?: string };
export type ProjectVersion = { id: string; label: string; size: number; saved_by: string; saved_at: number };
export type ProjectShare = { username: string; display_name: string; access: Exclude<ProjectAccess, "owner"> };

async function publicPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(await apiUrl(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

export async function fetchAuthState(): Promise<AuthState> {
  const res = await fetch(await apiUrl("/auth/state"), { credentials: "include" });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<AuthState>;
}

export function signIn(username: string, password: string) {
  return publicPost<{ ok: true; user: AccountUser }>("/auth/login", { username, password });
}

export function setUpFirstAdmin(username: string, password: string, displayName: string, setupCode = "") {
  return publicPost<{ ok: true; user: AccountUser }>("/auth/setup", {
    username,
    password,
    display_name: displayName,
    setup_code: setupCode,
  });
}

export async function signOut(): Promise<void> {
  await fetch(await apiUrl("/auth/logout"), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" });
}

async function sendJson<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetchWithAuth(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

export const changePassword = (current: string, next: string) => sendJson<{ ok: true }>("/me/password", "PUT", { current, new: next });
export const updateProfile = (displayName: string) => sendJson<ManagedUser>("/me/profile", "PUT", { display_name: displayName });
export const signOutOtherDevices = () => sendJson<{ ok: true; ended: number }>("/me/sessions/sign-out-others", "POST", {});

export const fetchPrefs = () => getJson<{ values: Record<string, string>; updated_at: number | null }>("/me/prefs");
export const savePrefs = (values: Record<string, string>) => sendJson<{ ok: true }>("/me/prefs", "PUT", { values });

export const listUsers = () => getJson<{ users: ManagedUser[] }>("/users").then((r) => r.users);
export const createUser = (u: { username: string; password: string; role: "admin" | "member"; display_name?: string }) =>
  sendJson<ManagedUser>("/users", "POST", u);
export const editUser = (id: number, patch: Partial<{ role: "admin" | "member"; disabled: boolean; display_name: string; password: string }>) =>
  sendJson<ManagedUser>(`/users/${id}`, "PATCH", patch);
export const deleteUser = (id: number) => sendJson<{ ok: true }>(`/users/${id}`, "DELETE");

export const listAccountProjects = () => getJson<{ projects: AccountProject[]; max_bytes?: number }>("/me/projects");

/** Saves a project file to the signed-in account. With an id it replaces that project. */
export async function saveAccountProject(blob: Blob, name: string, id?: string): Promise<AccountProject> {
  const path = (id ? `/me/projects/${encodeURIComponent(id)}` : "/me/projects") + `?name=${encodeURIComponent(name)}`;
  const res = await fetchWithAuth(path, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: blob,
  });
  if (res.status === 413) throw new Error("Project exceeds the server or reverse proxy upload limit. Save a local copy or reduce its size.");
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<AccountProject>;
}

export async function readAccountProject(id: string): Promise<Blob> {
  const res = await fetchWithAuth(`/me/projects/${encodeURIComponent(id)}/file`);
  if (!res.ok) throw await responseError(res);
  return res.blob();
}

export const renameAccountProject = (id: string, name: string) => sendJson<AccountProject>(`/me/projects/${encodeURIComponent(id)}`, "PATCH", { name });
export const deleteAccountProject = (id: string) => sendJson<{ ok: true }>(`/me/projects/${encodeURIComponent(id)}`, "DELETE");

const pid = (id: string) => encodeURIComponent(id);
export const listProjectVersions = (id: string) => getJson<{ versions: ProjectVersion[] }>(`/me/projects/${pid(id)}/versions`).then((r) => r.versions);
export async function readProjectVersion(id: string, version: string): Promise<Blob> {
  const res = await fetchWithAuth(`/me/projects/${pid(id)}/versions/${pid(version)}/file`);
  if (!res.ok) throw await responseError(res);
  return res.blob();
}
export const labelProjectVersion = (id: string, version: string, label: string) => sendJson<{ ok: true }>(`/me/projects/${pid(id)}/versions/${pid(version)}`, "PATCH", { label });
export const restoreProjectVersion = (id: string, version: string) => sendJson<AccountProject>(`/me/projects/${pid(id)}/versions/${pid(version)}/restore`, "POST", {});
export const listShareTargets = () => getJson<{ accounts: { username: string; display_name: string }[] }>("/me/share-targets").then((r) => r.accounts);
export const listProjectShares = (id: string) => getJson<{ shares: ProjectShare[] }>(`/me/projects/${pid(id)}/shares`).then((r) => r.shares);
export const setProjectShares = (id: string, shares: { username: string; access: ProjectShare["access"] }[]) =>
  sendJson<{ shares: ProjectShare[] }>(`/me/projects/${pid(id)}/shares`, "PUT", { shares }).then((r) => r.shares);

export type LanguageSettings = { default_language: string; languages: string[] };
export const fetchLanguageSettings = () => getJson<LanguageSettings>("/settings/language");
export const saveDefaultLanguage = (code: string) => sendJson<LanguageSettings>("/settings/language", "PUT", { default_language: code });
