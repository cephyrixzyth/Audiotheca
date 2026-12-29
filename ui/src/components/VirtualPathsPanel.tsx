import { useCallback, useEffect, useState } from "react";
import { fetchVirtualPaths, saveVirtualPaths } from "../api/client";
import { Badge, Button } from "../ui";

import { t } from "../i18n";
type VirtualEntry = { virtual: string; physical: string; exists?: boolean };

/** SYM-AGG virtual path management UI. */
export function VirtualPathsPanel() {
  const [entries, setEntries] = useState<VirtualEntry[]>([]);
  const [virtual, setVirtual] = useState("/libraries/sfx");
  const [physical, setPhysical] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(() => {
    void fetchVirtualPaths()
      .then((data) => setEntries((data.entries ?? []) as VirtualEntry[]))
      .catch(() => setEntries([]));
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  async function handleSave() {
    if (!physical.trim()) return;
    const mappings = Object.fromEntries(entries.map((e) => [e.virtual, e.physical]));
    mappings[virtual.trim()] = physical.trim();
    await saveVirtualPaths(mappings);
    setMsg("Virtual path mapping saved");
    reload();
  }

  return (
    <div className="virtual-paths-panel">
      <p className="count-muted">{t("Map virtual browse prefixes to physical library roots without moving files.")}</p>
      <div className="preview-session-grid">
        <label>
          {t("Virtual prefix")}
          <input value={virtual} onChange={(e) => setVirtual(e.target.value)} />
        </label>
        <label>
          {t("Physical root")}
          <input value={physical} onChange={(e) => setPhysical(e.target.value)} placeholder={t("D:\\Libraries\\SFX")} />
        </label>
      </div>
      <Button variant="ghost" onClick={() => void handleSave()}>
        {t("Save mapping")}
      </Button>
      {msg && <p className="count-muted">{msg}</p>}
      <ul className="virtual-path-list">
        {entries.map((entry) => (
          <li key={entry.virtual}>
            <code>{entry.virtual}</code> → <code>{entry.physical}</code>
            {!entry.exists && <Badge tone="review">missing</Badge>}
          </li>
        ))}
      </ul>
    </div>
  );
}
