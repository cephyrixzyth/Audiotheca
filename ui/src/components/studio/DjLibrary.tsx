import { useRef, useState } from "react";
import { browseDirectory, browseSearch, resolveDjPaths, type BrowseEntry } from "../../api/client";
import { Button } from "../../ui";
import type { DeckId } from "../../studio/dj/engine";
import { libraryKey, type CollectionTrack, type DjCollection } from "../../studio/dj/collection";
import { IMPORT_CUE_SLOTS, parseDjLibrary, rekordboxXml } from "../../studio/dj/djImport";
import { setPlaylist } from "../../studio/dj/history";
import { camelotName } from "../../studio/dj/key";
import { download } from "./studioPrefs";

import { t } from "../../i18n";
// The library stream endpoint whitelists these audio formats.
const AUDIO_FILE = /\.(wav|wave|mp3|flac|ogg|opus|aif|aiff|m4a)$/i;
type Listing = { entries: BrowseEntry[]; parent: string | null; cursor: string | null; path: string; query: string };
const entryFor = (track: CollectionTrack): BrowseEntry => ({ name: track.path?.split(/[\\/]/).pop() ?? track.name, path: track.path ?? "", is_dir: false, size: null });

/** Track details shown beside a library row: tempo, key, energy and plays. */
function TrackBadges({ track, playedNow }: { track?: CollectionTrack; playedNow: boolean }) {
  if (!track && !playedNow) return null;
  return (
    <span className="dj-track-badges">
      {track?.bpm ? <span title={t("Tempo")}>{track.bpm.toFixed(1)}</span> : null}
      {track?.musicalKey ? <span title={t("Key (Camelot)")}>{camelotName(track.musicalKey)}</span> : null}
      {track?.energy ? <span title={t("Energy, 1 to 10")} data-energy={track.energy}>E{track.energy}</span> : null}
      {track?.cues?.some((cue) => cue !== null) ? <span title={`Hot cues${track.source && track.source !== "analysed" ? " from " + track.source : ""}`}>{t("Cues")}</span> : null}
      {playedNow ? <span className="dj-played" title={t("Played in this set")}>{t("Played")}</span>
        : track?.plays ? <span className="dj-played-before" title={`Played ${track.plays} times${track.lastPlayed ? ", last " + new Date(track.lastPlayed).toLocaleDateString() : ""}`}>{track.plays}×</span> : null}
    </span>
  );
}

export function DjLibrary({ load, share, decks = ["A", "B"], collection, version, played, queue, analyse }: {
  load: (id: DeckId, entry: BrowseEntry) => void;
  /** The decks shown, each with a load button. */
  decks?: readonly DeckId[];
  share?: (tracks: BrowseEntry[]) => void;
  collection?: DjCollection | null;
  /** Changes when the collection does. */
  version?: number;
  /** Track keys played in this set. */
  played?: ReadonlySet<string>;
  queue?: (entry: BrowseEntry) => void;
  analyse?: (entries: BrowseEntry[], progress: (done: number, total: number) => void, signal: AbortSignal) => Promise<number>;
}) {
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [note, setNote] = useState("");
  const [crate, setCrate] = useState("");
  const [analysing, setAnalysing] = useState<AbortController | null>(null);
  const [importing, setImporting] = useState(false);
  const revision = useRef(0);
  void version;
  const crates = collection ? [...collection.crates.values()].sort((a, b) => a.name.localeCompare(b.name)) : [];
  const chosenCrate = crate ? collection?.crates.get(crate) : undefined;
  const crateEntries = chosenCrate
    ? chosenCrate.tracks.map((key) => collection?.track(key)).filter((track): track is CollectionTrack => !!track?.path).map(entryFor)
    : null;
  const rows = crateEntries ?? listing?.entries ?? [];
  const files = rows.filter((entry) => !entry.is_dir);

  async function list(path: string, search = "", cursor = "") {
    const seq = ++revision.current;
    setCrate("");
    setNote(search ? "Searching library…" : "Opening folder…");
    try {
      const dir = search ? null : await browseDirectory(path, cursor);
      const found = search ? await browseSearch(search, path, 100, cursor) : null;
      if (revision.current !== seq || (!dir && !found)) return;
      const rows = (dir?.entries ?? found?.entries ?? []).filter((entry) => entry.is_dir || AUDIO_FILE.test(entry.name));
      const next = {
        entries: cursor ? [...(listing?.entries ?? []), ...rows] : rows,
        path: dir?.path ?? path,
        parent: dir?.parent ?? null,
        cursor: dir?.next_cursor ?? found?.next_cursor ?? null,
        query: search,
      };
      setListing(next);
      share?.(next.entries.filter((entry) => !entry.is_dir));
      setNote(next.entries.length ? "" : next.cursor ? "No audio on this page." : "No matching audio.");
    } catch (error) {
      if (revision.current === seq) setNote(error instanceof Error ? error.message : String(error));
    }
  }

  function openCrate(id: string) {
    setCrate(id);
    const chosen = id ? collection?.crates.get(id) : undefined;
    if (!chosen) return;
    const entries = chosen.tracks.map((key) => collection?.track(key)).filter((track): track is CollectionTrack => !!track?.path).map(entryFor);
    share?.(entries);
    setNote(entries.length < chosen.tracks.length ? `${chosen.tracks.length - entries.length} tracks of this playlist are not in the library.` : "");
  }

  async function runAnalysis() {
    if (!analyse) return;
    const controller = new AbortController();
    setAnalysing(controller);
    try {
      const failed = await analyse(files, (done, total) => setNote(total ? `Analyzing ${done} of ${total} tracks…` : "Every listed track is analyzed."), controller.signal);
      setNote(controller.signal.aborted ? "Analysis stopped." : failed ? `Analysis finished; ${failed} tracks could not be read.` : "Analysis finished.");
    } finally {
      setAnalysing(null);
    }
  }

  async function importFile(file: File) {
    if (!collection) return;
    setImporting(true);
    setNote(`Reading ${file.name}…`);
    try {
      const library = parseDjLibrary(file.name, new Uint8Array(await file.arrayBuffer()));
      const locations = [...new Set([...library.tracks.map((track) => track.location), ...library.playlists.flatMap((list) => list.locations)])];
      if (!locations.length) throw new Error("The file lists no tracks.");
      setNote(`Finding ${locations.length} tracks in the library…`);
      const resolved: Record<string, string | null> = {};
      for (let start = 0; start < locations.length; start += 5000) {
        Object.assign(resolved, (await resolveDjPaths(locations.slice(start, start + 5000))).resolved);
      }
      const patches = library.tracks.flatMap((track) => {
        const path = resolved[track.location];
        if (!path) return [];
        const key = libraryKey(path);
        const known = collection.track(key);
        const hasCues = track.cues.some((cue) => cue !== null);
        return [{
          key, path, name: track.name,
          ...(track.artist ? { artist: track.artist } : {}), ...(track.title ? { title: track.title } : {}),
          ...(track.duration ? { duration: track.duration } : {}),
          ...(track.bpm ? { bpm: track.bpm, firstBeat: track.firstBeat ?? known?.firstBeat ?? 0 } : {}),
          ...(track.musicalKey ? { musicalKey: track.musicalKey } : {}),
          ...(hasCues ? { cues: track.cues.slice(0, IMPORT_CUE_SLOTS), cueNames: track.cueNames.slice(0, IMPORT_CUE_SLOTS) } : {}),
          ...(track.cuePoint !== undefined ? { cuePoint: track.cuePoint } : {}),
          ...(track.rating !== undefined ? { rating: track.rating } : {}),
          ...(track.comment ? { comment: track.comment } : {}),
          ...(track.plays && !known?.plays ? { plays: track.plays } : {}),
          ...(track.bpm || hasCues ? { source: library.source } : {}),
        }];
      });
      // Playlist members the collection has not met yet still need a row to be listed.
      const listed = new Set(patches.map((patch) => patch.key));
      for (const location of library.playlists.flatMap((list) => list.locations)) {
        const path = resolved[location];
        if (!path || listed.has(libraryKey(path)) || collection.track(libraryKey(path))) continue;
        listed.add(libraryKey(path));
        patches.push({ key: libraryKey(path), path, name: path.split(/[\\/]/).pop() ?? path });
      }
      await collection.updateTracks(patches);
      for (const list of library.playlists) {
        const tracks = list.locations.map((location) => resolved[location]).filter((path): path is string => !!path).map(libraryKey);
        const name = [...list.folders, list.name].join(" / ");
        const id = `${library.source}:${name}`;
        await collection.saveCrate({ id, name: `${name} (${library.format})`, source: library.source, tracks, updatedAt: Date.now() });
      }
      const found = locations.filter((location) => resolved[location]).length;
      setNote(`Imported ${library.format}: ${found} of ${locations.length} tracks found in the library, ${patches.filter((patch) => "cues" in patch).length} with hot cues, ${library.playlists.length} playlists.`
        + (found < locations.length ? " Tracks not found stay out; add their folders to the library and import again." : ""));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }

  function exportRekordbox() {
    if (!collection) return;
    const tracks = [...collection.tracks.values()].filter((track) => track.path);
    const sets = collection.setList().map((set) => ({ id: set.id, name: `History ${new Date(set.started).toLocaleString()}`, source: "audiotheca" as const,
      tracks: set.entries.map((entry) => entry.trackKey), updatedAt: set.started }));
    download(new Blob([rekordboxXml(tracks, [...crates, ...sets])], { type: "application/xml" }), "Audiotheca DJ collection.xml");
  }

  return (
    <section className="dj-library" aria-label={t("DJ library")}>
      <header><h3>{t("Library")}</h3></header>
      <form className="dj-library-toolbar" onSubmit={(event) => {
        event.preventDefault();
        if (query.trim().length >= 2) void list("", query.trim());
      }}>
        <label className="dj-field dj-library-query">
          <span>{t("Search library audio")}</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <Button type="submit" size="sm" disabled={query.trim().length < 2}>{t("Search")}</Button>
        <Button type="button" size="sm" onClick={() => void list("")}>{t("Browse folders")}</Button>
        {!crate && listing?.parent != null && (
          <Button type="button" size="sm" onClick={() => void list(listing.parent ?? "")}>{t("Parent folder")}</Button>
        )}
        {collection && (
          <label className="dj-field">
            <span>{t("Playlists")}</span>
            <select aria-label={t("DJ playlist")} value={crate} onChange={(event) => openCrate(event.target.value)}>
              <option value="">{crates.length ? t("Library folders") : t("No playlists imported")}</option>
              {crates.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.tracks.length})</option>)}
            </select>
          </label>
        )}
      </form>
      {collection && (
        <div className="dj-library-toolbar">
          {analyse && (analysing
            ? <Button size="sm" onClick={() => analysing.abort()}>{t("Stop analysis")}</Button>
            : <Button size="sm" disabled={!files.length} title={t("Find tempo, key, energy and phrases for the tracks listed, for suggestions and automix")}
              onClick={() => void runAnalysis()}>{t("Analyze listed tracks")}</Button>)}
          <label className="dj-btn dj-file" title={t("rekordbox XML, Traktor NML, Serato crate or database V2, M3U, M3U8 or PLS")}>
            <span>{importing ? t("Importing…") : t("Import from DJ software")}</span>
            <input type="file" accept=".xml,.nml,.crate,.m3u,.m3u8,.pls,*" disabled={importing} aria-label={t("Import a DJ library or playlist")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importFile(file);
              }} />
          </label>
          <Button size="sm" variant="ghost" disabled={!collection.tracks.size} title={t("Cues, grids, keys and playlists as rekordbox XML, which rekordbox and most DJ software can import")}
            onClick={exportRekordbox}>{t("Export rekordbox XML")}</Button>
          {chosenCrate && (
            <>
              <Button size="sm" variant="ghost" onClick={() => download(new Blob([setPlaylist(chosenCrate.tracks.map((key) => collection.track(key)).filter((track): track is CollectionTrack => !!track?.path)
                .map((track) => ({ trackKey: track.key, name: track.name, deck: "", at: 0, bpm: track.bpm ?? null, key: null, path: track.path, duration: track.duration })))],
              { type: "audio/x-mpegurl" }), chosenCrate.name.replace(/[\\/:*?"<>|]/g, "_") + ".m3u8")}>{t("Save playlist (M3U8)")}</Button>
              {queue && <Button size="sm" variant="ghost" onClick={() => crateEntries?.forEach(queue)}>{t("Queue playlist for automix")}</Button>}
              <Button size="sm" variant="ghost" onClick={() => { void collection.removeCrate(chosenCrate.id); setCrate(""); }}>{t("Remove playlist")}</Button>
            </>
          )}
        </div>
      )}
      {!crate && listing?.path && <p className="dj-path">{listing.path}</p>}
      {note && <p role="status" className="dj-muted">{note}</p>}
      {!!rows.length && (
        <ul className="dj-library-results">
          {rows.map((entry) => <li key={entry.path}>
            {entry.is_dir ? (
              <Button size="sm" variant="ghost" onClick={() => void list(entry.path)}>{entry.name}</Button>
            ) : (
              <>
                <span title={entry.path}>{entry.name}</span>
                <TrackBadges track={collection?.track(libraryKey(entry.path))} playedNow={!!played?.has(libraryKey(entry.path))} />
                {decks.map((id) => (
                  <Button key={id} size="sm" aria-label={`Load ${entry.name} to Deck ${id}`} onClick={() => load(id, entry)}>
                    {decks.length > 4 ? id : `Load ${id}`}
                  </Button>
                ))}
                {queue && <Button size="sm" variant="ghost" aria-label={`Queue ${entry.name} for automix`} onClick={() => queue(entry)}>{t("Queue")}</Button>}
              </>
            )}
          </li>)}
        </ul>
      )}
      {!crate && listing?.cursor && (
        <Button size="sm" onClick={() => void list(listing.path, listing.query, listing.cursor ?? "")}>{t("More results")}</Button>
      )}
    </section>
  );
}
