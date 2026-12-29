import { apiUrl, deleteJson, getJson, issueAccessTicket, postJson, putJson } from "./http";

export interface ListenTrack {
  id: string;
  title: string;
  artist: string;
  artist_id: string;
  album: string;
  album_id: string;
  album_artist: string;
  track_no: number | null;
  disc_no: number | null;
  year: number | null;
  genre: string;
  duration: number;
  bitrate: number;
  sample_rate: number;
  bit_depth: number;
  channels: number;
  suffix: string;
  file?: string;
  rg_track_gain: number | null;
  rg_album_gain: number | null;
  rg_track_peak: number | null;
  rg_album_peak: number | null;
  audiobook: number;
  chapters?: Array<{ start: number; title: string }>;
  has_cover: boolean;
  has_lyrics: boolean;
  starred: boolean;
  rating: number;
  play_count: number;
}

export interface ListenAlbum {
  id: string;
  name: string;
  artist: string;
  artist_id: string;
  year: number | null;
  genre: string;
  song_count: number;
  duration: number;
  has_cover: boolean;
  audiobook: number;
  starred: boolean;
  rating: number;
  play_count: number;
}

export interface ListenArtist {
  id: string;
  name: string;
  album_count: number;
  song_count: number;
  has_cover: boolean;
  starred: boolean;
}

export interface ListenPlaylist {
  id: string;
  name: string;
  comment: string;
  public: number;
  owner_name: string;
  song_count: number;
  duration: number;
  mine: boolean;
}

export interface ServerConfig {
  subsonic_enabled: boolean;
  shares_enabled: boolean;
  members_can_share: boolean;
  share_max_days: number;
  dlna_enabled: boolean;
  allow_transcoding: boolean;
}

export interface ListenSettings {
  music_folders: string[];
  min_seconds: number;
  include_audiobooks: boolean;
  lyrics_online: boolean;
}

export interface ListenStatus {
  scan: { scanning: boolean; count: number; tracks: number; albums: number; artists: number; last_scan: number | null; error: string };
  settings: ListenSettings;
  server: ServerConfig;
  music_folders: string[];
  library_roots: string[];
  ffmpeg: boolean;
  is_admin: boolean;
  player_username: string;
  server_url: string;
  can_share: boolean;
}

export interface AppPassword {
  id: string;
  label: string;
  kind: "password" | "apikey";
  username: string;
  created_at: number;
  last_used_at: number | null;
  last_client: string;
  secret?: string;
}

export interface ShareLink {
  id: string;
  token: string;
  url: string;
  description: string;
  kind: string;
  track_ids: string[];
  created_at: number;
  expires_at: number | null;
  visit_count: number;
  max_visits: number | null;
  allow_download: number;
  has_password: boolean;
  expired: boolean;
  username: string;
}

export interface LyricsResult {
  source: string;
  synced: boolean;
  lines: Array<{ start?: number; value: string }>;
  offset: number;
}

export interface PodcastChannel {
  id: string;
  url: string;
  title: string;
  description: string;
  status: string;
  error: string;
  keep_latest: number;
  episode_count: number;
  downloaded: number;
  image_file: string;
}

export interface PodcastEpisode {
  id: string;
  channel_id: string;
  title: string;
  description: string;
  published_at: number | null;
  duration: number;
  status: string;
  error: string;
  resume_ms: number;
  chapters?: Array<{ start: number; title: string }>;
}

export interface RadioStation {
  id: string;
  name: string;
  stream_url: string;
  home_url: string;
}

export type AlbumOrder = "alphabeticalByName" | "alphabeticalByArtist" | "newest" | "recent" | "frequent" | "highest" | "starred" | "random" | "byYear" | "byGenre";

const MEDIA_SCOPE = "/api/listen/media";
let mediaTicket: { value: string; at: number } | null = null;
let ticketInFlight: Promise<string> | null = null;
// Tickets live an hour on the server; renew well before that.
const TICKET_MAX_AGE_MS = 40 * 60 * 1000;

/** A reusable ticket for <audio> and <img> elements, which can't send headers. */
export async function listenMediaTicket(): Promise<string> {
  if (mediaTicket && Date.now() - mediaTicket.at < TICKET_MAX_AGE_MS) return mediaTicket.value;
  if (ticketInFlight) return ticketInFlight;
  ticketInFlight = issueAccessTicket({ scope: MEDIA_SCOPE })
    .then((value) => {
      mediaTicket = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      ticketInFlight = null;
    });
  return ticketInFlight;
}

export function forgetListenTicket(): void {
  mediaTicket = null;
}

export async function streamUrl(trackId: string, options: { format?: string; maxBitrate?: number } = {}): Promise<string> {
  const ticket = await listenMediaTicket();
  const params = new URLSearchParams({ ticket });
  if (options.format) params.set("format", options.format);
  if (options.maxBitrate) params.set("max_bitrate", String(options.maxBitrate));
  return apiUrl(`/listen/media/stream/${encodeURIComponent(trackId)}?${params}`);
}

export async function coverUrl(itemId: string, size = 300): Promise<string> {
  const ticket = await listenMediaTicket();
  return apiUrl(`/listen/media/cover/${encodeURIComponent(itemId)}?size=${size}&ticket=${encodeURIComponent(ticket)}`);
}

export const fetchListenStatus = () => getJson<ListenStatus>("/listen");
export const saveListenSettings = (body: Partial<ListenSettings & ServerConfig>) =>
  putJson<{ settings: ListenSettings; server: ServerConfig }>("/listen/settings", body);
export const startListenScan = (full = false) => postJson<{ started: boolean }>("/listen/scan", { full });

export function fetchAlbums(type: AlbumOrder, options: { size?: number; offset?: number; genre?: string; audiobooks?: boolean } = {}) {
  const params = new URLSearchParams({ type, size: String(options.size ?? 60), offset: String(options.offset ?? 0) });
  if (options.genre) params.set("genre", options.genre);
  if (options.audiobooks !== undefined) params.set("audiobooks", String(options.audiobooks));
  return getJson<{ albums: ListenAlbum[] }>(`/listen/albums?${params}`);
}
export const fetchAlbum = (id: string) => getJson<{ album: ListenAlbum; tracks: ListenTrack[] }>(`/listen/albums/${encodeURIComponent(id)}`);
export const fetchArtists = () => getJson<{ artists: ListenArtist[] }>("/listen/artists");
export const fetchArtist = (id: string) => getJson<{ artist: ListenArtist; albums: ListenAlbum[] }>(`/listen/artists/${encodeURIComponent(id)}`);
export const searchListen = (q: string) =>
  getJson<{ artists: ListenArtist[]; albums: ListenAlbum[]; songs: ListenTrack[] }>(`/listen/search?q=${encodeURIComponent(q)}`);
export const fetchGenres = () => getJson<{ genres: Array<{ name: string; songs: number; albums: number }> }>("/listen/genres");
export const fetchRandomTracks = (size = 50, genre?: string) =>
  getJson<{ tracks: ListenTrack[] }>(`/listen/random?size=${size}${genre ? `&genre=${encodeURIComponent(genre)}` : ""}`);
export const fetchTracks = (ids: string[]) => postJson<{ tracks: ListenTrack[] }>("/listen/tracks", { ids });
export const fetchStarred = () => getJson<{ songs: ListenTrack[]; albums: ListenAlbum[]; artists: ListenArtist[] }>("/listen/starred");
export const setStarred = (ids: string[], starred: boolean) => postJson("/listen/star", { ids, starred });
export const setRating = (id: string, rating: number) => postJson("/listen/rating", { id, rating });
export const reportPlayed = (id: string, nowPlaying = false, played?: number) => postJson("/listen/played", { id, now_playing: nowPlaying, played });
export const fetchLyrics = (id: string) => getJson<LyricsResult>(`/listen/lyrics/${encodeURIComponent(id)}`);
export const saveLyrics = (id: string, text: string) => putJson<LyricsResult>(`/listen/lyrics/${encodeURIComponent(id)}`, { text });

export const fetchPlaylists = () => getJson<{ playlists: ListenPlaylist[] }>("/listen/playlists");
export const fetchPlaylist = (id: string) =>
  getJson<{ playlist: ListenPlaylist; tracks: ListenTrack[] }>(`/listen/playlists/${encodeURIComponent(id)}`);
export const savePlaylist = (body: { id?: string; name?: string; comment?: string; public?: boolean; track_ids?: string[]; add_ids?: string[] }) =>
  postJson<{ id: string }>("/listen/playlists", body);
export const deletePlaylist = (id: string) => deleteJson(`/listen/playlists/${encodeURIComponent(id)}`);

export const fetchQueue = () => getJson<{ ids: string[]; current: string; position: number; tracks: ListenTrack[] }>("/listen/queue");
export const saveQueue = (ids: string[], current: string | null, positionMs: number) =>
  putJson("/listen/queue", { ids, current, position: Math.round(positionMs) });
export const saveBookmark = (id: string, positionMs: number) => putJson(`/listen/bookmarks/${encodeURIComponent(id)}`, { position_ms: Math.round(positionMs) });
export const fetchBookmarks = () => getJson<{ bookmarks: Array<{ track_id: string; position_ms: number }> }>("/listen/bookmarks");

export const fetchAppPasswords = (everyone = false) => getJson<{ app_passwords: AppPassword[] }>(`/listen/app-passwords${everyone ? "?everyone=true" : ""}`);
export const createAppPassword = (label: string, kind: "password" | "apikey" = "password") =>
  postJson<AppPassword>("/listen/app-passwords", { label, kind });
export const deleteAppPassword = (id: string) => deleteJson(`/listen/app-passwords/${encodeURIComponent(id)}`);

export const fetchShares = (everyone = false) => getJson<{ shares: ShareLink[] }>(`/listen/shares${everyone ? "?everyone=true" : ""}`);
export const createShare = (body: { ids: string[]; description?: string; days?: number; allow_download?: boolean; password?: string; max_visits?: number }) =>
  postJson<ShareLink>("/listen/shares", body);
export const deleteShare = (id: string) => deleteJson(`/listen/shares/${encodeURIComponent(id)}`);

export const fetchPodcasts = () => getJson<{ channels: PodcastChannel[]; radio: RadioStation[] }>("/listen/podcasts");
export const fetchPodcast = (id: string) => getJson<{ channel: PodcastChannel; episodes: PodcastEpisode[] }>(`/listen/podcasts/${encodeURIComponent(id)}`);
export const addPodcast = (url: string, keepLatest = 0) => postJson<{ channel: PodcastChannel }>("/listen/podcasts", { url, keep_latest: keepLatest });
export const refreshPodcast = (id: string) => postJson(`/listen/podcasts/${encodeURIComponent(id)}/refresh`, {});
export const deletePodcast = (id: string) => deleteJson(`/listen/podcasts/${encodeURIComponent(id)}`);
export const downloadEpisode = (id: string) => postJson(`/listen/episodes/${encodeURIComponent(id)}/download`, {});
export const deleteEpisode = (id: string) => deleteJson(`/listen/episodes/${encodeURIComponent(id)}`);
export const addRadio = (name: string, streamUrl: string, homeUrl = "") => postJson("/listen/radio", { name, stream_url: streamUrl, home_url: homeUrl });
export const deleteRadio = (id: string) => deleteJson(`/listen/radio/${encodeURIComponent(id)}`);

// --------------------------------------------------------------------------- speakers

export interface CastSettingsValues {
  lan_url: string;
  manual_renderers: string[];
  snapcast_host: string;
  snapcast_control_port: number;
  snapcast_stream_port: number;
  snapcast_stream_name: string;
  compat_mp3: boolean;
  dlna_name: string;
}

export interface CastOverview {
  settings: CastSettingsValues;
  dlna: { running: boolean; error: string; enabled: boolean };
  snapcast_configured: boolean;
  suggested_lan_url: string;
}

export interface RendererStatus {
  device: string;
  name: string;
  state: string;
  index: number;
  queue: string[];
  position: number;
  duration: number;
  track: { id: string; title: string; artist: string; album_id: string } | null;
  volume: number | null;
  error: string;
}

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  manufacturer: string;
  volume_control: boolean;
  session: RendererStatus | null;
}

export interface SnapcastClient {
  id: string;
  name: string;
  connected: boolean;
  volume: number;
  muted: boolean;
  latency: number;
}

export interface SnapcastGroup {
  id: string;
  name: string;
  stream_id: string;
  muted: boolean;
  clients: SnapcastClient[];
}

export interface SnapcastPlaying {
  playing: boolean;
  paused: boolean;
  index: number;
  queue: string[];
  position: number;
  track: { id: string; title: string; artist: string; album_id: string } | null;
  error: string;
}

export interface SnapcastOverview {
  configured: boolean;
  error?: string;
  groups: SnapcastGroup[];
  streams: Array<{ id: string; status: string; uri: string }>;
  playing: SnapcastPlaying;
}

export const fetchCast = () => getJson<CastOverview>("/listen/cast");
export const saveCastSettings = (body: Partial<CastSettingsValues> & { dlna_enabled?: boolean }) =>
  putJson<Pick<CastOverview, "settings" | "dlna">>("/listen/cast/settings", body);
export const fetchCastDevices = (refresh = false) => getJson<{ devices: CastDevice[] }>(`/listen/cast/devices${refresh ? "?refresh=true" : ""}`);
export const castPlay = (deviceId: string, trackIds: string[], index: number, position: number) =>
  postJson<RendererStatus>(`/listen/cast/devices/${encodeURIComponent(deviceId)}/play`, { track_ids: trackIds, index, position });
export const castControl = (deviceId: string, action: string, value?: number) =>
  postJson<RendererStatus>(`/listen/cast/devices/${encodeURIComponent(deviceId)}/control`, { action, value });
export const fetchSnapcast = () => getJson<SnapcastOverview>("/listen/cast/snapcast");
export const snapcastControl = (action: string, target: string, value?: unknown) =>
  postJson<SnapcastOverview>("/listen/cast/snapcast/control", { action, target, value });
export const snapcastPlay = (trackIds: string[], index: number, position: number) =>
  postJson<SnapcastPlaying>("/listen/cast/snapcast/play", { track_ids: trackIds, index, position });
export const snapcastTransport = (action: string, value?: number) =>
  postJson<SnapcastPlaying>("/listen/cast/snapcast/transport", { action, value });
