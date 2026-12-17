import { useRef, useState } from "react";
import { browseDirectory, browseSearch, type BrowseEntry } from "../../api/client";
import { Button } from "../../ui";
import type { DeckId } from "../../studio/dj/engine";

// The library stream endpoint whitelists these audio formats.
const AUDIO_FILE = /\.(wav|wave|mp3|flac|ogg|opus|aif|aiff|m4a)$/i;
type Listing = { entries: BrowseEntry[]; parent: string | null; cursor: string | null; path: string; query: string };

export function DjLibrary({ load, share, decks = ["A", "B"] }: {
  load: (id: DeckId, entry: BrowseEntry) => void;
  /** The decks shown, each with a load button. */
  decks?: readonly DeckId[];
  share?: (tracks: BrowseEntry[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [note, setNote] = useState("");
  const revision = useRef(0);

  async function list(path: string, search = "", cursor = "") {
    const seq = ++revision.current;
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

  return (
    <section className="dj-library" aria-label="DJ library">
      <header><h3>Library</h3></header>
      <form className="dj-library-toolbar" onSubmit={(event) => {
        event.preventDefault();
        if (query.trim().length >= 2) void list("", query.trim());
      }}>
        <label className="dj-field dj-library-query">
          <span>Search library audio</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <Button type="submit" size="sm" disabled={query.trim().length < 2}>Search</Button>
        <Button type="button" size="sm" onClick={() => void list("")}>Browse folders</Button>
        {listing?.parent != null && (
          <Button type="button" size="sm" onClick={() => void list(listing.parent ?? "")}>Parent folder</Button>
        )}
      </form>
      {listing?.path && <p className="dj-path">{listing.path}</p>}
      {note && <p role="status" className="dj-muted">{note}</p>}
      {!!listing?.entries.length && (
        <ul className="dj-library-results">
          {listing.entries.map((entry) => <li key={entry.path}>
            {entry.is_dir ? (
              <Button size="sm" variant="ghost" onClick={() => void list(entry.path)}>{entry.name}</Button>
            ) : (
              <>
                <span title={entry.path}>{entry.name}</span>
                {decks.map((id) => (
                  <Button key={id} size="sm" aria-label={`Load ${entry.name} to Deck ${id}`} onClick={() => load(id, entry)}>
                    {decks.length > 4 ? id : `Load ${id}`}
                  </Button>
                ))}
              </>
            )}
          </li>)}
        </ul>
      )}
      {listing?.cursor && (
        <Button size="sm" onClick={() => void list(listing.path, listing.query, listing.cursor ?? "")}>More results</Button>
      )}
    </section>
  );
}
