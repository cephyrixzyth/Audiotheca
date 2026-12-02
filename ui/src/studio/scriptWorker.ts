/// <reference lib="webworker" />
/** Runs a clip script off the main thread, so a slow script can't freeze the page. */
import { runClipScript } from "./clipScript";
import type { ScriptInput } from "./clipScript";

self.onmessage = (e: MessageEvent<{ code: string; input: ScriptInput }>) => {
  try {
    const out = runClipScript(e.data.code, e.data.input);
    (self as unknown as Worker).postMessage({ ok: true, channels: out }, out.map((c) => c.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
