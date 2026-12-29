import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import { deleteJson, getJson, postJson, putJson } from "../../api/http";
import { WorkIssue, WorkScope } from "../ReviewWorkbench";

import { t } from "../../i18n";
interface ExtensionRow {
  file: string;
  name: string;
  vendor_rules: number;
  hooks: string[];
  disabled: boolean;
  installed: { id: string; version: string; sha256: string; source: string } | null;
}

interface ExtensionsData {
  enabled: boolean;
  install_from_internet: boolean;
  folder: string;
  extensions: ExtensionRow[];
  errors: Array<{ file: string; error: string }>;
  catalogs: string[];
}

interface CatalogEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  hooks: string[];
  network: string[];
  author: string;
  homepage: string;
  source: string;
  sha256: string;
  installed: boolean;
  installed_version: string | null;
  update: boolean;
  modified: boolean;
  taken: boolean;
}

const HOOK_LABELS: Record<string, string> = {
  VENDOR_RULES: "vendor rules",
  notify: "notifier",
  export_run: "run export",
  embed_audio: "audio embedding",
  embed_text: "text embedding",
  classify_audio: "sound tags",
  separate_stems: "stem separation",
  on_event: "events",
};
const hookText = (hooks: string[]) => hooks.map((h) => HOOK_LABELS[h] ?? h).join(", ") || "—";
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ExtensionsView({ admin }: { admin: boolean }) {
  const [data, setData] = useState<ExtensionsData | null>(null);
  const [catalog, setCatalog] = useState<{ entries: CatalogEntry[]; errors: Array<{ catalog: string; error: string }> } | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(() => {
    getJson<ExtensionsData>("/extensions").then(setData).catch((e) => setError(errorText(e)));
    if (admin) getJson<typeof catalog>("/extensions/catalog").then(setCatalog).catch((e) => setError(errorText(e)));
  }, [admin]);
  useEffect(() => reload(), [reload]);

  async function act(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    try {
      await fn();
      if (done) setMsg(done);
      reload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <section>
      <WorkScope
        title={t("Extensions")}
        detail={t("Python files in the extensions folder can add vendor rules, notifiers, run exporters, event handlers, sound tagging and audio models. They run with Audiotheca's permissions, so they load only when AUDIOTHECA_EXTENSIONS=1 is set. See docs/EXTENSIONS.md.")}
      />
      {error && <WorkIssue message={error} />}
      {msg && <div className="banner dry">{msg}</div>}
      {data && (
        <p className="count-muted">
          {data.enabled ? t("Loading is on") : t("Loading is off (set AUDIOTHECA_EXTENSIONS=1)")}{" "}{t("· folder")}{" "}<code>{data.folder}</code>
        </p>
      )}
      {data && data.extensions.length > 0 && (
        <table className="data-table">
          <thead><tr><th>{t("Extension")}</th><th>{t("Adds")}</th><th>{t("From")}</th>{admin && <th />}</tr></thead>
          <tbody>
            {data.extensions.map((x) => (
              <tr key={x.file} className={x.disabled ? "muted" : ""}>
                <td>{x.name}<div className="count-muted">{x.file}</div></td>
                <td>{x.disabled ? t("Switched off") : hookText(x.hooks)}</td>
                <td>{x.installed ? `${x.installed.source === "builtin" ? "Built-in catalog" : "Online catalog"} ${x.installed.version}` : t("Added by hand")}</td>
                {admin && (
                  <td className="u-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => void act(() => putJson(`/extensions/${encodeURIComponent(x.file)}`, { enabled: x.disabled }))}>
                      {x.disabled ? t("Switch on") : t("Switch off")}
                    </Button>
                    {x.installed && (
                      <Button size="sm" variant="danger" onClick={() => void act(() => deleteJson(`/extensions/${encodeURIComponent(x.file)}`), "Removed.")}>{t("Remove")}</Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.errors.map((e) => <p className="error" key={e.file}>{e.file}: {e.error}</p>)}

      {admin && catalog && (
        <>
          <h3>{t("Catalog")}</h3>
          <p className="count-muted">
            {t("Built-in extensions ship with Audiotheca. You can add online catalogs too; their files are checked against the SHA-256 the catalog lists")}
            {data?.install_from_internet ? "." : t(", and installing from them needs AUDIOTHECA_EXTENSIONS_INSTALL=1.")}
          </p>
          <table className="data-table">
            <thead><tr><th>{t("Extension")}</th><th>{t("Adds")}</th><th>{t("Reaches")}</th><th /></tr></thead>
            <tbody>
              {catalog.entries.map((e) => (
                <tr key={`${e.source}:${e.id}`}>
                  <td>
                    <strong>{e.name}</strong> <span className="count-muted">{e.version}{e.author ? ` · ${e.author}` : ""}{e.source !== "builtin" ? t(" · online") : ""}</span>
                    <div className="count-muted">{e.description}</div>
                    {e.homepage && <a href={e.homepage} target="_blank" rel="noreferrer">{t("More")}</a>}
                  </td>
                  <td>{hookText(e.hooks)}</td>
                  <td>{e.network.length ? e.network.join(", ") : t("Nothing online")}</td>
                  <td className="u-nowrap">
                    {e.taken ? <span className="count-muted">{t("A file with this name exists")}</span> : (
                      <Button size="sm" variant={e.installed && !e.update ? "ghost" : "primary"} disabled={!data?.enabled || (e.installed && !e.update)}
                        title={data?.enabled ? undefined : t("Turn extensions on first")}
                        onClick={() => void act(() => postJson("/extensions/install", { id: e.id, source: e.source }), `${e.name} installed.`)}>
                        {e.installed ? (e.update ? `Update to ${e.version}` : t("Installed")) : t("Install")}
                      </Button>
                    )}
                    {e.modified && <div className="count-muted">{t("Changed on disk since install")}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {catalog.errors.map((e) => <p className="error" key={e.catalog}>{e.catalog}: {e.error}</p>)}
          <div className="toolbar">
            <input className="field-input" placeholder="https://… catalog.json" value={url} onChange={(e) => setUrl(e.target.value)} style={{ minWidth: "22rem" }} />
            <Button disabled={!url.startsWith("https://")} onClick={() => void act(async () => { await postJson("/extensions/catalog", { url }); setUrl(""); }, "Catalog added.")}>{t("Add catalog")}</Button>
          </div>
          {data && data.catalogs.length > 0 && (
            <ul className="count-muted">
              {data.catalogs.map((c) => (
                <li key={c}><code>{c}</code> <Button size="sm" variant="ghost" onClick={() => void act(() => deleteJson(`/extensions/catalog?url=${encodeURIComponent(c)}`))}>{t("Remove")}</Button></li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
