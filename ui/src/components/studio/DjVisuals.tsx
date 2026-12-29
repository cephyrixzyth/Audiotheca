import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import type { DeckId } from "../../studio/dj/decks";
import type { DjEngine } from "../../studio/dj/engine";

import { t } from "../../i18n";
export type VisualDeck = { id: DeckId; name: string; position: number; playing: boolean; speed: number; gain: number };
export type VisualClock = { position: number; bpm: number | null; origin: number | null; speed: number } | null;

const SCENES = [
  { id: "spectrum", label: "Spectrum bars" },
  { id: "scope", label: "Ring scope" },
  { id: "tunnel", label: "Beat tunnel" },
  { id: "particles", label: "Particles" },
  { id: "kaleido", label: "Kaleidoscope" },
  { id: "none", label: "Video only" },
] as const;
type Scene = typeof SCENES[number]["id"];

type Options = { scene: Scene; overlay: boolean; text: string; strobe: boolean; videoMix: number; trails: number };
const DEFAULT_OPTIONS: Options = { scene: "spectrum", overlay: true, text: "", strobe: false, videoMix: 1, trails: 0.25 };

type Particle = { x: number; y: number; vx: number; vy: number; life: number; hue: number };

/** Draws one frame of a scene. Pure canvas drawing, shared by the inline view and the pop-out window. */
function paint(context: CanvasRenderingContext2D, width: number, height: number, state: {
  scene: Scene; spectrum: Uint8Array; wave: Uint8Array; beat: number; bar: number; level: number; time: number;
  particles: Particle[]; accent: string; options: Options; videos: { element: HTMLVideoElement; alpha: number }[]; title: string;
}) {
  const { scene, spectrum, wave, beat, bar, level, time, options } = state;
  context.globalCompositeOperation = "source-over";
  context.globalAlpha = 1;
  context.fillStyle = `rgba(0, 0, 0, ${1 - options.trails * 0.9})`;
  context.fillRect(0, 0, width, height);
  for (const { element, alpha } of state.videos) {
    if (alpha <= 0.01 || element.readyState < 2) continue;
    context.globalAlpha = alpha * options.videoMix;
    const scale = Math.max(width / element.videoWidth, height / element.videoHeight);
    const w = element.videoWidth * scale, h = element.videoHeight * scale;
    context.drawImage(element, (width - w) / 2, (height - h) / 2, w, h);
  }
  context.globalAlpha = 1;
  context.globalCompositeOperation = state.videos.some((video) => video.alpha > 0.01) ? "lighter" : "source-over";
  const pulse = 1 - beat;
  const cx = width / 2, cy = height / 2;
  const hueBase = (time * 12 + bar * 90) % 360;
  if (scene === "spectrum") {
    const bins = 64;
    const step = Math.floor(spectrum.length / bins / 2) || 1;
    const w = width / bins;
    for (let i = 0; i < bins; i++) {
      const value = spectrum[i * step] / 255;
      const h = value * height * (0.75 + pulse * 0.25);
      context.fillStyle = `hsl(${(hueBase + i * 4) % 360} 85% ${45 + value * 25}%)`;
      context.fillRect(i * w + 1, height - h, w - 2, h);
    }
  } else if (scene === "scope") {
    context.lineWidth = 2 + pulse * 6;
    context.strokeStyle = `hsl(${hueBase} 90% 60%)`;
    context.beginPath();
    const radius = Math.min(width, height) * (0.25 + pulse * 0.05);
    for (let i = 0; i <= wave.length; i++) {
      const sample = (wave[i % wave.length] - 128) / 128;
      const angle = (i / wave.length) * Math.PI * 2;
      const r = radius + sample * radius * 0.6;
      const x = cx + Math.cos(angle) * r, y = cy + Math.sin(angle) * r;
      if (i) context.lineTo(x, y);
      else context.moveTo(x, y);
    }
    context.stroke();
  } else if (scene === "tunnel") {
    const rings = 14;
    for (let i = rings; i > 0; i--) {
      const t = ((i - beat) / rings);
      const r = t * t * Math.max(width, height) * 0.8;
      context.strokeStyle = `hsl(${(hueBase + i * 22) % 360} 90% ${40 + level * 40}%)`;
      context.lineWidth = 1 + (1 - t) * 8 * (0.4 + level);
      context.beginPath();
      context.rect(cx - r, cy - r * 0.6, r * 2, r * 1.2);
      context.stroke();
    }
  } else if (scene === "particles") {
    if (beat < 0.08) {
      for (let i = 0; i < 40 + level * 120; i++) {
        const angle = Math.random() * Math.PI * 2, speed = 2 + Math.random() * 8 * (0.5 + level);
        state.particles.push({ x: cx, y: cy, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 1, hue: (hueBase + Math.random() * 60) % 360 });
      }
    }
    for (const particle of state.particles) {
      particle.x += particle.vx;
      particle.y += particle.vy;
      particle.vx *= 0.985;
      particle.vy *= 0.985;
      particle.life -= 0.012;
      context.fillStyle = `hsl(${particle.hue} 90% 60% / ${Math.max(0, particle.life)})`;
      context.fillRect(particle.x, particle.y, 3, 3);
    }
    state.particles.splice(0, state.particles.length, ...state.particles.filter((particle) => particle.life > 0).slice(-3000));
  } else if (scene === "kaleido") {
    const segments = 8;
    for (let s = 0; s < segments; s++) {
      context.save();
      context.translate(cx, cy);
      context.rotate((s / segments) * Math.PI * 2 + time * 0.2);
      if (s % 2) context.scale(1, -1);
      for (let i = 0; i < 24; i++) {
        const value = spectrum[i * 6] / 255;
        context.fillStyle = `hsl(${(hueBase + i * 12) % 360} 85% 55% / ${0.25 + value * 0.6})`;
        const r = (i / 24) * Math.min(width, height) * 0.5;
        context.beginPath();
        context.arc(r, 0, 2 + value * 18 * (0.6 + pulse), 0, Math.PI * 2);
        context.fill();
      }
      context.restore();
    }
  }
  context.globalCompositeOperation = "source-over";
  if (options.strobe && bar < 0.04) {
    context.fillStyle = "rgba(255,255,255,0.7)";
    context.fillRect(0, 0, width, height);
  }
  const text = options.text.trim() || (options.overlay ? state.title : "");
  if (text) {
    context.font = `600 ${Math.max(14, Math.round(height / 22))}px system-ui, sans-serif`;
    context.fillStyle = state.accent;
    context.shadowColor = "rgba(0,0,0,0.8)";
    context.shadowBlur = 8;
    context.fillText(text, 24, height - 28, width - 48);
    context.shadowBlur = 0;
  }
}

/** Audio-reactive visuals and deck video clips for a projector or second screen, driven by the mix and the beat grid. */
export function DjVisuals({ active, engine, decks, clock, nowPlaying }: {
  active: boolean;
  engine: () => DjEngine;
  /** Each shown deck's track, position and how much of it is heard. */
  decks: () => VisualDeck[];
  clock: () => VisualClock;
  nowPlaying: () => string;
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);
  const [videos, setVideos] = useState<Partial<Record<DeckId, { url: string; name: string }>>>({});
  const [popped, setPopped] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const popout = useRef<{ window: Window; canvas: HTMLCanvasElement } | null>(null);
  const elements = useRef<Partial<Record<DeckId, HTMLVideoElement>>>({});
  const live = useRef({ options, decks, clock, nowPlaying });
  live.current = { options, decks, clock, nowPlaying };
  const running = active && (open || popped);

  useEffect(() => {
    if (!running) return;
    const player = engine();
    const analyser = player.context.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.7;
    const untap = player.tap("master", analyser);
    const spectrum = new Uint8Array(analyser.frequencyBinCount);
    const wave = new Uint8Array(analyser.fftSize);
    const particles: Particle[] = [];
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ffb000";
    let frame = 0;
    const start = performance.now();
    const draw = () => {
      const { options: current, decks: readDecks, clock: readClock, nowPlaying: title } = live.current;
      analyser.getByteFrequencyData(spectrum);
      analyser.getByteTimeDomainData(wave);
      let energy = 0;
      for (const value of wave) energy += ((value - 128) / 128) ** 2;
      const level = Math.min(1, Math.sqrt(energy / wave.length) * 3);
      const leading = readClock();
      let beat = 0.5, bar = 0.5;
      if (leading?.bpm && leading.origin !== null) {
        const beats = (leading.position - leading.origin) * leading.bpm / 60;
        beat = ((beats % 1) + 1) % 1;
        bar = (((beats / 4) % 1) + 1) % 1;
      }
      const shown = readDecks();
      const layers: { element: HTMLVideoElement; alpha: number }[] = [];
      for (const deck of shown) {
        const element = elements.current[deck.id];
        if (!element) continue;
        // The clip follows its deck: speed, play and pause, and position when it drifts.
        element.playbackRate = Math.max(0.25, Math.min(4, deck.speed));
        if (deck.playing && element.paused) void element.play().catch(() => undefined);
        if (!deck.playing && !element.paused) element.pause();
        if (Number.isFinite(element.duration) && element.duration > 0) {
          const target = deck.position % element.duration;
          if (Math.abs(element.currentTime - target) > 0.35) element.currentTime = target;
        }
        layers.push({ element, alpha: deck.gain });
      }
      const state = { scene: current.scene, spectrum, wave, beat, bar, level, time: (performance.now() - start) / 1000, particles, accent, options: current, videos: layers, title: title() };
      for (const target of [canvas.current, popout.current?.window.closed ? null : popout.current?.canvas]) {
        if (!target) continue;
        const box = target.getBoundingClientRect();
        const ratio = target.ownerDocument.defaultView?.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(box.width * ratio)), height = Math.max(1, Math.round(box.height * ratio));
        if (target.width !== width || target.height !== height) {
          target.width = width;
          target.height = height;
        }
        const context = target.getContext("2d");
        if (context) paint(context, width, height, state);
      }
      if (popout.current?.window.closed) {
        popout.current = null;
        setPopped(false);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      untap();
    };
  }, [running, engine]);

  const clips = useRef(videos);
  clips.current = videos;
  useEffect(() => () => {
    for (const video of Object.values(clips.current)) if (video) URL.revokeObjectURL(video.url);
  }, []);
  useEffect(() => () => popout.current?.window.close(), []);
  useEffect(() => {
    if (!active) for (const element of Object.values(elements.current)) element?.pause();
  }, [active]);

  function popOut() {
    const view = window.open("", "audiotheca-dj-visuals", "popup,width=1280,height=720");
    if (!view) return;
    view.document.title = "Audiotheca visuals";
    view.document.body.style.cssText = "margin:0;background:#000;overflow:hidden";
    const target = view.document.createElement("canvas");
    target.style.cssText = "width:100vw;height:100vh;display:block;cursor:none";
    target.addEventListener("dblclick", () => void target.requestFullscreen?.().catch(() => undefined));
    view.document.body.replaceChildren(target);
    popout.current = { window: view, canvas: target };
    setPopped(true);
  }

  const shownDecks = decks();
  return (
    <details className="dj-tool dj-visuals" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {t("Visuals")}
        <span className="dj-device-summary">{popped ? t("Showing in a window") : open ? t("Showing here") : t("Off")}</span>
      </summary>
      <div className="dj-tool-body">
        <p className="dj-muted">
          {t("Audio-reactive visuals from the master, pulsing with the leading deck's beat grid, mixed with a video clip per deck that follows its deck's play, speed and position and fades with its channel and crossfader. Open them in a window and move it to a projector; double-click there for full screen. For projection mapping and cue lists, send the mix to Eidolarium instead.")}
        </p>
        <div className="dj-tool-row">
          <label className="dj-field">
            <span>{t("Scene")}</span>
            <select aria-label={t("Visual scene")} value={options.scene} onChange={(event) => setOptions({ ...options, scene: event.target.value as Scene })}>
              {SCENES.map((scene) => <option key={scene.id} value={scene.id}>{scene.label}</option>)}
            </select>
          </label>
          <label className="dj-field">
            <span>{t("Trails")}</span>
            <input type="range" min={0} max={1} step={0.01} value={options.trails} aria-label={t("Visual trails")}
              onChange={(event) => setOptions({ ...options, trails: event.currentTarget.valueAsNumber })} />
          </label>
          <label className="dj-field">
            <span>{t("Video level")}</span>
            <input type="range" min={0} max={1} step={0.01} value={options.videoMix} aria-label={t("Video level")}
              onChange={(event) => setOptions({ ...options, videoMix: event.currentTarget.valueAsNumber })} />
          </label>
          <label className="dj-field dj-check">
            <input type="checkbox" checked={options.overlay} onChange={(event) => setOptions({ ...options, overlay: event.target.checked })} />
            <span>{t("Show the playing track")}</span>
          </label>
          <label className="dj-field">
            <span>{t("Text instead")}</span>
            <input type="text" maxLength={80} value={options.text} placeholder={t("DJ name, venue…")} aria-label={t("Visual text")}
              onChange={(event) => setOptions({ ...options, text: event.target.value })} />
          </label>
          <label className="dj-field dj-check" title={t("Flashes on every downbeat. Leave off if anyone watching may be sensitive to flashing light.")}>
            <input type="checkbox" checked={options.strobe} onChange={(event) => setOptions({ ...options, strobe: event.target.checked })} />
            <span>{t("Strobe on the bar (flashing light)")}</span>
          </label>
          <Button size="sm" onClick={popped ? () => { popout.current?.window.close(); popout.current = null; setPopped(false); } : popOut}>
            {popped ? t("Close visuals window") : t("Open visuals in a window")}
          </Button>
          <Button size="sm" variant="ghost" disabled={!open} onClick={() => void canvas.current?.requestFullscreen?.().catch(() => undefined)}>{t("Full screen")}</Button>
        </div>
        <div className="dj-tool-row">
          {shownDecks.map((deck) => (
            <label key={deck.id} className="dj-field">
              <span>{t("Deck")}{" "}{deck.id} video {videos[deck.id] ? `(${videos[deck.id]!.name})` : ""}</span>
              <span className="dj-tool-row">
                <input type="file" accept="video/*" aria-label={`Video clip for Deck ${deck.id}`} onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  setVideos((all) => {
                    if (all[deck.id]) URL.revokeObjectURL(all[deck.id]!.url);
                    return { ...all, [deck.id]: { url: URL.createObjectURL(file), name: file.name } };
                  });
                }} />
                {videos[deck.id] && <Button size="sm" variant="ghost" onClick={() => setVideos((all) => {
                  if (all[deck.id]) URL.revokeObjectURL(all[deck.id]!.url);
                  const next = { ...all };
                  delete next[deck.id];
                  return next;
                })}>{t("Remove")}</Button>}
              </span>
            </label>
          ))}
        </div>
        {open && <canvas ref={canvas} className="dj-visuals-canvas" aria-label={t("DJ visuals")} />}
        {Object.entries(videos).map(([id, video]) => video && (
          <video key={id} src={video.url} muted loop playsInline preload="auto" hidden
            ref={(element) => { if (element) elements.current[id as DeckId] = element; else delete elements.current[id as DeckId]; }} />
        ))}
      </div>
    </details>
  );
}
