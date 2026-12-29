import { useEffect, useRef } from "react";
import type { DeckFrame, DeckTrack } from "../../studio/dj/controls";
import type { Loop } from "../../studio/dj/math";

import { t } from "../../i18n";
type Marks = {
  track: DeckTrack | null;
  frame: DeckFrame;
  speed: number;
  bpm: number | null;
  beatOrigin: number | null;
  cues: (number | null)[];
  loop: Loop | null;
};
type Palette = { low: string; mid: string; high: string; accent: string; text: string; grid: string; bg: string };

function palette(element: Element): Palette {
  const style = getComputedStyle(element);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    low: read("--dj-wave-low", "#2f6fd6"),
    mid: read("--dj-wave-mid", "#e0a040"),
    high: read("--dj-wave-high", "#f4f4f4"),
    accent: read("--deck-accent", "#f80"),
    text: read("--text", "#eee"),
    grid: read("--border-bright", "#555"),
    bg: read("--bg", "#111"),
  };
}

/** Keeps a canvas sized to its box at device resolution and repaints it every animation frame. */
function useCanvas(paint: (context: CanvasRenderingContext2D, width: number, height: number, colors: Palette) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef(paint);
  painter.current = paint;
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let colors = palette(element);
    let width = 0;
    let height = 0;
    let frame = 0;
    let ticks = 0;
    const resize = () => {
      const box = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      width = box.width;
      height = box.height;
      element.width = Math.max(1, Math.round(width * ratio));
      element.height = Math.max(1, Math.round(height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    // Resize on the next frame rather than inside the observer, so the canvas never re-enters layout mid-notification.
    let stale = true;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { stale = true; });
    observer?.observe(element);
    const draw = () => {
      if (stale) {
        stale = false;
        resize();
      }
      // Theme changes are rare; re-read the colours twice a second.
      if (++ticks % 30 === 0) colors = palette(element);
      if (width > 0 && height > 0) {
        context.clearRect(0, 0, width, height);
        painter.current(context, width, height, colors);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, []);
  return canvas;
}

/** Estimates the playhead between the 20 Hz engine readings so the waveform scrolls smoothly. */
function usePlayhead(frame: DeckFrame, speed: number) {
  const anchor = useRef({ position: frame.position, at: 0, playing: frame.playing, speed });
  const last = anchor.current;
  if (last.position !== frame.position || last.playing !== frame.playing || last.speed !== speed) {
    anchor.current = { position: frame.position, at: performance.now(), playing: frame.playing, speed };
  }
  return () => {
    const { position, at, playing, speed } = anchor.current;
    // Never run more than one reading ahead, so a stalled engine does not drift away.
    return playing ? position + Math.min(0.1, (performance.now() - at) / 1000) * speed : position;
  };
}

function bandsAt(track: DeckTrack, from: number, to: number) {
  const bands = track.bands;
  if (!bands) return null;
  const a = Math.max(0, Math.floor(from * bands.rate));
  const b = Math.min(bands.low.length, Math.max(a + 1, Math.ceil(to * bands.rate)));
  let low = 0, mid = 0, high = 0;
  for (let i = a; i < b; i++) {
    if (bands.low[i] > low) low = bands.low[i];
    if (bands.mid[i] > mid) mid = bands.mid[i];
    if (bands.high[i] > high) high = bands.high[i];
  }
  return { low, mid, high };
}

function peakAt(track: DeckTrack, from: number, to: number) {
  const rate = track.peaks.length / (track.duration || 1);
  const a = Math.max(0, Math.floor(from * rate));
  const b = Math.min(track.peaks.length, Math.max(a + 1, Math.ceil(to * rate)));
  let peak = 0;
  for (let i = a; i < b; i++) if (track.peaks[i] > peak) peak = track.peaks[i];
  return peak;
}

/** Draws the three-band waveform between two track times across the canvas. */
function drawWave(context: CanvasRenderingContext2D, track: DeckTrack, start: number, seconds: number,
  width: number, height: number, colors: Palette, step: number) {
  const middle = height / 2;
  const perPixel = seconds / width;
  const gain = (height / 2 - 1) * 1.15;
  const scale = (value: number) => Math.min(middle - 1, Math.sqrt(Math.min(1, value)) * gain);
  for (let x = 0; x < width; x += step) {
    const from = start + x * perPixel;
    const to = from + perPixel * step;
    if (to < 0 || from > track.duration) continue;
    const bands = bandsAt(track, from, to);
    if (!bands) {
      const h = scale(peakAt(track, from, to));
      context.fillStyle = colors.accent;
      context.fillRect(x, middle - h, step, h * 2);
      continue;
    }
    const low = scale(bands.low), mid = scale(bands.mid * 1.15), high = scale(bands.high * 1.4);
    context.fillStyle = colors.low;
    context.fillRect(x, middle - low, step, low * 2);
    context.fillStyle = colors.mid;
    context.fillRect(x, middle - mid, step, mid * 2);
    context.fillStyle = colors.high;
    context.fillRect(x, middle - high * 0.7, step, high * 1.4);
  }
}

/** The zoomed, scrolling deck waveform with a fixed centre playhead, beat grid, cues and loop. */
export function DjDetailWave({ marks, seconds, label, onSeek }: {
  marks: Marks;
  seconds: number;
  label: string;
  onSeek: (seconds: number) => void;
}) {
  const playhead = usePlayhead(marks.frame, marks.speed);
  const drag = useRef<{ x: number; position: number; width: number } | null>(null);
  const latest = useRef({ marks, seconds });
  latest.current = { marks, seconds };
  const canvas = useCanvas((context, width, height, colors) => {
    const { marks, seconds } = latest.current;
    const { track, bpm, beatOrigin, cues, loop } = marks;
    const middle = height / 2;
    context.fillStyle = colors.grid;
    context.globalAlpha = 0.35;
    context.fillRect(0, middle, width, 1);
    context.globalAlpha = 1;
    if (!track) return;
    const position = drag.current ? drag.current.position : playhead();
    const start = position - seconds / 2;
    const x = (time: number) => (time - start) / seconds * width;
    if (loop) {
      context.fillStyle = colors.accent;
      context.globalAlpha = 0.16;
      context.fillRect(x(loop.start), 0, x(loop.end) - x(loop.start), height);
      context.globalAlpha = 1;
    }
    drawWave(context, track, start, seconds, width, height, colors, 2);
    // Dim what has already played.
    context.fillStyle = colors.bg;
    context.globalAlpha = 0.42;
    context.fillRect(0, 0, width / 2, height);
    context.globalAlpha = 1;
    if (bpm) {
      const beat = 60 / bpm;
      const origin = beatOrigin ?? 0;
      const first = Math.ceil((Math.max(0, start) - origin) / beat);
      for (let n = first; origin + n * beat <= Math.min(track.duration, start + seconds); n++) {
        const bar = ((n % 4) + 4) % 4 === 0;
        const left = Math.round(x(origin + n * beat));
        context.fillStyle = bar ? colors.text : colors.grid;
        context.globalAlpha = bar ? 0.85 : 0.7;
        const tick = bar ? 9 : 5;
        context.fillRect(left, 0, bar ? 2 : 1, tick);
        context.fillRect(left, height - tick, bar ? 2 : 1, tick);
        if (bar) {
          context.globalAlpha = 0.14;
          context.fillRect(left, tick, 1, height - tick * 2);
        }
      }
      context.globalAlpha = 1;
    }
    context.font = "600 10px ui-monospace, monospace";
    cues.forEach((cue, index) => {
      if (cue === null) return;
      const left = Math.round(x(cue));
      if (left < -12 || left > width + 2) return;
      context.fillStyle = colors.accent;
      context.fillRect(left, 0, 2, height);
      context.fillRect(left, 0, 13, 13);
      context.fillStyle = colors.bg;
      context.fillText(String(index + 1), left + 3.5, 10);
    });
    context.fillStyle = colors.text;
    context.fillRect(Math.round(width / 2) - 1, 0, 2, height);
    context.beginPath();
    context.moveTo(width / 2 - 6, 0);
    context.lineTo(width / 2 + 6, 0);
    context.lineTo(width / 2, 7);
    context.fill();
  });
  return (
    <canvas ref={canvas} className="dj-detail-wave" role="img" aria-label={label}
      title={t("Drag to scrub")}
      onPointerDown={(event) => {
        if (!marks.track || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, position: playhead(), width: event.currentTarget.clientWidth };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || !marks.track) return;
        const next = Math.max(0, Math.min(marks.track.duration, start.position - (event.clientX - start.x) / start.width * seconds));
        drag.current = { ...start, x: event.clientX, position: next };
        onSeek(next);
      }}
      onPointerUp={() => { drag.current = null; }}
      onLostPointerCapture={() => { drag.current = null; }} />
  );
}

/** The whole track at a glance, with the played part dimmed. */
export function DjOverviewWave({ marks }: { marks: Marks }) {
  const playhead = usePlayhead(marks.frame, marks.speed);
  const latest = useRef(marks);
  latest.current = marks;
  const canvas = useCanvas((context, width, height, colors) => {
    const { track, cues, loop } = latest.current;
    if (!track || !track.duration) return;
    const x = (time: number) => time / track.duration * width;
    drawWave(context, track, 0, track.duration, width, height, colors, 1);
    const played = x(Math.min(track.duration, playhead()));
    context.fillStyle = colors.bg;
    context.globalAlpha = 0.5;
    context.fillRect(0, 0, played, height);
    context.globalAlpha = 1;
    if (loop) {
      context.fillStyle = colors.accent;
      context.globalAlpha = 0.35;
      context.fillRect(x(loop.start), 0, Math.max(2, x(loop.end) - x(loop.start)), height);
      context.globalAlpha = 1;
    }
    context.fillStyle = colors.accent;
    for (const cue of cues) if (cue !== null) context.fillRect(Math.round(x(cue)), 0, 2, height);
    context.fillStyle = colors.text;
    context.fillRect(Math.round(played) - 1, 0, 2, height);
  });
  return <canvas ref={canvas} className="dj-overview-wave" aria-hidden="true" />;
}
