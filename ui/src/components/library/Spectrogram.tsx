import { useEffect, useMemo, useRef, useState } from "react";
import { mediaStreamUrl } from "../../api/client";
import { Button, Dialog } from "../../ui";
import { decodeAudio } from "../../utils/previewRender";
import { computeSpectrogram, formatHz, loudestPoint, mono, type Spectrogram as Spec } from "../../utils/spectrogram";

import { t } from "../../i18n";
/** Longest stretch of a sound that is analysed (from its start). */
const MAX_SECONDS = 60;
const TICKS = [100, 1000, 10000];
/** Octave-ish bands for the "as numbers" view. */
const BANDS: [string, number, number][] = [
  ["Sub (below 60 Hz)", 0, 60],
  ["Bass (60–250 Hz)", 60, 250],
  ["Low mids (250–500 Hz)", 250, 500],
  ["Mids (500 Hz–2 kHz)", 500, 2000],
  ["High mids (2–4 kHz)", 2000, 4000],
  ["Presence (4–6 kHz)", 4000, 6000],
  ["Air (above 6 kHz)", 6000, Infinity],
];

type Rgb = [number, number, number];

function cssColor(name: string, fallback: string): Rgb {
  const probe = document.createElement("canvas").getContext("2d");
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  if (!probe) return [0, 0, 0];
  probe.fillStyle = fallback;
  probe.fillStyle = value;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** One-hue ramp: the panel surface for silence, the accent for loud, lightening towards white at the peak. */
function ramp(): (t: number) => Rgb {
  const surface = cssColor("--bg-panel", "#1b1b1b");
  const accent = cssColor("--accent", "#e8834a");
  const light = mix(accent, [255, 255, 255], 0.7);
  return (t) => (t < 0.65 ? mix(surface, accent, t / 0.65) : mix(accent, light, (t - 0.65) / 0.35));
}

function bandLevels(s: Spec): { label: string; db: number | null }[] {
  return BANDS.map(([label, low, high]) => {
    let total = 0;
    let n = 0;
    s.frequencies.forEach((f, r) => {
      if (f < low || f >= high) return;
      for (let c = 0; c < s.columns; c++) {
        total += 10 ** (s.db[c * s.rows + r] / 10);
        n += 1;
      }
    });
    return { label, db: n ? 10 * Math.log10(total / n) - s.peak : null };
  });
}

function SpectrogramCanvas({ spec, name, large = false }: { spec: Spec; name: string; large?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ x: number; y: number; text: string } | null>(null);
  const loud = useMemo(() => loudestPoint(spec), [spec]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    element.width = spec.columns;
    element.height = spec.rows;
    const image = context.createImageData(spec.columns, spec.rows);
    const color = ramp();
    for (let c = 0; c < spec.columns; c++) {
      for (let r = 0; r < spec.rows; r++) {
        const t = Math.max(0, Math.min(1, (spec.db[c * spec.rows + r] - spec.floor) / (spec.peak - spec.floor)));
        const [red, green, blue] = color(t ** 1.6);
        const at = ((spec.rows - 1 - r) * spec.columns + c) * 4;
        image.data[at] = red;
        image.data[at + 1] = green;
        image.data[at + 2] = blue;
        image.data[at + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }, [spec]);

  const low = spec.frequencies[0];
  const high = spec.frequencies[spec.rows - 1];
  const tickY = (hz: number) => 100 - (Math.log(hz / low) / Math.log(high / low)) * 100;
  const summary = `Spectrogram of ${name}, ${spec.seconds.toFixed(2)} seconds. Most energy near ${formatHz(loud.frequency)} at ${loud.seconds.toFixed(2)} s.`;

  return (
    <div className={`spectrogram${large ? " is-large" : ""}`}>
      <div className="spectrogram-plot">
        <canvas
          ref={canvas}
          role="img"
          aria-label={summary}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const fx = (e.clientX - rect.left) / rect.width;
            const fy = (e.clientY - rect.top) / rect.height;
            const column = Math.min(spec.columns - 1, Math.max(0, Math.floor(fx * spec.columns)));
            const row = Math.min(spec.rows - 1, Math.max(0, spec.rows - 1 - Math.floor(fy * spec.rows)));
            const level = spec.db[column * spec.rows + row] - spec.peak;
            setHover({
              x: Math.min(85, Math.max(15, fx * 100)),
              y: fy * 100,
              text: `${(fx * spec.seconds).toFixed(2)} s · ${formatHz(spec.frequencies[row])} · ${level.toFixed(0)} dB`,
            });
          }}
          onPointerLeave={() => setHover(null)}
        />
        <div className="spectrogram-ticks" aria-hidden>
          {TICKS.filter((hz) => hz > low && hz < high).map((hz) => (
            <span key={hz} style={{ top: `${tickY(hz)}%` }}>
              {formatHz(hz)}
            </span>
          ))}
        </div>
        {hover && (
          <div className="spectrogram-tip" style={{ left: `${hover.x}%`, top: `${hover.y}%` }} aria-hidden>
            {hover.text}
          </div>
        )}
      </div>
      <div className="spectrogram-axis" aria-hidden>
        <span>0 s</span>
        <span>{spec.seconds.toFixed(2)} s</span>
      </div>
    </div>
  );
}

/** Spectrogram of a library sound, with a larger view and the same data as numbers. */
export function SpectrogramView({ path, name }: { path: string; name: string }) {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [large, setLarge] = useState<Spec | null>(null);
  const [error, setError] = useState("");
  const [showNumbers, setShowNumbers] = useState(false);
  const [open, setOpen] = useState(false);
  const samples = useRef<{ data: Float32Array; rate: number; clipped: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    setSpec(null);
    setLarge(null);
    setError("");
    samples.current = null;
    void (async () => {
      try {
        const decoded = await decodeAudio(await mediaStreamUrl(path));
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
        const limit = Math.min(decoded.length, Math.round(MAX_SECONDS * decoded.sampleRate));
        const data = mono(channels).subarray(0, limit);
        if (!current) return;
        samples.current = { data, rate: decoded.sampleRate, clipped: limit < decoded.length };
        setSpec(computeSpectrogram(data, decoded.sampleRate, { columns: 240, rows: 96, fftSize: 2048 }));
      } catch (err) {
        if (current) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      current = false;
    };
  }, [path]);

  if (error) return <p className="count-muted">{t("Spectrogram unavailable:")}{" "}{error}</p>;
  if (!spec) return <p className="count-muted">{t("Drawing spectrogram…")}</p>;
  const bands = bandLevels(spec);

  return (
    <div className="library-spectrogram">
      <SpectrogramCanvas spec={spec} name={name} />
      {samples.current?.clipped && <p className="count-muted">{t("Showing the first")}{" "}{MAX_SECONDS} seconds.</p>}
      <div className="library-spectrogram-actions">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const source = samples.current;
            if (source && !large) setLarge(computeSpectrogram(source.data, source.rate, { columns: 900, rows: 256, fftSize: 4096 }));
            setOpen(true);
          }}
        >
          {t("Larger")}
        </Button>
        <Button size="sm" variant="ghost" aria-pressed={showNumbers} onClick={() => setShowNumbers((v) => !v)}>
          {showNumbers ? t("Hide numbers") : t("Show as numbers")}
        </Button>
      </div>
      {showNumbers && (
        <table className="data-table">
          <caption className="visually-hidden">{t("Average level by frequency band, relative to the loudest point")}</caption>
          <thead>
            <tr>
              <th>{t("Band")}</th>
              <th>{t("Average level")}</th>
            </tr>
          </thead>
          <tbody>
            {bands.map((band) => (
              <tr key={band.label}>
                <td>{band.label}</td>
                <td>{band.db == null ? "—" : `${band.db.toFixed(0)} dB`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog open={open} onOpenChange={setOpen} title={`Spectrogram: ${name}`} description={t("Time runs left to right; pitch rises from bottom to top on a log scale. Brighter means louder.")}>
        {large ? <SpectrogramCanvas spec={large} name={name} large /> : null}
      </Dialog>
    </div>
  );
}
