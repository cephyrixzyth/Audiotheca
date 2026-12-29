import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import {
  createAppPassword,
  deleteAppPassword,
  deleteShare,
  fetchAppPasswords,
  fetchShares,
  saveListenSettings,
  startListenScan,
  type AppPassword,
  type ListenStatus,
  type ShareLink,
} from "../../api/listen";
import { RoomCorrectionPanel } from "./RoomCorrectionPanel";
import { CastSettings } from "./CastMenu";

const PLAYER_APPS = "Symfonium, DSub, Ultrasonic, Tempo, substreamer, play:Sub, Amperfy, Feishin, Sonixd, Supersonic";

export function ListenSettingsView({ status, onChanged }: { status: ListenStatus; onChanged: () => void }) {
  const [passwords, setPasswords] = useState<AppPassword[]>([]);
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [fresh, setFresh] = useState<AppPassword | null>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const [folders, setFolders] = useState(status.settings.music_folders.join("\n"));
  const [minSeconds, setMinSeconds] = useState(status.settings.min_seconds);
  const admin = status.is_admin;

  const reload = useCallback(() => {
    fetchAppPasswords(admin).then((r) => setPasswords(r.app_passwords)).catch(() => undefined);
    fetchShares(admin).then((r) => setShares(r.shares)).catch(() => undefined);
  }, [admin]);
  useEffect(reload, [reload]);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const save = (body: Parameters<typeof saveListenSettings>[0]) => saveListenSettings(body).then(onChanged).catch(fail);
  const serverUrl = status.server_url;

  return (
    <div className="listen-settings">
      <header className="listen-head"><h2>Players and settings</h2></header>
      {error && <p className="listen-error" role="alert">{error}</p>}

      <section className="listen-card-block">
        <h3>Phone and desktop players</h3>
        <p>Any Subsonic or OpenSubsonic player can stream this library: {PLAYER_APPS} and others. {status.server.subsonic_enabled ? "The player API is on." : "The player API is off."}</p>
        {admin && (
          <label className="check"><input type="checkbox" checked={status.server.subsonic_enabled} onChange={(e) => void save({ subsonic_enabled: e.target.checked })} /> Let players connect (Subsonic API)</label>
        )}
        <dl className="listen-dl">
          <dt>Server address</dt><dd><code>{serverUrl}</code></dd>
          <dt>Username</dt><dd><code>{status.player_username}</code></dd>
          <dt>Password</dt><dd>An app password from below (never your sign-in password)</dd>
        </dl>
        <p className="listen-hint">Outside your home network, use the address you reach Audiotheca on (for example through your reverse proxy), with https.</p>
        <div className="listen-inline">
          <input placeholder="Name it after the player, e.g. Phone" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="App password name" maxLength={64} />
          <Button variant="primary" onClick={() => void createAppPassword(label || "Player").then((p) => { setFresh(p); setLabel(""); reload(); }).catch(fail)}>New app password</Button>
          <Button onClick={() => void createAppPassword(label || "API key", "apikey").then((p) => { setFresh(p); setLabel(""); reload(); }).catch(fail)}>New API key</Button>
        </div>
        {fresh?.secret && (
          <div className="listen-secret" role="status">
            <strong>{fresh.kind === "apikey" ? "API key" : "App password"} for {fresh.label}:</strong> <code>{fresh.secret}</code>
            <Button size="sm" onClick={() => void navigator.clipboard?.writeText(fresh.secret ?? "")}>Copy</Button>
            <small>It is shown once. Type it into the player now.</small>
          </div>
        )}
        {!passwords.length ? <p className="listen-empty">No app passwords yet.</p> : <table className="listen-list">
          <thead><tr><th>Name</th><th>Kind</th>{admin && <th>Person</th>}<th>Last used</th><th /></tr></thead>
          <tbody>
            {passwords.map((p) => (
              <tr key={p.id}>
                <td>{p.label}</td><td>{p.kind === "apikey" ? "API key" : "Password"}</td>{admin && <td>{p.username}</td>}
                <td>{p.last_used_at ? `${new Date(p.last_used_at * 1000).toLocaleString()}${p.last_client ? ` (${p.last_client})` : ""}` : "Never"}</td>
                <td><Button size="sm" variant="danger" onClick={() => void deleteAppPassword(p.id).then(reload).catch(fail)}>Remove</Button></td>
              </tr>
            ))}
          </tbody>
        </table>}
      </section>

      <section className="listen-card-block">
        <h3>Share links</h3>
        {admin && (
          <div className="listen-pop-grid">
            <label className="check"><input type="checkbox" checked={status.server.shares_enabled} onChange={(e) => void save({ shares_enabled: e.target.checked })} /> Allow public share links</label>
            <label className="check"><input type="checkbox" checked={status.server.members_can_share} onChange={(e) => void save({ members_can_share: e.target.checked })} /> Members can make links too</label>
            <label>Longest a link can last
              <select value={status.server.share_max_days} onChange={(e) => void save({ share_max_days: Number(e.target.value) })}>
                {[1, 7, 30, 90, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
              </select>
            </label>
          </div>
        )}
        {!status.server.shares_enabled && <p className="listen-hint">Sharing is off{admin ? "" : ". An admin can turn it on"}.</p>}
        <table className="listen-list">
          <thead><tr><th>Title</th><th>Songs</th><th>Visits</th><th>Expires</th>{admin && <th>By</th>}<th /></tr></thead>
          <tbody>
            {shares.map((s) => (
              <tr key={s.id} className={s.expired ? "muted" : ""}>
                <td><a href={s.url} target="_blank" rel="noreferrer">{s.description}</a>{s.has_password ? " 🔒" : ""}</td>
                <td>{s.track_ids.length}</td><td>{s.visit_count}{s.max_visits ? ` / ${s.max_visits}` : ""}</td>
                <td>{s.expired ? "Expired" : s.expires_at ? new Date(s.expires_at * 1000).toLocaleDateString() : "Never"}</td>
                {admin && <td>{s.username}</td>}
                <td>
                  <Button size="sm" onClick={() => void navigator.clipboard?.writeText(s.url)}>Copy</Button>
                  <Button size="sm" variant="danger" onClick={() => void deleteShare(s.id).then(reload).catch(fail)}>Remove</Button>
                </td>
              </tr>
            ))}
            {!shares.length && <tr><td colSpan={6}>No share links.</td></tr>}
          </tbody>
        </table>
      </section>

      <CastSettings status={status} onChanged={onChanged} />

      <RoomCorrectionPanel />

      {admin && (
        <section className="listen-card-block">
          <h3>Music folders</h3>
          <p>{status.scan.tracks} songs in {status.scan.albums} albums by {status.scan.artists} artists{status.scan.last_scan ? `, indexed ${new Date(status.scan.last_scan * 1000).toLocaleString()}` : ""}.</p>
          {status.scan.error && <p className="listen-error">{status.scan.error}</p>}
          <label>Folders to index, one per line (empty for every library folder)
            <textarea rows={4} value={folders} onChange={(e) => setFolders(e.target.value)} placeholder={status.library_roots.join("\n")} />
          </label>
          <p className="listen-hint">Indexing now: {status.music_folders.join(", ")}</p>
          <div className="listen-pop-grid">
            <label>Leave out files shorter than
              <select value={minSeconds} onChange={(e) => setMinSeconds(Number(e.target.value))}>
                {[0, 5, 10, 20, 30, 60, 90].map((v) => <option key={v} value={v}>{v ? `${v} seconds` : "Keep everything"}</option>)}
              </select>
            </label>
            <label className="check"><input type="checkbox" checked={status.settings.include_audiobooks} onChange={(e) => void save({ include_audiobooks: e.target.checked })} /> Include audiobooks (.m4b and long chaptered files)</label>
            <label className="check"><input type="checkbox" checked={status.settings.lyrics_online} onChange={(e) => void save({ lyrics_online: e.target.checked })} /> Look up missing lyrics on LRCLIB (sends artist and title)</label>
            <label className="check"><input type="checkbox" checked={status.server.allow_transcoding} onChange={(e) => void save({ allow_transcoding: e.target.checked })} /> Convert for players that ask for lower bitrates{status.ffmpeg ? "" : " (needs ffmpeg)"}</label>
          </div>
          <div className="listen-actions">
            <Button variant="primary" disabled={status.scan.scanning} onClick={() => void save({ music_folders: folders.split("\n").map((f) => f.trim()).filter(Boolean), min_seconds: minSeconds }).then(() => startListenScan()).then(onChanged).catch(fail)}>
              {status.scan.scanning ? `Indexing… ${status.scan.count}` : "Save and index"}
            </Button>
            <Button disabled={status.scan.scanning} onClick={() => void startListenScan(true).then(onChanged).catch(fail)}>Re-read every file</Button>
          </div>
        </section>
      )}
    </div>
  );
}
