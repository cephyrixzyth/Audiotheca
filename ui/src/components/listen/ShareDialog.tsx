import { useState } from "react";
import { Button, Dialog } from "../../ui";
import { createShare, type ShareLink } from "../../api/listen";

/** Make a public link for songs, an album or a playlist, with expiry, password and download options. */
export function ShareDialog({ ids, label, onClose }: { ids: string[]; label: string; onClose: () => void }) {
  const [description, setDescription] = useState(label);
  const [days, setDays] = useState(7);
  const [password, setPassword] = useState("");
  const [download, setDownload] = useState(false);
  const [maxVisits, setMaxVisits] = useState(0);
  const [made, setMade] = useState<ShareLink | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const make = () => {
    setError("");
    createShare({ ids, description, days, password: password || undefined, allow_download: download, max_visits: maxVisits || undefined })
      .then(setMade)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={`Share “${label}”`}>
      {!made ? (
        <div className="listen-form">
          <label>Title people see<input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} /></label>
          <label>Link stops working after
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[1, 3, 7, 14, 30, 90, 365].map((d) => <option key={d} value={d}>{d === 1 ? "1 day" : `${d} days`}</option>)}
            </select>
          </label>
          <label>Password (optional)<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></label>
          <label>Most visits (0 for no limit)<input type="number" min={0} max={100000} value={maxVisits} onChange={(e) => setMaxVisits(Number(e.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={download} onChange={(e) => setDownload(e.target.checked)} /> Let people download the files</label>
          <p className="listen-hint">Anyone with the link can play these songs without signing in, until it expires or you remove it. Nothing else in the library is reachable through it.</p>
          {error && <p className="listen-error" role="alert">{error}</p>}
          <div className="listen-actions"><Button variant="primary" onClick={make}>Make link</Button><Button onClick={onClose}>Cancel</Button></div>
        </div>
      ) : (
        <div className="listen-form">
          <label>Share link<input readOnly value={made.url} onFocus={(e) => e.target.select()} /></label>
          <p className="listen-hint">Expires {made.expires_at ? new Date(made.expires_at * 1000).toLocaleString() : "never"}{made.has_password ? ", needs the password" : ""}. Manage links under Players and settings.</p>
          <div className="listen-actions">
            <Button variant="primary" onClick={() => void navigator.clipboard?.writeText(made.url).then(() => setCopied(true))}>{copied ? "Copied" : "Copy link"}</Button>
            <Button onClick={onClose}>Done</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
