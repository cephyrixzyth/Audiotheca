import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./listen.css";
import { usePwaInstall } from "../../pwa";
import { Button } from "../../ui";
import {
  fetchAlbum,
  fetchAlbums,
  fetchArtist,
  fetchArtists,
  fetchGenres,
  fetchListenStatus,
  fetchPlaylist,
  fetchPlaylists,
  fetchQueue,
  fetchRandomTracks,
  fetchStarred,
  searchListen,
  setRating,
  setStarred,
  savePlaylist,
  deletePlaylist,
  type AlbumOrder,
  type ListenAlbum,
  type ListenArtist,
  type ListenPlaylist,
  type ListenStatus,
  type ListenTrack,
} from "../../api/listen";
import { listenPlayer } from "./player";
import { Cover, usePlayerState } from "./shared";

import { formatTime } from "./listenLogic";
import { NowPlayingBar } from "./NowPlayingBar";
import { ListenSettingsView } from "./ListenSettingsView";
import { PodcastsView } from "./PodcastsView";
import { ShareDialog } from "./ShareDialog";

import { t } from "../../i18n";
export type ListenView =
  | { kind: "home" }
  | { kind: "albums"; order: AlbumOrder; genre?: string; audiobooks?: boolean }
  | { kind: "album"; id: string }
  | { kind: "artists" }
  | { kind: "artist"; id: string }
  | { kind: "search"; q: string }
  | { kind: "playlists" }
  | { kind: "playlist"; id: string }
  | { kind: "starred" }
  | { kind: "genres" }
  | { kind: "podcasts" }
  | { kind: "settings" };

function Stars({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <span className="listen-stars" role="group" aria-label={t("Rating")}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" aria-label={`${n} star${n > 1 ? "s" : ""}`} aria-pressed={value >= n}
          onClick={(e) => { e.stopPropagation(); onChange(value === n ? 0 : n); }}>{value >= n ? "★" : "☆"}</button>
      ))}
    </span>
  );
}

function TrackTable({
  tracks,
  onPlay,
  showAlbum = true,
  onChanged,
  canShare,
  onShare,
  playlists,
}: {
  tracks: ListenTrack[];
  onPlay: (index: number) => void;
  showAlbum?: boolean;
  onChanged?: () => void;
  canShare: boolean;
  onShare: (ids: string[], label: string) => void;
  playlists: ListenPlaylist[];
}) {
  const state = usePlayerState();
  const playingId = state.queue[state.index]?.id;
  const player = listenPlayer();
  if (!tracks.length) return <p className="listen-empty">{t("No songs here yet.")}</p>;
  return (
    <div className="listen-table" role="table" aria-label={t("Songs")}>
      {tracks.map((track, index) => (
        <div key={`${track.id}-${index}`} role="row" className={`listen-row${track.id === playingId ? " playing" : ""}`}
          onDoubleClick={() => onPlay(index)}>
          <span role="cell" className="n">
            <button type="button" className="listen-play-row" aria-label={`Play ${track.title}`} onClick={() => onPlay(index)}>
              {track.id === playingId && state.playing ? "♪" : (track.track_no ?? index + 1)}
            </button>
          </span>
          <span role="cell" className="t">
            <strong>{track.title}</strong>
            <small>{track.artist}{showAlbum ? ` · ${track.album}` : ""}</small>
          </span>
          <span role="cell" className="fmt" title={`${track.bitrate ? `${track.bitrate} kbps, ` : ""}${track.sample_rate ? `${track.sample_rate / 1000} kHz` : ""}${track.bit_depth ? `, ${track.bit_depth}-bit` : ""}`}>
            {track.suffix.toUpperCase()}
          </span>
          <span role="cell" className="r">
            <Stars value={track.rating} onChange={(v) => void setRating(track.id, v).then(onChanged)} />
          </span>
          <span role="cell" className="d">{formatTime(track.duration)}</span>
          <span role="cell" className="a">
            <button type="button" className="listen-icon-btn" aria-label={track.starred ? t("Unstar") : t("Star")} aria-pressed={track.starred}
              onClick={() => void setStarred([track.id], !track.starred).then(onChanged)}>{track.starred ? "♥" : "♡"}</button>
            <RowMenu track={track} playlists={playlists} canShare={canShare}
              onNext={() => player.enqueue([track], true)} onQueue={() => player.enqueue([track])}
              onShare={() => onShare([track.id], track.title)} onChanged={onChanged} />
          </span>
        </div>
      ))}
    </div>
  );
}

function RowMenu({ track, playlists, canShare, onNext, onQueue, onShare, onChanged }: {
  track: ListenTrack; playlists: ListenPlaylist[]; canShare: boolean; onNext: () => void; onQueue: () => void; onShare: () => void; onChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const mine = playlists.filter((p) => p.mine);
  return (
    <div className="listen-menu" ref={ref}>
      <button type="button" className="listen-icon-btn" aria-label={`More for ${track.title}`} aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="listen-menu-pop" role="menu">
          <button role="menuitem" type="button" onClick={() => { onNext(); setOpen(false); }}>{t("Play next")}</button>
          <button role="menuitem" type="button" onClick={() => { onQueue(); setOpen(false); }}>{t("Add to queue")}</button>
          {mine.map((p) => (
            <button key={p.id} role="menuitem" type="button" onClick={() => { void savePlaylist({ id: p.id, add_ids: [track.id] }).then(onChanged); setOpen(false); }}>
              {t("Add to")}{" "}{p.name}
            </button>
          ))}
          <button role="menuitem" type="button" onClick={() => { const name = window.prompt("New playlist name", track.album); if (name) void savePlaylist({ name, track_ids: [track.id] }).then(onChanged); setOpen(false); }}>
            {t("New playlist with this song")}
          </button>
          {canShare && <button role="menuitem" type="button" onClick={() => { onShare(); setOpen(false); }}>{t("Share link…")}</button>}
          {track.file && <span className="listen-menu-path" title={track.file}>{track.file}</span>}
        </div>
      )}
    </div>
  );
}

function AlbumGrid({ albums, onOpen }: { albums: ListenAlbum[]; onOpen: (id: string) => void }) {
  if (!albums.length) return <p className="listen-empty">{t("No albums here yet.")}</p>;
  return (
    <ul className="listen-grid" aria-label={t("Albums")}>
      {albums.map((album) => (
        <li key={album.id}>
          <button type="button" className="listen-card" onClick={() => onOpen(album.id)} title={`${album.name} by ${album.artist}`}>
            <Cover id={album.id} label={album.name} />
            <strong>{album.name}</strong>
            <small>{album.artist}{album.year ? ` · ${album.year}` : ""}</small>
          </button>
          <button type="button" className="listen-card-play" aria-label={`Play ${album.name}`}
            onClick={() => void fetchAlbum(album.id).then((r) => listenPlayer().playQueue(r.tracks))}>▶</button>
        </li>
      ))}
    </ul>
  );
}

const ORDERS: Array<{ id: AlbumOrder; label: string }> = [
  { id: "newest", label: "Recently added" },
  { id: "recent", label: "Recently played" },
  { id: "frequent", label: "Most played" },
  { id: "highest", label: "Top rated" },
  { id: "starred", label: "Loved" },
  { id: "random", label: "Random" },
  { id: "alphabeticalByName", label: "A to Z" },
  { id: "alphabeticalByArtist", label: "By artist" },
  { id: "byYear", label: "By year" },
];

export default function ListenWorkspace() {
  const [status, setStatus] = useState<ListenStatus | null>(null);
  const [view, setView] = useState<ListenView>({ kind: "home" });
  const [history, setHistory] = useState<ListenView[]>([]);
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<"none" | "queue" | "lyrics">("none");
  const [playlists, setPlaylists] = useState<ListenPlaylist[]>([]);
  const [share, setShare] = useState<{ ids: string[]; label: string } | null>(null);
  const [error, setError] = useState("");

  const refreshStatus = useCallback(() => {
    fetchListenStatus().then(setStatus).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  const refreshPlaylists = useCallback(() => {
    fetchPlaylists().then((r) => setPlaylists(r.playlists)).catch(() => undefined);
  }, []);
  useEffect(() => { refreshStatus(); refreshPlaylists(); }, [refreshStatus, refreshPlaylists]);
  useEffect(() => {
    if (!status?.scan.scanning) return;
    const timer = window.setInterval(refreshStatus, 2000);
    return () => window.clearInterval(timer);
  }, [status?.scan.scanning, refreshStatus]);

  // Pick up the queue saved by this person on another device (or a Subsonic player).
  useEffect(() => {
    const player = listenPlayer();
    if (player.state.queue.length) return;
    fetchQueue().then((q) => {
      if (!q.tracks.length || player.state.queue.length) return;
      const index = Math.max(0, q.tracks.findIndex((t) => t.id === q.current));
      void player.restoreQueue(q.tracks, index, q.position / 1000);
    }).catch(() => undefined);
  }, []);

  const go = useCallback((next: ListenView) => {
    setHistory((h) => [...h.slice(-30), view]);
    setView(next);
  }, [view]);
  const back = () => {
    setHistory((h) => {
      const prev = h[h.length - 1];
      if (prev) setView(prev);
      return h.slice(0, -1);
    });
  };

  const canShare = !!status?.can_share;
  const openShare = (ids: string[], label: string) => setShare({ ids, label });
  const empty = status && status.scan.tracks === 0 && !status.scan.scanning;

  return (
    <div className={`listen-workspace panel-${panel}`}>
      <aside className="listen-nav" aria-label={t("Listen sections")}>
        <form role="search" onSubmit={(e) => { e.preventDefault(); if (query.trim()) go({ kind: "search", q: query.trim() }); }}>
          <input type="search" placeholder={t("Search music")} title={t("Search songs, albums and artists")} aria-label={t("Search music")} value={query} onChange={(e) => setQuery(e.target.value)} />
        </form>
        <NavButton active={view.kind === "home"} onClick={() => go({ kind: "home" })}>{t("Home")}</NavButton>
        <NavButton active={view.kind === "albums" && !view.audiobooks} onClick={() => go({ kind: "albums", order: "alphabeticalByName" })}>{t("Albums")}</NavButton>
        <NavButton active={view.kind === "artists" || view.kind === "artist"} onClick={() => go({ kind: "artists" })}>{t("Artists")}</NavButton>
        <NavButton active={view.kind === "genres"} onClick={() => go({ kind: "genres" })}>{t("Genres")}</NavButton>
        <NavButton active={view.kind === "starred"} onClick={() => go({ kind: "starred" })}>{t("Loved")}</NavButton>
        <NavButton active={view.kind === "playlists" || view.kind === "playlist"} onClick={() => go({ kind: "playlists" })}>{t("Playlists")}</NavButton>
        <NavButton active={view.kind === "albums" && !!view.audiobooks} onClick={() => go({ kind: "albums", order: "alphabeticalByName", audiobooks: true })}>{t("Audiobooks")}</NavButton>
        <NavButton active={view.kind === "podcasts"} onClick={() => go({ kind: "podcasts" })}>{t("Podcasts and radio")}</NavButton>
        <NavButton active={view.kind === "settings"} onClick={() => go({ kind: "settings" })}>{t("Players and settings")}</NavButton>
        <InstallAppButton />
        {status && (
          <p className="listen-nav-stats">
            {status.scan.scanning ? `Indexing… ${status.scan.count} files` : `${status.scan.albums} albums · ${status.scan.tracks} songs`}
          </p>
        )}
        {playlists.length > 0 && (
          <div className="listen-nav-playlists">
            <h3>{t("Playlists")}</h3>
            {playlists.slice(0, 20).map((p) => (
              <NavButton key={p.id} active={view.kind === "playlist" && view.id === p.id} onClick={() => go({ kind: "playlist", id: p.id })}>{p.name}</NavButton>
            ))}
          </div>
        )}
      </aside>
      <section className="listen-main" aria-live="polite">
        {history.length > 0 && <button type="button" className="listen-back" onClick={back}>{t("← Back")}</button>}
        {error && <p className="listen-error" role="alert">{error}</p>}
        {empty && view.kind !== "settings" && (
          <div className="listen-onboard">
            <h2>{t("Build your listening library")}</h2>
            <p>{t("Audiotheca indexes the music in your library folders: albums, artists, cover art, lyrics and ReplayGain. Files shorter than")}{" "}{status?.settings.min_seconds ?? 20}{" "}{t("seconds (one-shots and loops) stay out.")}</p>
            {status?.is_admin ? <Button variant="primary" onClick={() => go({ kind: "settings" })}>{t("Choose music folders and index")}</Button> : <p>{t("Ask an admin to index the music folders.")}</p>}
          </div>
        )}
        {!empty && <ViewBody view={view} go={go} canShare={canShare} onShare={openShare} playlists={playlists} refreshPlaylists={refreshPlaylists} />}
        {view.kind === "settings" && status && <ListenSettingsView status={status} onChanged={refreshStatus} />}
      </section>
      {panel === "queue" && <QueuePanel onClose={() => setPanel("none")} />}
      {panel === "lyrics" && <LyricsPanelLazy onClose={() => setPanel("none")} />}
      <NowPlayingBar panel={panel} onPanel={setPanel} onOpenAlbum={(id) => go({ kind: "album", id })} />
      {share && <ShareDialog ids={share.ids} label={share.label} onClose={() => setShare(null)} />}
    </div>
  );
}

function InstallAppButton() {
  const { canInstall, install } = usePwaInstall();
  if (!canInstall) return null;
  return <button type="button" className="listen-nav-btn install" onClick={() => void install()} title={t("Add Audiotheca to your home screen or desktop")}>{t("⤓ Install as an app")}</button>;
}

function NavButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="listen-nav-btn" aria-current={active ? "page" : undefined} onClick={onClick}>{children}</button>;
}

function useLoad<T>(load: () => Promise<T>, deps: unknown[]): [T | null, () => void, string] {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setError("");
    load().then((d) => alive && setData(d)).catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return [data, () => setTick((t) => t + 1), error];
}

function ViewBody({ view, go, canShare, onShare, playlists, refreshPlaylists }: {
  view: ListenView; go: (v: ListenView) => void; canShare: boolean; onShare: (ids: string[], label: string) => void;
  playlists: ListenPlaylist[]; refreshPlaylists: () => void;
}) {
  const shared = { canShare, onShare, playlists };
  switch (view.kind) {
    case "home": return <HomeView go={go} {...shared} />;
    case "albums": return <AlbumsView view={view} go={go} />;
    case "album": return <AlbumView id={view.id} go={go} {...shared} refreshPlaylists={refreshPlaylists} />;
    case "artists": return <ArtistsView go={go} />;
    case "artist": return <ArtistView id={view.id} go={go} />;
    case "search": return <SearchView q={view.q} go={go} {...shared} />;
    case "playlists": return <PlaylistsView go={go} playlists={playlists} refresh={refreshPlaylists} />;
    case "playlist": return <PlaylistView id={view.id} {...shared} refreshPlaylists={refreshPlaylists} go={go} />;
    case "starred": return <StarredView go={go} {...shared} />;
    case "genres": return <GenresView go={go} />;
    case "podcasts": return <PodcastsView />;
    default: return null;
  }
}

function HomeView({ go, canShare, onShare, playlists }: { go: (v: ListenView) => void; canShare: boolean; onShare: (ids: string[], l: string) => void; playlists: ListenPlaylist[] }) {
  const [recent] = useLoad(() => fetchAlbums("recent", { size: 12 }), []);
  const [added] = useLoad(() => fetchAlbums("newest", { size: 12 }), []);
  const [frequent] = useLoad(() => fetchAlbums("frequent", { size: 12 }), []);
  const [mix, reloadMix] = useLoad(() => fetchRandomTracks(25), []);
  return (
    <div className="listen-home">
      <header className="listen-head">
        <h2>{t("Listen")}</h2>
        <div className="listen-actions">
          <Button variant="primary" onClick={() => void fetchRandomTracks(100).then((r) => listenPlayer().playQueue(r.tracks))}>{t("Shuffle everything")}</Button>
        </div>
      </header>
      {!!recent?.albums.length && <Shelf title={t("Recently played")} more={() => go({ kind: "albums", order: "recent" })}><AlbumGrid albums={recent.albums} onOpen={(id) => go({ kind: "album", id })} /></Shelf>}
      {!!added?.albums.length && <Shelf title={t("Recently added")} more={() => go({ kind: "albums", order: "newest" })}><AlbumGrid albums={added.albums} onOpen={(id) => go({ kind: "album", id })} /></Shelf>}
      {!!frequent?.albums.length && <Shelf title={t("Most played")} more={() => go({ kind: "albums", order: "frequent" })}><AlbumGrid albums={frequent.albums} onOpen={(id) => go({ kind: "album", id })} /></Shelf>}
      {mix && (
        <Shelf title={t("Random mix")} action={<Button size="sm" onClick={reloadMix}>{t("New mix")}</Button>}>
          <TrackTable tracks={mix.tracks} onPlay={(i) => void listenPlayer().playQueue(mix.tracks, i)} canShare={canShare} onShare={onShare} playlists={playlists} onChanged={reloadMix} />
        </Shelf>
      )}
    </div>
  );
}

function Shelf({ title, more, action, children }: { title: string; more?: () => void; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="listen-shelf">
      <header><h3>{title}</h3>{action}{more && <button type="button" className="listen-link" onClick={more}>{t("See all")}</button>}</header>
      {children}
    </section>
  );
}

function AlbumsView({ view, go }: { view: Extract<ListenView, { kind: "albums" }>; go: (v: ListenView) => void }) {
  const [order, setOrder] = useState<AlbumOrder>(view.order);
  const [albums, setAlbums] = useState<ListenAlbum[]>([]);
  const [done, setDone] = useState(false);
  const page = 120;
  const load = useCallback((offset: number) => {
    void fetchAlbums(order, { size: page, offset, genre: view.genre, audiobooks: view.audiobooks ? true : undefined }).then((r) => {
      setAlbums((prev) => (offset ? [...prev, ...r.albums] : r.albums));
      setDone(r.albums.length < page);
    });
  }, [order, view.genre, view.audiobooks]);
  useEffect(() => { load(0); }, [load]);
  return (
    <div>
      <header className="listen-head">
        <h2>{view.audiobooks ? t("Audiobooks") : view.genre ? view.genre : t("Albums")}</h2>
        <div className="listen-chips" role="group" aria-label={t("Sort albums")}>
          {ORDERS.map((o) => (
            <button key={o.id} type="button" className="listen-chip" aria-pressed={order === o.id} onClick={() => setOrder(o.id)}>{o.label}</button>
          ))}
        </div>
      </header>
      <AlbumGrid albums={albums} onOpen={(id) => go({ kind: "album", id })} />
      {!done && albums.length > 0 && <Button onClick={() => load(albums.length)}>{t("Show more")}</Button>}
    </div>
  );
}

function AlbumView({ id, go, canShare, onShare, playlists, refreshPlaylists }: {
  id: string; go: (v: ListenView) => void; canShare: boolean; onShare: (ids: string[], l: string) => void; playlists: ListenPlaylist[]; refreshPlaylists: () => void;
}) {
  const [data, reload, error] = useLoad(() => fetchAlbum(id), [id]);
  const tracks = useMemo(() => data?.tracks ?? [], [data]);
  const discs = useMemo(() => new Set(tracks.map((t) => t.disc_no ?? 1)).size, [tracks]);
  if (error) return <p className="listen-error">{error}</p>;
  if (!data) return <p className="listen-empty">{t("Loading…")}</p>;
  const { album } = data;
  const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const formats = [...new Set(tracks.map((t) => t.suffix.toUpperCase()))].join(", ");
  const book = album.audiobook > 0;
  return (
    <div>
      <header className="listen-hero">
        <Cover id={album.id} size={600} label={album.name} />
        <div>
          <small>{book ? t("Audiobook") : t("Album")}</small>
          <h2>{album.name}</h2>
          <p><button type="button" className="listen-link" onClick={() => go({ kind: "artist", id: album.artist_id })}>{album.artist}</button>
            {album.year ? ` · ${album.year}` : ""}{album.genre ? ` · ${album.genre}` : ""} · {tracks.length}{" "}{t("songs ·")}{" "}{formatTime(total)}{discs > 1 ? ` · ${discs} discs` : ""} · {formats}</p>
          <div className="listen-actions">
            <Button variant="primary" onClick={() => void listenPlayer().playQueue(tracks)}>{t("Play")}</Button>
            <Button onClick={() => { listenPlayer().updateSettings({ shuffle: true }); void listenPlayer().playQueue(tracks); }}>{t("Shuffle")}</Button>
            <Button onClick={() => listenPlayer().enqueue(tracks)}>{t("Add to queue")}</Button>
            <Button aria-pressed={album.starred} onClick={() => void setStarred([album.id], !album.starred).then(reload)}>{album.starred ? t("♥ Loved") : t("♡ Love")}</Button>
            <Button onClick={() => { const name = window.prompt("Playlist name", album.name); if (name) void savePlaylist({ name, track_ids: tracks.map((t) => t.id) }).then(refreshPlaylists); }}>{t("Save as playlist")}</Button>
            {canShare && <Button onClick={() => onShare([album.id], album.name)}>{t("Share link")}</Button>}
          </div>
        </div>
      </header>
      <TrackTable tracks={tracks} showAlbum={false} onPlay={(i) => void listenPlayer().playQueue(tracks, i)} onChanged={reload} canShare={canShare} onShare={onShare} playlists={playlists} />
      {book && Array.isArray(tracks[0]?.chapters) && tracks[0].chapters.length > 0 && (
        <section className="listen-shelf">
          <h3>{t("Chapters")}</h3>
          <ol className="listen-chapters">
            {tracks[0].chapters.map((c, i) => (
              <li key={i}><button type="button" className="listen-link" onClick={() => void listenPlayer().playQueue(tracks, 0, c.start)}>{formatTime(c.start)} {c.title}</button></li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function ArtistsView({ go }: { go: (v: ListenView) => void }) {
  const [data] = useLoad(() => fetchArtists(), []);
  const [filter, setFilter] = useState("");
  const artists = (data?.artists ?? []).filter((a) => !filter || a.name.toLowerCase().includes(filter.toLowerCase()));
  const groups = useMemo(() => {
    const map = new Map<string, ListenArtist[]>();
    for (const a of artists) {
      const name = a.name.replace(/^(the|a|an)\s+/i, "");
      const letter = /[a-z]/i.test(name[0] ?? "") ? name[0].toUpperCase() : "#";
      map.set(letter, [...(map.get(letter) ?? []), a]);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
  }, [artists]);
  return (
    <div>
      <header className="listen-head"><h2>{t("Artists")}</h2><input type="search" aria-label={t("Filter artists")} placeholder={t("Filter")} value={filter} onChange={(e) => setFilter(e.target.value)} /></header>
      {groups.map(([letter, list]) => (
        <section key={letter} className="listen-shelf">
          <h3>{letter}</h3>
          <ul className="listen-grid artists">
            {list.map((a) => (
              <li key={a.id}><button type="button" className="listen-card" onClick={() => go({ kind: "artist", id: a.id })}>
                <Cover id={a.id} label={a.name} round /><strong>{a.name}</strong><small>{a.album_count} albums</small>
              </button></li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ArtistView({ id, go }: { id: string; go: (v: ListenView) => void }) {
  const [data, reload] = useLoad(() => fetchArtist(id), [id]);
  if (!data) return <p className="listen-empty">{t("Loading…")}</p>;
  const playAll = async (shuffle: boolean) => {
    const all = (await Promise.all(data.albums.map((a) => fetchAlbum(a.id)))).flatMap((r) => r.tracks);
    if (shuffle) listenPlayer().updateSettings({ shuffle: true });
    await listenPlayer().playQueue(all);
  };
  return (
    <div>
      <header className="listen-hero">
        <Cover id={data.artist.id} size={400} label={data.artist.name} round />
        <div>
          <small>{t("Artist")}</small><h2>{data.artist.name}</h2>
          <p>{data.albums.length}{" "}{t("albums ·")}{" "}{data.artist.song_count} songs</p>
          <div className="listen-actions">
            <Button variant="primary" onClick={() => void playAll(false)}>{t("Play all")}</Button>
            <Button onClick={() => void playAll(true)}>{t("Shuffle")}</Button>
            <Button onClick={() => void setStarred([data.artist.id], !data.artist.starred).then(reload)}>{data.artist.starred ? t("♥ Loved") : t("♡ Love")}</Button>
          </div>
        </div>
      </header>
      <AlbumGrid albums={data.albums} onOpen={(albumId) => go({ kind: "album", id: albumId })} />
    </div>
  );
}

function SearchView({ q, go, canShare, onShare, playlists }: { q: string; go: (v: ListenView) => void; canShare: boolean; onShare: (ids: string[], l: string) => void; playlists: ListenPlaylist[] }) {
  const [data, reload] = useLoad(() => searchListen(q), [q]);
  if (!data) return <p className="listen-empty">{t("Searching…")}</p>;
  return (
    <div>
      <header className="listen-head"><h2>{t("Results for “")}{q}”</h2></header>
      {data.artists.length > 0 && <Shelf title={t("Artists")}><ul className="listen-grid artists">{data.artists.map((a) => (
        <li key={a.id}><button type="button" className="listen-card" onClick={() => go({ kind: "artist", id: a.id })}><Cover id={a.id} label={a.name} round /><strong>{a.name}</strong></button></li>
      ))}</ul></Shelf>}
      {data.albums.length > 0 && <Shelf title={t("Albums")}><AlbumGrid albums={data.albums} onOpen={(id) => go({ kind: "album", id })} /></Shelf>}
      <Shelf title={t("Songs")}><TrackTable tracks={data.songs} onPlay={(i) => void listenPlayer().playQueue(data.songs, i)} onChanged={reload} canShare={canShare} onShare={onShare} playlists={playlists} /></Shelf>
    </div>
  );
}

function StarredView({ go, canShare, onShare, playlists }: { go: (v: ListenView) => void; canShare: boolean; onShare: (ids: string[], l: string) => void; playlists: ListenPlaylist[] }) {
  const [data, reload] = useLoad(() => fetchStarred(), []);
  if (!data) return <p className="listen-empty">{t("Loading…")}</p>;
  return (
    <div>
      <header className="listen-head"><h2>{t("Loved")}</h2>
        {data.songs.length > 0 && <Button variant="primary" onClick={() => void listenPlayer().playQueue(data.songs)}>{t("Play loved songs")}</Button>}
      </header>
      {data.albums.length > 0 && <Shelf title={t("Albums")}><AlbumGrid albums={data.albums} onOpen={(id) => go({ kind: "album", id })} /></Shelf>}
      <Shelf title={t("Songs")}><TrackTable tracks={data.songs} onPlay={(i) => void listenPlayer().playQueue(data.songs, i)} onChanged={reload} canShare={canShare} onShare={onShare} playlists={playlists} /></Shelf>
    </div>
  );
}

function GenresView({ go }: { go: (v: ListenView) => void }) {
  const [data] = useLoad(() => fetchGenres(), []);
  return (
    <div>
      <header className="listen-head"><h2>{t("Genres")}</h2></header>
      <div className="listen-chips wrap">
        {(data?.genres ?? []).map((g) => (
          <span key={g.name} className="listen-genre">
            <button type="button" className="listen-chip" onClick={() => go({ kind: "albums", order: "alphabeticalByName", genre: g.name })}>{g.name} <small>{g.albums}</small></button>
            <button type="button" className="listen-icon-btn" aria-label={`Play ${g.name} mix`} onClick={() => void fetchRandomTracks(100, g.name).then((r) => listenPlayer().playQueue(r.tracks))}>▶</button>
          </span>
        ))}
      </div>
    </div>
  );
}

function PlaylistsView({ go, playlists, refresh }: { go: (v: ListenView) => void; playlists: ListenPlaylist[]; refresh: () => void }) {
  return (
    <div>
      <header className="listen-head"><h2>{t("Playlists")}</h2>
        <Button variant="primary" onClick={() => { const name = window.prompt("Playlist name"); if (name) void savePlaylist({ name }).then(refresh); }}>{t("New playlist")}</Button>
      </header>
      {!playlists.length && <p className="listen-empty">{t("No playlists yet. Use ⋯ on any song, or “Save as playlist” on an album.")}</p>}
      <ul className="listen-grid">
        {playlists.map((p) => (
          <li key={p.id}><button type="button" className="listen-card" onClick={() => go({ kind: "playlist", id: p.id })}>
            <Cover id={p.id} label={p.name} /><strong>{p.name}</strong><small>{p.song_count} songs{p.mine ? "" : ` · by ${p.owner_name}`}{p.public ? t(" · shared") : ""}</small>
          </button></li>
        ))}
      </ul>
    </div>
  );
}

function PlaylistView({ id, canShare, onShare, playlists, refreshPlaylists, go }: {
  id: string; canShare: boolean; onShare: (ids: string[], l: string) => void; playlists: ListenPlaylist[]; refreshPlaylists: () => void; go: (v: ListenView) => void;
}) {
  const [data, reload, error] = useLoad(() => fetchPlaylist(id), [id]);
  if (error) return <p className="listen-error">{error}</p>;
  if (!data) return <p className="listen-empty">{t("Loading…")}</p>;
  const { playlist, tracks } = data;
  const update = (body: Parameters<typeof savePlaylist>[0]) => void savePlaylist({ id, ...body }).then(() => { reload(); refreshPlaylists(); });
  return (
    <div>
      <header className="listen-hero">
        <Cover id={playlist.id} size={400} label={playlist.name} />
        <div>
          <small>{t("Playlist")}{playlist.mine ? "" : ` by ${playlist.owner_name}`}</small><h2>{playlist.name}</h2>
          <p>{tracks.length}{" "}{t("songs ·")}{" "}{formatTime(tracks.reduce((s, t) => s + t.duration, 0))}{playlist.comment ? ` · ${playlist.comment}` : ""}</p>
          <div className="listen-actions">
            <Button variant="primary" onClick={() => void listenPlayer().playQueue(tracks)}>{t("Play")}</Button>
            <Button onClick={() => { listenPlayer().updateSettings({ shuffle: true }); void listenPlayer().playQueue(tracks); }}>{t("Shuffle")}</Button>
            {playlist.mine && <Button onClick={() => { const name = window.prompt("Rename playlist", playlist.name); if (name) update({ name }); }}>{t("Rename")}</Button>}
            {playlist.mine && <Button aria-pressed={!!playlist.public} onClick={() => update({ public: !playlist.public })}>{playlist.public ? t("Shared with everyone here") : t("Only me")}</Button>}
            {playlist.mine && <Button onClick={() => update({ track_ids: listenPlayer().state.queue.map((t) => t.id) })} title={t("Replace this playlist with the current play queue")}>{t("Save queue here")}</Button>}
            {canShare && <Button onClick={() => onShare([playlist.id], playlist.name)}>{t("Share link")}</Button>}
            {playlist.mine && <Button variant="danger" onClick={() => { if (window.confirm(`Delete the playlist “${playlist.name}”? The songs stay in the library.`)) void deletePlaylist(id).then(() => { refreshPlaylists(); go({ kind: "playlists" }); }); }}>{t("Delete")}</Button>}
          </div>
        </div>
      </header>
      <TrackTable tracks={tracks} onPlay={(i) => void listenPlayer().playQueue(tracks, i)} onChanged={reload} canShare={canShare} onShare={onShare} playlists={playlists} />
    </div>
  );
}

function QueuePanel({ onClose }: { onClose: () => void }) {
  const state = usePlayerState();
  const player = listenPlayer();
  const [drag, setDrag] = useState(-1);
  return (
    <aside className="listen-side" aria-label={t("Play queue")}>
      <header><h3>{t("Queue")}</h3><span>{state.queue.length} songs</span>
        <Button size="sm" onClick={() => player.clearQueue()}>{t("Clear")}</Button>
        <button type="button" className="listen-icon-btn" aria-label={t("Close queue")} onClick={onClose}>×</button>
      </header>
      <ol className="listen-queue">
        {state.queue.map((t, i) => (
          <li key={`${t.id}-${i}`} className={i === state.index ? "playing" : ""} draggable
            onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()}
            onDrop={() => { if (drag >= 0) player.move(drag, i); setDrag(-1); }}>
            <button type="button" className="t" onClick={() => void player.jump(i)}><strong>{t.title}</strong><small>{t.artist}</small></button>
            <span className="d">{formatTime(t.duration)}</span>
            <button type="button" className="listen-icon-btn" aria-label={`Move ${t.title} up`} disabled={i === 0} onClick={() => player.move(i, i - 1)}>↑</button>
            <button type="button" className="listen-icon-btn" aria-label={`Remove ${t.title}`} onClick={() => player.removeAt(i)}>×</button>
          </li>
        ))}
      </ol>
    </aside>
  );
}

const LyricsPanel = lazy(() => import("./LyricsPanel").then((m) => ({ default: m.LyricsPanel })));

function LyricsPanelLazy({ onClose }: { onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <LyricsPanel onClose={onClose} />
    </Suspense>
  );
}
