/** Third-party plugin chains (VST3, AU, LV2) for a clip, in the desktop app. */
import { useEffect, useState } from "react";
import { isMidi, sourceOf } from "../../studio/model";
import type { Clip, Session } from "../../studio/model";
import { MAX_CHAIN, editPlugin, knownPlugins, pluginSupport, scanPlugins, slotFor } from "../../studio/plugins";
import type { PluginInfo, PluginSlot } from "../../studio/plugins";
import { Button } from "../../ui";

type PluginApi = {
  session: Session;
  busy: boolean;
  plugins: (chain: PluginSlot[] | null) => Promise<string>;
  instrument: (chain: PluginSlot[]) => Promise<string>;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const shortFile = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * Builds a chain of plugins and renders the clip through it. Audio clips get
 * effect plugins; MIDI clips start with an instrument and render to audio on a
 * new track. The chain is kept with the rendered audio, so it can be opened,
 * changed and rendered again, or removed.
 */
export function PluginChainEditor({ api, clip }: { api: PluginApi; clip: Clip }) {
  const midi = isMidi(clip);
  const applied = midi ? undefined : sourceOf(api.session, clip.sourceId)?.plugins;
  const [support, setSupport] = useState<string | null | undefined>(undefined);
  const [known, setKnown] = useState<PluginInfo[]>([]);
  const [chain, setChain] = useState<PluginSlot[]>(applied?.chain ?? []);
  const [pick, setPick] = useState("");
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [working, setWorking] = useState(false);
  const key = clip.id + ":" + clip.sourceId;
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setChain(applied?.chain ?? []);
    setProblem("");
  }

  useEffect(() => {
    let live = true;
    void pluginSupport().then(async (why) => {
      if (!live) return;
      setSupport(why);
      if (why) return;
      try {
        const list = await knownPlugins();
        if (live) setKnown(list);
      } catch (e) {
        if (live) setProblem(message(e));
      }
    });
    return () => {
      live = false;
    };
  }, []);

  // A MIDI clip's chain starts with one instrument; everything after it is an effect.
  const needsInstrument = midi && !chain.length;
  const choices = known.filter((p) => (needsInstrument ? p.instrument : !p.instrument)).sort((a, b) => a.name.localeCompare(b.name));
  const busy = api.busy || working;

  async function scan(rescan: boolean) {
    setWorking(true);
    setProblem("");
    setStatus("Looking for plugins…");
    try {
      const list = await scanPlugins(rescan, (file) => setStatus("Checking " + shortFile(file) + "…"));
      setKnown(list);
      setStatus(list.length ? `${list.length} plugin${list.length === 1 ? "" : "s"} found.` : "No plugins found in the usual folders.");
    } catch (e) {
      setProblem(message(e));
      setStatus("");
    } finally {
      setWorking(false);
    }
  }

  async function edit(index: number) {
    const slot = chain[index];
    setWorking(true);
    setProblem("");
    setStatus("Close the " + slot.name + " window to keep its settings.");
    try {
      const state = await editPlugin(slot, slot.name + " — " + (clip.name || "clip"));
      setChain((c) => c.map((x, i) => (i === index ? { ...x, ...(state ? { state } : {}) } : x)));
      setStatus("");
    } catch (e) {
      setProblem(message(e));
      setStatus("");
    } finally {
      setWorking(false);
    }
  }

  function add() {
    const p = known.find((x) => x.id === pick);
    if (!p || chain.length >= MAX_CHAIN) return;
    setChain((c) => [...c, slotFor(p)]);
    setPick("");
  }
  const move = (index: number, by: number) =>
    setChain((c) => {
      const next = [...c];
      const [slot] = next.splice(index, 1);
      next.splice(index + by, 0, slot);
      return next;
    });

  async function render() {
    setProblem("");
    const err = midi ? await api.instrument(chain) : await api.plugins(chain);
    setProblem(err);
  }

  const summary = "Plugins" + (applied ? ": " + applied.chain.map((p) => p.name).join(", ") : "");
  if (support !== null) {
    return (
      <details className="daw-plugins">
        <summary>{summary}</summary>
        <p className="daw-hint">{support === undefined ? "Checking for the plugin host…" : support}</p>
      </details>
    );
  }
  const firstIsInstrument = !midi || known.find((p) => p.id === chain[0]?.id)?.instrument !== false;
  return (
    <details className="daw-plugins" open={!!applied || undefined}>
      <summary>{summary}</summary>
      <p className="daw-hint">
        {applied?.midi
          ? "This audio was played from MIDI notes through these plugins. Change the chain and render again; the notes are kept with it."
          : midi
          ? "Play this clip's notes through an instrument plugin, with effects after it. The result goes on a new audio track and the MIDI clip is muted."
          : "Run this clip's audio through effect plugins. The result is new audio, so the original stays and the plugins can be changed or removed later."}
      </p>
      {chain.length > 0 && (
        <ol className="daw-plugin-chain" aria-label="Plugin chain">
          {chain.map((slot, i) => (
            <li key={i + ":" + slot.id} className={slot.bypass ? "is-bypassed" : undefined}>
              <span className="daw-plugin-name" title={slot.path}>
                {slot.name} <small>{slot.format}</small>
              </span>
              <span className="daw-plugin-actions">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void edit(i)} title="Open the plugin's window">
                  Edit
                </Button>
                <label className="daw-check">
                  <input type="checkbox" checked={!!slot.bypass} disabled={busy} onChange={(e) => setChain((c) => c.map((x, j) => (j === i ? { ...x, bypass: e.target.checked || undefined } : x)))} />
                  Bypass
                </label>
                <Button size="sm" variant="ghost" disabled={busy || i === 0 || (midi && i === 1)} onClick={() => move(i, -1)} aria-label={"Move " + slot.name + " up"}>
                  ↑
                </Button>
                <Button size="sm" variant="ghost" disabled={busy || i === chain.length - 1 || (midi && i === 0)} onClick={() => move(i, 1)} aria-label={"Move " + slot.name + " down"}>
                  ↓
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setChain((c) => c.filter((_, j) => j !== i))} aria-label={"Remove " + slot.name}>
                  ✕
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="daw-plugin-add">
        <select aria-label={needsInstrument ? "Instrument plugin" : "Effect plugin"} value={pick} disabled={busy || !choices.length} onChange={(e) => setPick(e.target.value)}>
          <option value="">{choices.length ? (needsInstrument ? "Choose an instrument…" : "Add an effect…") : known.length ? "No matching plugins" : "Scan to find plugins"}</option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.format}{p.vendor ? ", " + p.vendor : ""})
            </option>
          ))}
        </select>
        <Button size="sm" disabled={busy || !pick || chain.length >= MAX_CHAIN} onClick={add}>
          Add
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void scan(known.length > 0)} title="Look for VST3, AU and LV2 plugins in the standard folders">
          {known.length ? "Rescan" : "Scan for plugins"}
        </Button>
      </div>
      {status && (
        <p className="daw-hint" role="status">
          {status}
        </p>
      )}
      {problem && (
        <p className="daw-script-error" role="alert">
          {problem}
        </p>
      )}
      <div className="studio-switches">
        <Button size="sm" variant="primary" disabled={busy || !chain.length || !firstIsInstrument} onClick={() => void render()} title={midi ? "Render the notes to audio on a new track" : "Render the clip through the chain"}>
          {midi ? "Render to audio" : applied ? "Render again" : "Render plugins"}
        </Button>
        {!midi && (
          <Button size="sm" variant="ghost" disabled={busy || !applied} onClick={() => void api.plugins(null)} title="Go back to the audio before the plugins">
            Remove plugins
          </Button>
        )}
      </div>
    </details>
  );
}
