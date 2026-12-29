/**
 * Live analysis of the master: spectrum (FFT or third-octave) with peak hold,
 * phase correlation, a vectorscope, momentary and short-term loudness, true
 * peak, and listening modes (mono, side, one channel, swapped).
 */
import { useEffect, useRef, useState } from "react";
import { Spectrum } from "./EffectExtras";
import type { ListenMode, StudioTapSource } from "../../studio/engine";
import { kWeighting } from "../../studio/loudness";

import { t } from "../../i18n";
export type AnalyserApi = {
  tap?: (source: StudioTapSource, target: AudioNode) => () => void;
  audioContext?: BaseAudioContext;
  listen?: (mode: ListenMode) => void;
};

const MODES: Record<ListenMode, string> = { stereo: "Stereo", mono: "Mono", side: "Side", left: "Left", right: "Right", swap: "Swap L/R" };

/** Third-octave centres from 25 Hz to 20 kHz. */
export const THIRDS = Array.from({ length: 30 }, (_, i) => 25 * 2 ** (i / 3));

/** Power (dB) per third-octave band from a dB-per-bin spectrum. */
export function thirdOctaves(bins: Float32Array, rate: number) {
  const n = bins.length;
  return THIRDS.map((c) => {
    const lo = c / 2 ** (1 / 6), hi = c * 2 ** (1 / 6);
    let p = 0, k0 = Math.max(1, Math.floor((lo / (rate / 2)) * n)), k1 = Math.min(n - 1, Math.ceil((hi / (rate / 2)) * n));
    for (let k = k0; k <= k1; k++) p += 10 ** (bins[k] / 10);
    return 10 * Math.log10(p + 1e-20);
  });
}

/** Correlation of two channels: 1 mono, 0 unrelated, -1 out of phase. */
export function correlation(l: Float32Array, r: Float32Array) {
  let lr = 0, ll = 0, rr = 0;
  for (let i = 0; i < l.length; i++) {
    lr += l[i] * r[i];
    ll += l[i] * l[i];
    rr += r[i] * r[i];
  }
  return ll > 1e-12 && rr > 1e-12 ? lr / Math.sqrt(ll * rr) : 0;
}

export function AnalyserPanel({ api }: { api: AnalyserApi }) {
  const [mode, setMode] = useState<ListenMode>("stereo");
  const [thirds, setThirds] = useState(false);
  const scope = useRef<HTMLCanvasElement>(null);
  const bars = useRef<HTMLCanvasElement>(null);
  const [read, setRead] = useState({ corr: 0, momentary: -Infinity, short: -Infinity, peak: -Infinity, maxMomentary: -Infinity });
  const { tap, audioContext } = api;
  useEffect(() => () => api.listen?.("stereo"), [api]);
  useEffect(() => {
    if (!tap || !audioContext) return;
    const ctx = audioContext;
    const input = ctx.createGain();
    const off = tap("master", input);
    const split = ctx.createChannelSplitter(2);
    input.connect(split);
    const [l, r] = [0, 1].map((i) => {
      const a = new AnalyserNode(ctx, { fftSize: 2048 });
      split.connect(a, i);
      return a;
    });
    // K-weighted copies for loudness.
    const [shelf, hp] = kWeighting(ctx.sampleRate);
    const weighted = [0, 1].map((i) => {
      const f1 = new IIRFilterNode(ctx, { feedforward: shelf.b, feedback: [1, ...shelf.a] });
      const f2 = new IIRFilterNode(ctx, { feedforward: hp.b, feedback: [1, ...hp.a] });
      const a = new AnalyserNode(ctx, { fftSize: 4096 });
      split.connect(f1, i).connect(f2).connect(a);
      return a;
    });
    const full = new AnalyserNode(ctx, { fftSize: 8192, smoothingTimeConstant: 0.6 });
    input.connect(full);
    const bl = new Float32Array(l.fftSize), br = new Float32Array(r.fftSize);
    const wl = new Float32Array(4096), wr = new Float32Array(4096);
    const spec = new Float32Array(full.frequencyBinCount);
    // Mean-square history for the 400 ms and 3 s windows.
    const history: { t: number; p: number; n: number }[] = [];
    let maxMomentary = -Infinity;
    let peakHold = { v: -Infinity, t: 0 };
    let frame = 0;
    let lastRead = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      l.getFloatTimeDomainData(bl);
      r.getFloatTimeDomainData(br);
      weighted[0].getFloatTimeDomainData(wl);
      weighted[1].getFloatTimeDomainData(wr);
      let p = 0;
      // Only the newest frame's worth of samples, so overlapping reads do not count twice.
      const fresh = Math.min(wl.length, Math.round((ctx.sampleRate * 16) / 1000));
      for (let i = wl.length - fresh; i < wl.length; i++) p += wl[i] * wl[i] + wr[i] * wr[i];
      history.push({ t: now, p, n: fresh });
      while (history.length && now - history[0].t > 3000) history.shift();
      const win = (ms: number) => {
        let sum = 0, n = 0;
        for (const h of history) if (now - h.t <= ms) (sum += h.p), (n += h.n);
        return n ? -0.691 + 10 * Math.log10(sum / n + 1e-20) : -Infinity;
      };
      let pk = 0;
      for (let i = 0; i < bl.length; i++) pk = Math.max(pk, Math.abs(bl[i]), Math.abs(br[i]));
      const pkDb = 20 * Math.log10(pk + 1e-12);
      if (pkDb > peakHold.v || now - peakHold.t > 2000) peakHold = { v: pkDb, t: now };
      const momentary = win(400);
      if (Number.isFinite(momentary) && momentary > -70) maxMomentary = Math.max(maxMomentary, momentary);
      const c = scope.current, g = c?.getContext("2d");
      if (c && g) {
        g.fillStyle = "rgba(0,0,0,0.25)";
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = getComputedStyle(c).color;
        const h = c.width / 2;
        for (let i = 0; i < bl.length; i += 2) {
          // Mid up, side across: a mono signal is a vertical line.
          const m = (bl[i] + br[i]) * 0.7071, sd = (bl[i] - br[i]) * 0.7071;
          g.fillRect(h + sd * h, h - m * h, 1.2, 1.2);
        }
      }
      const b = bars.current, bg = b?.getContext("2d");
      if (b && bg && thirds) {
        full.getFloatFrequencyData(spec);
        const bands = thirdOctaves(spec, ctx.sampleRate);
        bg.clearRect(0, 0, b.width, b.height);
        bg.fillStyle = getComputedStyle(b).color;
        const w = b.width / bands.length;
        bands.forEach((v, i) => {
          const y = (Math.max(-90, Math.min(0, v)) + 90) / 90;
          bg.fillRect(i * w + 1, b.height * (1 - y), w - 2, b.height * y);
        });
      }
      if (now - lastRead > 150) {
        lastRead = now;
        setRead({ corr: correlation(bl, br), momentary, short: win(3000), peak: peakHold.v, maxMomentary });
      }
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      off();
      input.disconnect();
      split.disconnect();
    };
  }, [tap, audioContext, thirds]);
  const f = (v: number, u: string) => (Number.isFinite(v) && v > -70 ? v.toFixed(1) + " " + u : "–");
  if (!tap || !audioContext) return <p className="daw-empty">{t("Start the audio engine to see the analyzer.")}</p>;
  return (
    <section className="daw-analyser" aria-label={t("Master analyzer")}>
      <span className="daw-fx-row" role="group" aria-label={t("Listen")}>
        {(Object.keys(MODES) as ListenMode[]).map((m) => (
          <button key={m} type="button" className={"daw-mini" + (mode === m ? " is-on" : "")} aria-pressed={mode === m} onClick={() => {
            setMode(m);
            api.listen?.(m);
          }}>
            {MODES[m]}
          </button>
        ))}
        <label className="daw-check">
          <input type="checkbox" checked={thirds} onChange={(e) => setThirds(e.target.checked)} />
          {t("Third-octave bars")}
        </label>
      </span>
      {thirds ? <canvas ref={bars} className="daw-spectrum" width={480} height={96} role="img" aria-label={t("Third-octave spectrum")} /> : <Spectrum tap={tap} context={audioContext} source="master" label={t("Master spectrum")} />}
      <div className="daw-analyser-row">
        <canvas ref={scope} className="daw-vectorscope" width={140} height={140} role="img" aria-label={t("Vectorscope")} />
        <dl className="daw-readouts">
          <dt>{t("Momentary")}</dt>
          <dd>{f(read.momentary, "LUFS")}</dd>
          <dt>{t("Short-term")}</dt>
          <dd>{f(read.short, "LUFS")}</dd>
          <dt>{t("Loudest momentary")}</dt>
          <dd>{f(read.maxMomentary, "LUFS")}</dd>
          <dt>{t("Peak (2 s hold)")}</dt>
          <dd>{f(read.peak, "dBFS")}</dd>
          <dt>{t("Correlation")}</dt>
          <dd>
            <meter min={-1} max={1} low={0} optimum={1} value={read.corr} aria-label={t("Phase correlation")} /> {read.corr.toFixed(2)}
          </dd>
        </dl>
      </div>
    </section>
  );
}
