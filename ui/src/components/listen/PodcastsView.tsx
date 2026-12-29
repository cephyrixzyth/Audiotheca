import { useCallback, useEffect, useState } from "react";
import { Button } from "../../ui";
import {
  addPodcast,
  addRadio,
  deleteEpisode,
  deletePodcast,
  deleteRadio,
  downloadEpisode,
  fetchListenStatus,
  fetchPodcast,
  fetchPodcasts,
  refreshPodcast,
  type ListenTrack,
  type PodcastChannel,
  type PodcastEpisode,
  type RadioStation,
} from "../../api/listen";
import { listenPlayer } from "./player";
import { Cover } from "./shared";
import { formatTime } from "./listenLogic";

import { t } from "../../i18n";
function episodeTrack(channel: PodcastChannel, episode: PodcastEpisode): ListenTrack {
  return {
    id: episode.id, title: episode.title, artist: channel.title, artist_id: channel.id, album: channel.title, album_id: channel.id,
    album_artist: channel.title, track_no: null, disc_no: null, year: null, genre: "Podcast", duration: episode.duration,
    bitrate: 0, sample_rate: 0, bit_depth: 0, channels: 0, suffix: "mp3", rg_track_gain: null, rg_album_gain: null,
    rg_track_peak: null, rg_album_peak: null, audiobook: 2, chapters: episode.chapters, has_cover: !!channel.image_file,
    has_lyrics: false, starred: false, rating: 0, play_count: 0,
  };
}

export function PodcastsView() {
  const [channels, setChannels] = useState<PodcastChannel[]>([]);
  const [radio, setRadio] = useState<RadioStation[]>([]);
  const [open, setOpen] = useState<string>("");
  const [detail, setDetail] = useState<{ channel: PodcastChannel; episodes: PodcastEpisode[] } | null>(null);
  const [url, setUrl] = useState("");
  const [keep, setKeep] = useState(3);
  const [station, setStation] = useState({ name: "", url: "" });
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  const reload = useCallback(() => {
    fetchPodcasts().then((r) => { setChannels(r.channels); setRadio(r.radio); }).catch(fail);
  }, []);
  useEffect(() => { reload(); fetchListenStatus().then((s) => setAdmin(s.is_admin)).catch(() => undefined); }, [reload]);
  const loadDetail = useCallback((id: string) => { fetchPodcast(id).then(setDetail).catch(fail); }, []);
  useEffect(() => {
    if (!open) { setDetail(null); return; }
    loadDetail(open);
    const timer = window.setInterval(() => loadDetail(open), 5000);
    return () => window.clearInterval(timer);
  }, [open, loadDetail]);

  if (open && detail) {
    const { channel, episodes } = detail;
    const ready = episodes.filter((e) => e.status === "completed");
    return (
      <div>
        <button type="button" className="listen-back" onClick={() => setOpen("")}>{t("← All podcasts")}</button>
        <header className="listen-hero">
          <Cover id={channel.id} size={400} label={channel.title} />
          <div>
            <small>{t("Podcast")}</small><h2>{channel.title}</h2>
            <p>{channel.description.slice(0, 400)}</p>
            <div className="listen-actions">
              {ready.length > 0 && <Button variant="primary" onClick={() => void listenPlayer().playQueue(ready.map((e) => episodeTrack(channel, e)))}>{t("Play downloaded")}</Button>}
              {admin && <Button onClick={() => void refreshPodcast(channel.id).then(() => loadDetail(channel.id)).catch(fail)}>{t("Check for new episodes")}</Button>}
              {admin && <Button variant="danger" onClick={() => { if (window.confirm(`Unsubscribe from ${channel.title} and delete its downloads?`)) void deletePodcast(channel.id).then(() => { setOpen(""); reload(); }).catch(fail); }}>{t("Unsubscribe")}</Button>}
            </div>
            {channel.error && <p className="listen-error">{channel.error}</p>}
          </div>
        </header>
        <ol className="listen-episodes">
          {episodes.map((e) => (
            <li key={e.id}>
              <div>
                <strong>{e.title}</strong>
                <small>{e.published_at ? new Date(e.published_at * 1000).toLocaleDateString() : ""}{e.duration ? ` · ${formatTime(e.duration)}` : ""}
                  {e.resume_ms > 0 ? ` · stopped at ${formatTime(e.resume_ms / 1000)}` : ""}{e.chapters?.length ? ` · ${e.chapters.length} chapters` : ""}</small>
                {e.description && <p>{e.description.slice(0, 280)}</p>}
                {e.error && <small className="listen-error">{e.error}</small>}
              </div>
              <div className="listen-actions">
                {e.status === "completed" && <Button size="sm" variant="primary" onClick={() => void listenPlayer().playQueue([episodeTrack(channel, e)], 0, e.resume_ms / 1000)}>{e.resume_ms > 0 ? t("Resume") : t("Play")}</Button>}
                {admin && (e.status === "new" || e.status === "error" || e.status === "deleted") && <Button size="sm" onClick={() => void downloadEpisode(e.id).then(() => loadDetail(channel.id)).catch(fail)}>{t("Download")}</Button>}
                {e.status === "downloading" && <span>{t("Downloading…")}</span>}
                {admin && e.status === "completed" && <Button size="sm" onClick={() => void deleteEpisode(e.id).then(() => loadDetail(channel.id)).catch(fail)}>{t("Delete file")}</Button>}
              </div>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <div>
      <header className="listen-head"><h2>{t("Podcasts and radio")}</h2></header>
      {error && <p className="listen-error" role="alert">{error}</p>}
      {admin && (
        <form className="listen-inline" onSubmit={(e) => { e.preventDefault(); setBusy(true); setError(""); void addPodcast(url, keep).then(() => { setUrl(""); reload(); }).catch(fail).finally(() => setBusy(false)); }}>
          <input type="url" required placeholder={t("Podcast feed address (https://…)")} value={url} onChange={(e) => setUrl(e.target.value)} aria-label={t("Podcast feed address")} />
          <label>{t("Keep newest")}{" "}<select value={keep} onChange={(e) => setKeep(Number(e.target.value))}>{[0, 1, 3, 5, 10].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? t("Reading feed…") : t("Subscribe")}</Button>
        </form>
      )}
      <ul className="listen-grid">
        {channels.map((c) => (
          <li key={c.id}><button type="button" className="listen-card" onClick={() => setOpen(c.id)}>
            <Cover id={c.id} label={c.title} /><strong>{c.title}</strong><small>{c.downloaded ?? 0} of {c.episode_count}{" "}{t("episodes downloaded")}</small>
          </button></li>
        ))}
      </ul>
      {!channels.length && <p className="listen-empty">{t("No podcasts yet.")}{admin ? t(" Paste a feed address above.") : ""}</p>}

      <section className="listen-shelf">
        <h3>{t("Internet radio")}</h3>
        {admin && (
          <form className="listen-inline" onSubmit={(e) => { e.preventDefault(); void addRadio(station.name, station.url).then(() => { setStation({ name: "", url: "" }); reload(); }).catch(fail); }}>
            <input required placeholder={t("Station name")} value={station.name} onChange={(e) => setStation({ ...station, name: e.target.value })} aria-label={t("Station name")} />
            <input required type="url" placeholder={t("Stream address")} value={station.url} onChange={(e) => setStation({ ...station, url: e.target.value })} aria-label={t("Stream address")} />
            <Button type="submit">{t("Add station")}</Button>
          </form>
        )}
        <ul className="listen-stations">
          {radio.map((r) => (
            <li key={r.id}>
              <Button size="sm" variant="primary" onClick={() => void listenPlayer().playRadio(r.name, r.stream_url)}>▶ {r.name}</Button>
              {admin && <Button size="sm" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => void deleteRadio(r.id).then(reload).catch(fail)}>×</Button>}
            </li>
          ))}
          {!radio.length && <li className="listen-empty">{t("No stations saved.")}</li>}
        </ul>
      </section>
    </div>
  );
}
