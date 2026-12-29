import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { fetchLyrics, saveLyrics, type LyricsResult } from "../../api/listen";
import { listenPlayer } from "./player";
import { usePlayerState } from "./shared";
import { lyricIndexAt } from "./listenLogic";

import { t } from "../../i18n";
/** Synced (LRC) lyrics follow the song and can be clicked to seek; plain lyrics just scroll. */
export function LyricsPanel({ onClose }: { onClose: () => void }) {
  const state = usePlayerState();
  const track = state.queue[state.index];
  const [lyrics, setLyrics] = useState<LyricsResult | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    setLyrics(null);
    setOffsetMs(0);
    setEditing(false);
    if (!track || track.id.startsWith("pe-")) return;
    let alive = true;
    fetchLyrics(track.id).then((r) => alive && setLyrics(r)).catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
  }, [track?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = lyrics?.synced ? lyricIndexAt(lyrics.lines, state.position * 1000 + offsetMs) : -1;
  useEffect(() => {
    if (active < 0) return;
    const row = listRef.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [active]);

  return (
    <aside className="listen-side lyrics" aria-label={t("Lyrics")}>
      <header>
        <h3>{t("Lyrics")}</h3>
        {lyrics?.source && <small>from {lyrics.source === "file" ? t("a .lrc file") : lyrics.source === "tag" ? t("the song's tags") : lyrics.source === "lrclib" ? "LRCLIB" : t("your edit")}</small>}
        <button type="button" className="listen-icon-btn" aria-label={t("Close lyrics")} onClick={onClose}>×</button>
      </header>
      {!track && <p className="listen-empty">{t("Nothing is playing.")}</p>}
      {error && <p className="listen-error">{error}</p>}
      {track && lyrics && !lyrics.lines.length && !editing && (
        <p className="listen-empty">{t("No lyrics for this song. Put a .lrc file next to it, add them to its tags, or turn on online lyrics in settings.")}</p>
      )}
      {lyrics?.synced && !editing && (
        <div className="listen-lyrics-tools">
          <span>{t("Timing")}</span>
          <Button size="sm" onClick={() => setOffsetMs(offsetMs - 250)}>{t("Earlier")}</Button>
          <span>{offsetMs / 1000}s</span>
          <Button size="sm" onClick={() => setOffsetMs(offsetMs + 250)}>{t("Later")}</Button>
        </div>
      )}
      {!editing && (
        <ol className={`listen-lyrics${lyrics?.synced ? " synced" : ""}`} ref={listRef}>
          {(lyrics?.lines ?? []).map((line, i) => (
            <li key={i} className={i === active ? "on" : i < active ? "past" : ""}>
              {lyrics?.synced && line.start !== undefined
                ? <button type="button" onClick={() => listenPlayer().seek((line.start ?? 0) / 1000)}>{line.value || "♪"}</button>
                : (line.value || "\u00a0")}
            </li>
          ))}
        </ol>
      )}
      {track && !editing && (
        <Button size="sm" onClick={() => {
          setDraft((lyrics?.lines ?? []).map((l) => (l.start !== undefined ? `[${stamp(l.start)}]${l.value}` : l.value)).join("\n"));
          setEditing(true);
        }}>{t("Edit lyrics")}</Button>
      )}
      {editing && track && (
        <div className="listen-lyrics-edit">
          <p className="listen-hint">{t("Plain text, or LRC lines like [01:23.45]words. “Stamp line” puts the current time on the line your cursor is on.")}</p>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={16} aria-label={t("Lyrics text")} id="listen-lyrics-text" />
          <div className="listen-actions">
            <Button size="sm" onClick={() => {
              const box = document.getElementById("listen-lyrics-text") as HTMLTextAreaElement | null;
              if (!box) return;
              const at = box.selectionStart;
              const start = draft.lastIndexOf("\n", at - 1) + 1;
              const line = draft.slice(start).split("\n")[0].replace(/^\[\d+:\d+(?:\.\d+)?\]/, "");
              const next = draft.slice(0, start) + `[${stamp(state.position * 1000)}]` + line + draft.slice(start + draft.slice(start).split("\n")[0].length);
              setDraft(next);
            }}>{t("Stamp line")}</Button>
            <Button size="sm" variant="primary" onClick={() => void saveLyrics(track.id, draft).then((r) => { setLyrics({ ...r, source: "edited" }); setEditing(false); }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))}>{t("Save")}</Button>
            <Button size="sm" onClick={() => setEditing(false)}>{t("Cancel")}</Button>
          </div>
        </div>
      )}
    </aside>
  );
}

function stamp(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}
