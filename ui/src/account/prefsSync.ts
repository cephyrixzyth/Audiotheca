import { fetchPrefs, savePrefs, type AccountUser } from "../api/account";

/** Which account this browser's saved settings belong to (never synced). */
const OWNER_KEY = "audiotheca.account.owner";
const PUSH_DELAY_MS = 1500;

let namespace = "";
let syncing = false;
let timer = 0;
let installed = false;

/** Storage owner on the server: the first account keeps what was saved before accounts existed. */
export function storageKeyFor(user: AccountUser): string {
  return user.kind === "local" || user.owner || user.id == null ? "local" : `u${user.id}`;
}

/** Suffix for browser databases (Studio autosave, recent projects), so people sharing a browser don't see each other's work. */
export function accountNamespace(): string {
  return namespace;
}

function syncable(key: string): boolean {
  return key.startsWith("audiotheca") && !key.startsWith("audiotheca.account.");
}

function collect(): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !syncable(key)) continue;
    const value = localStorage.getItem(key);
    if (value != null) values[key] = value;
  }
  return values;
}

function replaceWith(values: Record<string, string>) {
  syncing = false;
  const stale: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && syncable(key) && !(key in values)) stale.push(key);
  }
  for (const key of stale) localStorage.removeItem(key);
  for (const [key, value] of Object.entries(values)) if (syncable(key)) localStorage.setItem(key, value);
}

function schedulePush() {
  if (!syncing) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void flush(), PUSH_DELAY_MS);
}

async function flush() {
  window.clearTimeout(timer);
  if (!syncing) return;
  try {
    await savePrefs(collect());
  } catch {
    /* offline or signed out: the next change tries again */
  }
}

/** Watches localStorage so every saved setting is copied to the signed-in account. */
function installWatcher() {
  if (installed) return;
  installed = true;
  const proto = Storage.prototype;
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  const clear = proto.clear;
  proto.setItem = function (key: string, value: string) {
    setItem.call(this, key, value);
    if (this === window.localStorage && syncable(key)) schedulePush();
  };
  proto.removeItem = function (key: string) {
    removeItem.call(this, key);
    if (this === window.localStorage && syncable(key)) schedulePush();
  };
  proto.clear = function () {
    clear.call(this);
    if (this === window.localStorage) schedulePush();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer) void flush();
  });
}

/**
 * Loads the signed-in person's settings into this browser before the app starts.
 * The first time an account signs in on a browser whose settings it already owns,
 * those settings are uploaded instead.
 */
export async function hydrateAccount(user: AccountUser): Promise<void> {
  const key = storageKeyFor(user);
  namespace = key === "local" ? "" : ":" + key;
  if (user.kind !== "user") return;
  let server: { values: Record<string, string>; updated_at: number | null };
  try {
    server = await fetchPrefs();
  } catch {
    return;
  }
  const owner = localStorage.getItem(OWNER_KEY);
  const mine = owner === key || (owner === null && key === "local");
  if (!server.updated_at && (mine || owner === null)) {
    try {
      await savePrefs(collect());
    } catch {
      /* try again on the next change */
    }
  } else {
    replaceWith(server.values);
  }
  localStorage.setItem(OWNER_KEY, key);
  installWatcher();
  syncing = true;
}

/** Pushes pending changes, then forgets this person's settings in this browser. */
export async function forgetAccountOnSignOut(): Promise<void> {
  await flush();
  syncing = false;
  replaceWith({});
  localStorage.removeItem(OWNER_KEY);
}
