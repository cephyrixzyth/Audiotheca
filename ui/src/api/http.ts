import { getApiBase } from "../platform";
import { readableErrorText } from "../utils/apiError";

export async function apiUrl(path: string): Promise<string> {
  const base = await getApiBase();
  return `${base}${path}`;
}

/** Fired when the server says this browser has to sign in. */
export const LOGIN_REQUIRED_EVENT = "audiotheca:login-required";

let cachedToken: string | null = null;
let sessionReady = false;
let authInFlight: Promise<void> | null = null;

function clearAuthLatch(): void {
  sessionReady = false;
  cachedToken = null;
}

async function ensureAuth(): Promise<void> {
  if (sessionReady || cachedToken) return;
  if (authInFlight) return authInFlight;

  authInFlight = (async () => {
    // Prefer HttpOnly session cookie (Docker behind nginx / same-origin proxy).
    const sessionRes = await fetch(await apiUrl("/auth/session"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (sessionRes.status === 401) {
      // Accounts are set up and this browser is not signed in (or its sign-in ended).
      window.dispatchEvent(new Event(LOGIN_REQUIRED_EVENT));
      throw new Error("Sign in to continue.");
    }
    if (sessionRes.ok) {
      sessionReady = true;
      const data = (await sessionRes.json()) as { token?: string };
      if (data.token) {
        cachedToken = data.token;
      }
      return;
    }

    // Localhost / Tauri bearer bootstrap (never bake the long-lived token into the UI bundle).
    const res = await fetch(await apiUrl("/auth/token"), { credentials: "include" });
    if (!res.ok) {
      throw new Error("Could not establish a session with the local library service.");
    }
    const data = (await res.json()) as { token: string };
    cachedToken = data.token;
    sessionReady = true;
  })().finally(() => {
    authInFlight = null;
  });

  return authInFlight;
}

export async function fetchWithAuth(path: string, init?: RequestInit, retried = false): Promise<Response> {
  const res = await fetch(await apiUrl(path), {
    ...init,
    credentials: "include",
    headers: await authHeaders(init?.headers),
  });
  if (res.status === 401 && !retried) {
    clearAuthLatch();
    await ensureAuth();
    return fetchWithAuth(path, init, true);
  }
  return res;
}

/** Short-lived ticket for query-string surfaces (WS / media / downloads). */
export async function issueAccessTicket(options?: {
  scope?: string;
  singleUse?: boolean;
  resource?: string;
}): Promise<string> {
  const issue = async (): Promise<Response> =>
    fetch(await apiUrl("/auth/ticket"), {
      method: "POST",
      credentials: "include",
      headers: await authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        scope: options?.scope || "",
        single_use: Boolean(options?.singleUse),
        resource: options?.resource || "",
      }),
    });

  let res = await issue();
  if (res.status === 401) {
    clearAuthLatch();
    await ensureAuth();
    res = await issue();
  }
  if (!res.ok) {
    const detail = readableErrorText(await res.text().catch(() => ""));
    throw new Error(detail || "Failed to issue access ticket");
  }
  const data = (await res.json()) as { ticket: string };
  return data.ticket;
}

const ADMIN_TOKEN_KEY = "audiotheca.adminToken";
let adminToken = "";
try {
  adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? "";
} catch {
  adminToken = "";
}

/** Admin token for destructive actions when the server sets AUDIOTHECA_ADMIN_TOKEN (kept for this tab only). */
export function setAdminToken(token: string): void {
  adminToken = token.trim();
  try {
    if (adminToken) sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* storage unavailable: keep it in memory */
  }
}

export function hasAdminToken(): boolean {
  return adminToken.length > 0;
}

async function authHeaders(extra?: HeadersInit): Promise<HeadersInit> {
  await ensureAuth();
  const headers: Record<string, string> = { ...(extra as Record<string, string>) };
  if (cachedToken) {
    headers.Authorization = `Bearer ${cachedToken}`;
  }
  if (adminToken) {
    headers["X-Audiotheca-Admin"] = adminToken;
  }
  return headers;
}

/** Turns a failed API response into an Error with the server's readable message, not its raw JSON. */
export async function responseError(res: Response): Promise<Error> {
  const text = await res.text().catch(() => "");
  return new Error(readableErrorText(text) || res.statusText || `HTTP ${res.status}`);
}

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetchWithAuth(path);
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

export async function putJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchWithAuth(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

export async function deleteJson<T>(path: string): Promise<T> {
  const res = await fetchWithAuth(path, { method: "DELETE" });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchWithAuth(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await responseError(res);
  return res.json() as Promise<T>;
}

/** Build a ticketed URL scoped to an API path. Downloads should use singleUse. */
async function ticketedApiUrl(
  apiPath: string,
  options?: {
    singleUse?: boolean;
    extraQuery?: Record<string, string>;
  },
): Promise<string> {
  const singleUse = Boolean(options?.singleUse);
  let normalized = apiPath.startsWith("/api/")
    ? apiPath
    : `/api${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
  const qIndex = normalized.indexOf("?");
  if (qIndex >= 0) {
    normalized = normalized.slice(0, qIndex);
  }
  // Scope must match FastAPI's decoded request.url.path (unencoded segments).
  const scopePath = normalized;
  const ticket = await issueAccessTicket({ scope: scopePath, singleUse });
  const encodedPath = normalized
    .split("/")
    .map((part) => {
      if (!part) return "";
      try {
        return encodeURIComponent(decodeURIComponent(part));
      } catch {
        return encodeURIComponent(part);
      }
    })
    .join("/");
  const relative = encodedPath.startsWith("/api/") ? encodedPath.slice(4) : encodedPath;
  const base = await apiUrl(relative);
  const url = new URL(base, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  url.searchParams.set("ticket", ticket);
  if (options?.extraQuery) {
    for (const [key, value] of Object.entries(options.extraQuery)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** Issue a fresh single-use ticket and trigger a browser download (call on click). */
export async function downloadAuthenticated(
  apiPath: string,
  filename?: string,
  extraQuery?: Record<string, string>,
): Promise<void> {
  const href = await ticketedApiUrl(apiPath, { singleUse: true, extraQuery });
  const anchor = document.createElement("a");
  anchor.href = href;
  if (filename) anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface ExecuteTask<T> {
  task_id: string;
  status: "running" | "done" | "failed";
  result: T | null;
  error: string | null;
  elapsed_s: number;
}

const EXECUTE_POLL_MS = 2000;
const EXECUTE_POLL_MAX_MISSES = 15;

/**
 * Start a long file operation on the service and wait for its result.
 * Staging hashes every copy, which can outlast what a browser or proxy keeps one
 * request open for, so the service runs it as a task and this polls it.
 */
export async function runExecuteTask<T>(path: string, payload: object): Promise<T> {
  const started = await postJson<T & { pending?: boolean; task_id?: string }>(path, {
    ...payload,
    background: true,
  });
  if (!started.pending || !started.task_id) return started;
  let misses = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, EXECUTE_POLL_MS));
    let task: ExecuteTask<T>;
    try {
      task = await getJson<ExecuteTask<T>>(`/execute-tasks/${started.task_id}`);
      misses = 0;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("Task not found") || ++misses >= EXECUTE_POLL_MAX_MISSES) throw err;
      continue;
    }
    if (task.status === "done" && task.result) return task.result;
    if (task.status === "failed") throw new Error(task.error || "The operation failed on the service.");
  }
}
