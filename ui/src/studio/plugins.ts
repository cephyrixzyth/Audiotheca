/**
 * Third-party plugins (VST3, AU, LV2) in the desktop app.
 *
 * Plugins run in a separate native program, so a plugin that crashes takes
 * down only that program, never Studio. Studio uses plugins the way it uses
 * time stretch and clip scripts: the clip's audio is rendered through the
 * chain into new audio, and the chain is kept on that new source so it can be
 * changed or removed later. Instrument plugins render a MIDI clip's notes.
 */
import { isTauri } from "../platform";
import type { Note } from "./model";

/** One plugin in a chain, with its saved settings. */
export type PluginSlot = {
  /** The host's identifier for the plugin (format, name, file and unique id). */
  id: string;
  format: string;
  /** File or identifier the host falls back to when the id is not known on this computer. */
  path: string;
  name: string;
  /** The plugin's own state, base64. */
  state?: string;
  bypass?: boolean;
};

/** A plugin the host found on this computer. */
export type PluginInfo = {
  id: string;
  name: string;
  vendor: string;
  format: string;
  path: string;
  category: string;
  version: string;
  instrument: boolean;
};

/** What a source's plugin render was made from. */
export type PluginRender = {
  /** The source the chain ran over; absent for an instrument render. */
  from?: string;
  chain: PluginSlot[];
  /** Instrument renders: the notes played (seconds from the clip's start), the length and tempo. */
  midi?: { notes: Note[]; length: number; bpm: number };
};

export const MAX_CHAIN = 32;
export const MAX_RENDER_NOTES = 100_000;
const MAX_STATE = 8 * 1024 * 1024;

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Cleans a chain read from a project file; null when nothing usable is left. */
export function cleanChain(value: unknown): PluginSlot[] | null {
  if (!Array.isArray(value)) return null;
  const chain: PluginSlot[] = [];
  for (const v of value.slice(0, MAX_CHAIN)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const id = str(o.id, 2000);
    if (!id) continue;
    const slot: PluginSlot = { id, format: str(o.format, 40), path: str(o.path, 4000), name: str(o.name, 200) || "Plugin" };
    if (typeof o.state === "string" && o.state.length <= MAX_STATE && /^[A-Za-z0-9+/=]*$/.test(o.state)) slot.state = o.state;
    if (o.bypass === true) slot.bypass = true;
    chain.push(slot);
  }
  return chain.length ? chain : null;
}

/** The notes of a MIDI clip's window, moved so the window starts at zero. */
export function notesForRender(notes: Note[], offset: number, length: number): Note[] {
  const out: Note[] = [];
  for (const n of notes) {
    const start = n.time - offset;
    const end = start + n.length;
    if (end <= 0 || start >= length) continue;
    const time = Math.max(0, start);
    out.push({ pitch: n.pitch, velocity: n.velocity, time, length: Math.min(length, end) - time });
  }
  return out.sort((a, b) => a.time - b.time).slice(0, MAX_RENDER_NOTES);
}

/** A short label for a chain, for source names. */
export function chainLabel(chain: PluginSlot[]) {
  const live = chain.filter((p) => !p.bypass).map((p) => p.name);
  if (!live.length) return "bypassed";
  return live.length > 2 ? `${live[0]} +${live.length - 1}` : live.join(", ");
}

/** Why plugins are unavailable here, or null when they can be used. */
export async function pluginSupport(): Promise<string | null> {
  if (!isTauri()) return "Plugins work in the Audiotheca desktop app.";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<boolean>("plugin_host_available")) ? null : "The plugin host is not installed with this copy of the desktop app.";
  } catch (e) {
    return String(e);
  }
}

async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>("plugin_host_call", { cmd, args });
}

/** Plugins found by earlier scans. */
export async function knownPlugins(): Promise<PluginInfo[]> {
  return (await call<{ plugins: PluginInfo[] }>("list")).plugins ?? [];
}

/** Scans the standard plugin folders (all of them again when `rescan`). */
export async function scanPlugins(rescan = false, onFile?: (file: string) => void): Promise<PluginInfo[]> {
  let stop: (() => void) | undefined;
  if (onFile) {
    const { listen } = await import("@tauri-apps/api/event");
    stop = await listen<{ event?: string; file?: string }>("plugin-host-event", (e) => {
      if (e.payload.event === "scan" && e.payload.file) onFile(e.payload.file);
    });
  }
  try {
    return (await call<{ plugins: PluginInfo[] }>("scan", { rescan })).plugins ?? [];
  } finally {
    stop?.();
  }
}

/** Opens the plugin's own window; resolves with its state once the window is closed. */
export async function editPlugin(slot: PluginSlot, title: string): Promise<string | undefined> {
  const { id, format, path, name, state } = slot;
  const answer = await call<{ state?: string }>("edit", { plugin: { id, format, path, name, state: state ?? "" }, title });
  return answer.state || undefined;
}

export const slotFor = (p: PluginInfo): PluginSlot => ({ id: p.id, format: p.format, path: p.path, name: p.name });

/**
 * Renders through a chain. `wav` is the input audio (absent for instruments);
 * resolves with the rendered file, a 32-bit float WAV.
 */
export async function renderChain(
  chain: PluginSlot[],
  options: { wav?: Blob; sampleRate: number; length?: number; tail?: number; bpm?: number; notes?: Note[] },
): Promise<ArrayBuffer> {
  const { invoke } = await import("@tauri-apps/api/core");
  const header = {
    chain: chain.map(({ id, format, path, name, state, bypass }) => ({ id, format, path, name, state: state ?? "", bypass: !!bypass })),
    sampleRate: options.sampleRate,
    ...(options.length !== undefined ? { length: options.length } : {}),
    tail: options.tail ?? 2,
    bpm: options.bpm ?? 120,
    ...(options.notes ? { notes: options.notes } : {}),
  };
  const body = options.wav ? new Uint8Array(await options.wav.arrayBuffer()) : new Uint8Array();
  return invoke<ArrayBuffer>("plugin_render", body, { headers: { "x-render": encodeURIComponent(JSON.stringify(header)) } });
}
