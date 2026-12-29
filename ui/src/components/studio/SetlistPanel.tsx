import { useEffect, useState } from "react";
import { listRecent } from "../../studio/projectIo";
import type { ProjectTarget, RecentProject } from "../../studio/projectIo";
import { deleteSetlist, listSetlists, moveSong, saveSetlist, stepSong, targetLabel } from "../../studio/setlist";
import type { Setlist, SetlistSong } from "../../studio/setlist";
import { randomId } from "../../utils/randomId";
import "./sequencing.css";

import { t } from "../../i18n";
export type SetlistApi = {
  /** Where the project open now was saved, if it was. */
  current?: ProjectTarget;
  /** Opens a song's project, then starts playing when asked. */
  load: (song: SetlistSong, play: boolean) => void;
  /** Called with a handler that runs when the arrangement plays to its end (null to stop listening). */
  onSongEnd: (handler: (() => void) | null) => void;
};

const sameTarget = (a?: ProjectTarget, b?: ProjectTarget) =>
  !!a && !!b && a.kind === b.kind && (a.kind === "path" ? a.path === (b as typeof a).path : a.kind === "account" ? a.id === (b as typeof a).id : a.handle === (b as typeof a).handle);

/** Setlists of Studio projects for playing live: load songs in order, with notes and auto-advance. */
export function SetlistPanel({ api }: { api: SetlistApi }) {
  const [lists, setLists] = useState<Setlist[]>([]);
  const [listId, setListId] = useState("");
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [error, setError] = useState("");
  const list = lists.find((l) => l.id === listId) ?? lists[0];

  useEffect(() => {
    void listSetlists().then((all) => {
      setLists(all);
      if (all[0]) setListId((id) => id || all[0].id);
    });
    void listRecent().then(setRecent);
  }, []);

  // The song open now, by where its project lives.
  const playingSong = list?.songs.find((s) => s.id === loaded) ?? list?.songs.find((s) => sameTarget(s.target, api.current));

  function store(next: Setlist) {
    setLists((all) => (all.some((l) => l.id === next.id) ? all.map((l) => (l.id === next.id ? next : l)) : [...all, next]));
    setListId(next.id);
    void saveSetlist(next).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }

  function load(song: SetlistSong | null) {
    if (!song) return;
    setLoaded(song.id);
    api.load(song, song.autoplay);
  }

  // Auto-advance: when the arrangement ends, the next song loads (and plays if it is set to).
  const advance = list?.advance;
  const next = list ? stepSong(list, playingSong?.id ?? null, 1) : null;
  useEffect(() => {
    if (!advance || !next) {
      api.onSongEnd(null);
      return;
    }
    api.onSongEnd(() => {
      setLoaded(next.id);
      api.load(next, next.autoplay);
    });
    return () => api.onSongEnd(null);
    // The handler only changes with the list, the song and the setting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advance, next?.id]);

  const addSong = (target: ProjectTarget, name: string) => list && store({ ...list, songs: [...list.songs, { id: randomId(), name, target, notes: "", autoplay: false }] });
  const editSong = (id: string, patch: Partial<SetlistSong>) => list && store({ ...list, songs: list.songs.map((s) => (s.id === id ? { ...s, ...patch } : s)) });

  return (
    <section className="seq-panel setlist-panel" aria-label={t("Setlist")}>
      <header className="seq-bar">
        <label className="daw-field">
          <span>{t("Setlist")}</span>
          <select aria-label={t("Choose setlist")} value={list?.id ?? ""} onChange={(e) => setListId(e.currentTarget.value)}>
            {!lists.length && <option value="">{t("No setlists yet")}</option>}
            {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <button type="button" className="daw-button" onClick={() => store({ id: randomId(), name: "Setlist " + (lists.length + 1), songs: [], advance: false, at: Date.now() })}>
          {t("New setlist")}
        </button>
        {list && (
          <>
            <label className="daw-field">
              <span>{t("Name")}</span>
              <input aria-label={t("Setlist name")} value={list.name} maxLength={80} onChange={(e) => store({ ...list, name: e.currentTarget.value })} />
            </label>
            <button type="button" className="daw-button" onClick={() => { void deleteSetlist(list.id); setLists((all) => all.filter((l) => l.id !== list.id)); setListId(""); }}>
              {t("Delete setlist")}
            </button>
          </>
        )}
      </header>
      {list && (
        <>
          <div className="seq-bar">
            <button type="button" className="daw-button" disabled={!list.songs.length} onClick={() => load(stepSong(list, playingSong?.id ?? null, -1))}>
              {t("◀ Previous song")}
            </button>
            <button type="button" className="daw-button daw-primary" disabled={!next} onClick={() => load(next)}>
              {t("Next song ▶")}
            </button>
            <label className="daw-check">
              <input type="checkbox" checked={list.advance} onChange={(e) => store({ ...list, advance: e.currentTarget.checked })} />
              {t("Load the next song when one ends")}
            </label>
          </div>
          <ol className="setlist-songs">
            {list.songs.map((song, i) => (
              <li key={song.id} className={playingSong?.id === song.id ? "is-now" : ""}>
                <div className="setlist-song-head">
                  <b>{i + 1}.</b>
                  <input aria-label={"Song " + (i + 1) + " name"} value={song.name} maxLength={100} onChange={(e) => editSong(song.id, { name: e.currentTarget.value })} />
                  <button type="button" className="daw-mini" onClick={() => load(song)}>{t("Load")}</button>
                  <button type="button" className="daw-mini" aria-label={"Move " + song.name + " up"} disabled={i === 0} onClick={() => store(moveSong(list, song.id, -1))}>↑</button>
                  <button type="button" className="daw-mini" aria-label={"Move " + song.name + " down"} disabled={i === list.songs.length - 1} onClick={() => store(moveSong(list, song.id, 1))}>↓</button>
                  <button type="button" className="daw-mini" aria-label={"Remove " + song.name} onClick={() => store({ ...list, songs: list.songs.filter((s) => s.id !== song.id) })}>×</button>
                </div>
                <small>{targetLabel(song.target)}</small>
                <label className="daw-check">
                  <input type="checkbox" checked={song.autoplay} onChange={(e) => editSong(song.id, { autoplay: e.currentTarget.checked })} />
                  {t("Start playing when loaded")}
                </label>
                <textarea aria-label={"Notes for " + song.name} placeholder={t("Stage notes: key, capo, cues…")} value={song.notes} rows={2} maxLength={2000} onChange={(e) => editSong(song.id, { notes: e.currentTarget.value })} />
              </li>
            ))}
          </ol>
          <div className="seq-bar">
            <button type="button" className="daw-button" disabled={!api.current} title={api.current ? t("Add the project open now") : t("Save the project first")} onClick={() => api.current && addSong(api.current, api.current.name.replace(/\.audiotheca$/i, ""))}>
              {t("Add this project")}
            </button>
            <label className="daw-field">
              <span>{t("Add a recent project")}</span>
              <select aria-label={t("Add a recent project")} value="" onChange={(e) => { const r = recent.find((x) => x.id === e.currentTarget.value); if (r) addSong(r.target, r.name.replace(/\.audiotheca$/i, "")); }}>
                <option value="">{t("Pick a project…")}</option>
                {recent.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
          </div>
        </>
      )}
      {error && <p className="daw-error" role="alert">{error}</p>}
      <p className="daw-hint">{t("Setlists are kept in this browser. Each song opens its saved project; backing tracks are simply tracks in that project.")}</p>
    </section>
  );
}
