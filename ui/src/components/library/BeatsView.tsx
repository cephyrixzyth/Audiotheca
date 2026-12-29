import { useEffect, useState } from "react";
import { mediaStreamUrl, restoreFileTags, writeFileTags } from "../../api/client";
import { Button, useToast } from "../../ui";
import { MAX_SECONDS, tempoAlternatives, trackBeats, type BeatResult } from "../../utils/beatTrack";
import { decodeAudio } from "../../utils/previewRender";
import { mono } from "../../utils/spectrogram";

import { t } from "../../i18n";
const STRIP_SECONDS = 16;
const WIDTH = 320;
const HEIGHT = 28;

function strength(confidence: number): string {
  if (confidence >= 0.6) return "a steady beat";
  if (confidence >= 0.3) return "a fairly steady beat";
  return "a loose beat, so check it by ear";
}

/** Tempo and beat positions heard in a sound, with half/double choices and saving the tempo as a tag. */
export function BeatsView({ path, name }: { path: string; name: string }) {
  const [result, setResult] = useState<BeatResult | null | undefined>(undefined);
  const [bpm, setBpm] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [showNumbers, setShowNumbers] = useState(false);
  const toast = useToast();

  useEffect(() => {
    let live = true;
    setResult(undefined);
    setError("");
    void (async () => {
      try {
        const decoded = await decodeAudio(await mediaStreamUrl(path));
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
        const found = trackBeats(mono(channels), decoded.sampleRate);
        if (!live) return;
        setResult(found);
        setBpm(found?.bpm ?? null);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      live = false;
    };
  }, [path]);

  async function saveTempo(value: number) {
    try {
      const res = await writeFileTags([path], { bpm: String(Math.round(value)) }, [], true);
      const before = res.results[0]?.before ?? {};
      toast({
        tone: "success",
        message: `Saved ${Math.round(value)} BPM in the tags of ${name}.`,
        undo: async () => {
          await restoreFileTags([{ path, tags: before }]);
        },
      });
    } catch (err) {
      toast({ tone: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  if (error) return <p className="count-muted">{t("Beats unavailable:")}{" "}{error}</p>;
  if (result === undefined) return <p className="count-muted">{t("Listening for the beat…")}</p>;
  if (!result || bpm === null) return <p className="count-muted">{t("No steady beat was found. Very short or beatless sounds have none.")}</p>;

  // Beats follow the chosen reading: half tempo keeps every other beat, double adds one between.
  const ratio = bpm / result.bpm;
  const first = result.beats[0] ?? 0;
  const period = 60 / bpm;
  const beats: number[] = [];
  const end = result.beats[result.beats.length - 1] + 60 / result.bpm;
  for (let t = first; t < end && beats.length < 4000; t += period) beats.push(Math.round(t * 1000) / 1000);
  const shown = beats.filter((t) => t < STRIP_SECONDS);
  const span = Math.min(STRIP_SECONDS, Math.max(end, period * 4));
  const alternatives = tempoAlternatives(result.bpm);

  return (
    <div className="library-beats">
      <p role="status">
        <strong>{bpm} BPM</strong> <span className="count-muted">· {strength(result.confidence)}</span>
        {ratio !== 1 && <span className="count-muted"> · {ratio < 1 ? "half" : "double"}{" "}{t("of what was heard")}</span>}
      </p>
      <svg className="library-beat-strip" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width="100%" height={HEIGHT} role="img"
        aria-label={`${shown.length} beats in the first ${Math.round(span)} seconds at ${bpm} BPM; every fourth beat is drawn taller.`}>
        <line x1={0} x2={WIDTH} y1={HEIGHT - 1} y2={HEIGHT - 1} className="library-beat-base" />
        {shown.map((t, i) => {
          const x = (t / span) * WIDTH;
          const bar = i % 4 === 0;
          return <line key={t} x1={x} x2={x} y1={bar ? 2 : HEIGHT * 0.45} y2={HEIGHT - 1} className={bar ? "library-beat-bar" : "library-beat-tick"} />;
        })}
      </svg>
      <div className="library-spectrogram-actions">
        {[result.bpm, ...alternatives].map((value) => (
          <Button key={value} size="sm" variant="ghost" aria-pressed={bpm === value} onClick={() => setBpm(value)}>
            {value === result.bpm ? `Heard: ${value}` : value < result.bpm ? `Half: ${value}` : `Double: ${value}`}
          </Button>
        ))}
        <Button size="sm" variant="secondary" onClick={() => void saveTempo(bpm)}>
          {t("Save")}{" "}{Math.round(bpm)}{" "}{t("BPM to file tags")}
        </Button>
        <Button size="sm" variant="ghost" aria-expanded={showNumbers} onClick={() => setShowNumbers((v) => !v)}>
          {showNumbers ? t("Hide beat times") : t("Show beat times")}
        </Button>
      </div>
      {showNumbers && (
        <p className="count-muted library-beat-times">
          {beats.slice(0, 32).map((t) => t.toFixed(2) + " s").join(", ")}
          {beats.length > 32 ? `, and ${beats.length - 32} more` : ""}
        </p>
      )}
      {end >= MAX_SECONDS && <p className="count-muted">{t("Tempo taken from the first")}{" "}{MAX_SECONDS / 60} minutes.</p>}
    </div>
  );
}
