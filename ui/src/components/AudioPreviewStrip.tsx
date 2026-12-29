import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchAudioAnalyze,
  fetchAudioWaveform,
  lookupAcoustId,
  mediaStreamUrl,
} from "../api/client";
import { channelMixGains } from "../audioMix";
import {
  playbackRateForBpm,
  usePreviewSession,
} from "../hooks/usePreviewSession";
import { Badge, Button } from "../ui";
import { formatAcoustIdResult } from "../utils/acoustId";
import { EXPLORER_PATH_MIME } from "../contexts/FileExplorerContext";
import { needsRender, previewPlan, renderName, renderPreview, type PreviewPlan } from "../utils/previewRender";
import { CLIP_RANGE_MIME } from "../utils/libraryDrag";

import { t } from "../i18n";
const AUDIO_EXT = /\.(wav|wave|mp3|flac|ogg|aif|aiff|m4a)$/i;

export function isAuditionableFile(name: string): boolean {
  return AUDIO_EXT.test(name);
}

type Props = {
  path: string;
  name: string;
  autoPlay?: boolean;
  compact?: boolean;
  onTrimChange?: (start: number, end: number) => void;
};

type ChannelMixer = {
  audio: HTMLAudioElement;
  context: AudioContext;
  source: MediaElementAudioSourceNode;
  splitter: ChannelSplitterNode;
  merger: ChannelMergerNode;
  gains: GainNode[];
};

/** AUTO-AUD, WAV-TRIM, TMP-SYNC, KEY-PITCH, MIX-MATX preview strip. */
export function AudioPreviewStrip({
  path,
  name,
  autoPlay = false,
  compact = false,
  onTrimChange,
}: Props) {
  const { session, patch } = usePreviewSession();
  const [inspect, setInspect] = useState(false);
  const inspectMetadata = !compact || inspect || autoPlay;
  const [peaks, setPeaks] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [assetBpm, setAssetBpm] = useState<number | undefined>();
  const [assetKey, setAssetKey] = useState<string | undefined>();
  const [assetLufs, setAssetLufs] = useState<number | undefined>();
  const [loudnessEngine, setLoudnessEngine] = useState<string | undefined>();
  const [bpmSource, setBpmSource] = useState<string | undefined>();
  const [keySource, setKeySource] = useState<string | undefined>();
  const [vendorHints, setVendorHints] = useState<string[]>([]);
  const [broadcast, setBroadcast] = useState<BroadcastWav | null>(null);
  const [acoustIdBusy, setAcoustIdBusy] = useState(false);
  const [acoustIdMsg, setAcoustIdMsg] = useState<string | null>(null);
  const [trimStart, setTrimStart] = useState(session.trimStart);
  const [trimEnd, setTrimEnd] = useState(session.trimEnd);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const channelMixerRef = useRef<ChannelMixer | null>(null);
  const pendingAudioContextRef = useRef<AudioContext | null>(null);

  const generation = useRef<symbol | null>(null);
  const playRequest = useRef(0);
  const owner = useRef(Symbol("audition"));
  const auditionRange = useRef({ start: trimStart, end: trimEnd });
  const [playError, setPlayError] = useState("");
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  useEffect(() => {
    auditionRange.current = { start: trimStart, end: trimEnd };
    onTrimChange?.(trimStart, trimEnd);
  }, [onTrimChange, trimStart, trimEnd]);
  const isWav = /\.(wav|wave)$/i.test(name);
  const plan = previewPlan({ bpm: assetBpm, key: assetKey }, session);
  // Rendered audio (key match, pitch shift, drag-out) per path, range and plan.
  const rendered = useRef<{ key: string; url: string; name: string } | null>(null);
  const renderedPlayback = useRef(false);
  const [rendering, setRendering] = useState(false);
  const renderKey = (p: PreviewPlan) => [path, trimStart, trimEnd, p.speed, p.semitones].join("|");

  const renderRange = useCallback(
    async (p: PreviewPlan) => {
      const key = [path, trimStart, trimEnd, p.speed, p.semitones].join("|");
      if (rendered.current?.key === key) return rendered.current;
      setRendering(true);
      try {
        const out = await renderPreview(await mediaStreamUrl(path), { start: trimStart, end: trimEnd }, p);
        if (rendered.current) URL.revokeObjectURL(rendered.current.url);
        rendered.current = {
          key,
          url: URL.createObjectURL(out.blob),
          name: renderName(name, p, { start: trimStart, end: trimEnd, seconds: out.sourceSeconds }),
        };
        return rendered.current;
      } finally {
        setRendering(false);
      }
    },
    [path, name, trimStart, trimEnd],
  );

  useEffect(
    () => () => {
      if (rendered.current) URL.revokeObjectURL(rendered.current.url);
      rendered.current = null;
    },
    [path],
  );

  useEffect(() => {
    const request = Symbol("preview");
    generation.current = request;
    const current = () => generation.current === request;
    const invalidate = () => { generation.current = null; };
    setPeaks([]);
    setPlayError("");
    setDuration(0);
    setCurrentTime(0);
    setAssetBpm(undefined);
    setAssetKey(undefined);
    setAssetLufs(undefined);
    setLoudnessEngine(undefined);
    setBpmSource(undefined);
    setKeySource(undefined);
    setVendorHints([]);
    setBroadcast(null);
    if (!inspectMetadata) {
      setLoading(false);
      return invalidate;
    }
    if (isWav) {
      setLoading(true);
      void fetchAudioWaveform(path, compact ? 32 : 128)
        .then((data) => {
          if (current()) setPeaks((data.peaks as number[]) ?? []);
        })
        .catch(() => {
          if (current()) setPeaks([]);
        })
        .finally(() => {
          if (current()) setLoading(false);
        });
    } else {
      setPeaks([]);
      setLoading(false);
    }
    void fetchAudioAnalyze(path)
      .then((data) => {
        if (!current()) return;
        const bpm = data.bpm as { bpm?: number; source?: string } | undefined;
        const key = data.key as { key?: string; source?: string } | undefined;
        const loudness = data.loudness as
          { measured_lufs?: number; engine?: string } | undefined;
        const lufsNorm = data.lufs_norm as
          | { measured_lufs?: number; target_lufs?: number; engine?: string }
          | undefined;
        const bpmFromDefault = bpm?.source === "default";
        setAssetBpm(
          typeof bpm?.bpm === "number" && !bpmFromDefault ? bpm.bpm : undefined,
        );
        setAssetKey(
          typeof key?.key === "string" && key.key ? key.key : undefined,
        );
        setBpmSource(
          typeof bpm?.source === "string" && !bpmFromDefault
            ? bpm.source
            : undefined,
        );
        setKeySource(typeof key?.source === "string" ? key.source : undefined);
        const lufs = loudness?.measured_lufs ?? lufsNorm?.measured_lufs;
        setAssetLufs(
          typeof lufs === "number" ? Math.round(lufs * 10) / 10 : undefined,
        );
        setLoudnessEngine(
          typeof loudness?.engine === "string"
            ? loudness.engine
            : typeof lufsNorm?.engine === "string"
              ? lufsNorm.engine
              : undefined,
        );
        const bwf = data.bwf as { vendor_hints?: string[]; bext?: Record<string, unknown>; chunks?: unknown[] } | undefined;
        const info = data.info as { sample_rate?: number } | undefined;
        setBroadcast(readBroadcastWav(bwf, info?.sample_rate));
        const sfx = data.sfx_map as { vendor_hints?: string[] } | undefined;
        const hints = [
          ...(bwf?.vendor_hints ?? []),
          ...(sfx?.vendor_hints ?? []),
        ].filter(
          (hint): hint is string => typeof hint === "string" && hint.length > 0,
        );
        setVendorHints([...new Set(hints)]);
      })
      .catch(() => undefined);
    return invalidate;
  }, [path, isWav, compact, inspectMetadata]);

  useEffect(() => {
    setTrimStart(session.trimStart);
    setTrimEnd(session.trimEnd);
  }, [session.trimStart, session.trimEnd]);

  // Drop playback element when the selected file changes.
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlaying(false);
    setAcoustIdMsg(null);
    setAcoustIdBusy(false);
  }, [path]);

  useEffect(
    () => () => {
      playRequest.current++;
      audioRef.current?.pause();
      audioRef.current = null;
      const mixer = channelMixerRef.current;
      channelMixerRef.current = null;
      if (mixer) {
        mixer.source.disconnect();
        mixer.splitter.disconnect();
        mixer.gains.forEach((gain) => gain.disconnect());
        mixer.merger.disconnect();
        void mixer.context.close();
      }
      const pendingContext = pendingAudioContextRef.current;
      pendingAudioContextRef.current = null;
      if (pendingContext) void pendingContext.close();
    },
    [path],
  );

  const applyChannelMix = useCallback(
    (audio: HTMLAudioElement) => {
      let mixer = channelMixerRef.current;
      if (!mixer && session.mixChannel !== "stereo") {
        const AudioContextClass = window.AudioContext;
        if (!AudioContextClass) return;
        const context =
          pendingAudioContextRef.current ?? new AudioContextClass();
        pendingAudioContextRef.current = null;
        try {
          const source = context.createMediaElementSource(audio);
          const splitter = context.createChannelSplitter(2);
          const merger = context.createChannelMerger(2);
          const gains = Array.from({ length: 4 }, () => context.createGain());
          const routes: Array<[number, number, number]> = [
            [0, 0, 0], // left input → left output
            [1, 1, 0], // right input → left output
            [2, 0, 1], // left input → right output
            [3, 1, 1], // right input → right output
          ];
          source.connect(splitter);
          for (const [index, channel, output] of routes) {
            splitter.connect(gains[index], channel);
            gains[index].connect(merger, 0, output);
          }
          merger.connect(context.destination);
          mixer = { audio, context, source, splitter, merger, gains };
          channelMixerRef.current = mixer;
        } catch {
          void context.close();
          return;
        }
      }
      if (!mixer || mixer.audio !== audio) return;
      channelMixGains(session.mixChannel).forEach((value, index) => {
        mixer!.gains[index].gain.setTargetAtTime(
          value,
          mixer!.context.currentTime,
          0.01,
        );
      });
      if (mixer.context.state === "suspended")
        void mixer.context.resume().catch(() => undefined);
    },
    [session.mixChannel],
  );

  const applyMix = useCallback(
    (audio: HTMLAudioElement) => {
      applyChannelMix(audio);
      const rate = playbackRateForBpm(
        assetBpm,
        session.projectBpm,
        session.tempoSync,
      );
      let effectiveRate = rate;
      if (renderedPlayback.current) {
        // Rendered audio already carries the tempo, key and trim.
        audio.playbackRate = 1;
        return;
      }
      audio.playbackRate = Math.max(0.25, Math.min(4, effectiveRate));
      audio.preservesPitch = session.tempoSync;
    },
    [applyChannelMix, assetBpm, session],
  );

  const play = useCallback(async () => {
    if (
      session.mixChannel !== "stereo" &&
      !channelMixerRef.current &&
      !pendingAudioContextRef.current
    ) {
      try {
        const AudioContextClass = window.AudioContext;
        if (AudioContextClass) {
          const context = new AudioContextClass();
          pendingAudioContextRef.current = context;
          void context.resume().catch(() => undefined);
        }
      } catch {
        /* Channel mixing is optional on browsers without Web Audio support. */
      }
    }
    // Always mint a fresh ticketed URL — tickets expire with TTL.
    const playback = ++playRequest.current;
    window.dispatchEvent(
      new CustomEvent("audiotheca:audition", { detail: owner.current }),
    );
    setPlayError("");
    const wantRender = needsRender(plan);
    const url = wantRender ? (await renderRange(plan)).url : await mediaStreamUrl(path);
    if (playback !== playRequest.current) return;
    renderedPlayback.current = wantRender;
    const audio = audioRef.current ?? new Audio();
    if (!audioRef.current) audio.crossOrigin = "anonymous";
    if (audio.src !== url) {
      audio.src = url;
    }
    audioRef.current = audio;
    applyMix(audio);
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
      if (!renderedPlayback.current && audio.duration && auditionRange.current.start > 0) {
        audio.currentTime = audio.duration * auditionRange.current.start;
      }
    };
    audio.ontimeupdate = () => {
      setCurrentTime(audio.currentTime);
      if (
        audio.duration &&
        !renderedPlayback.current &&
        auditionRange.current.end < 1 &&
        audio.currentTime >= audio.duration * auditionRange.current.end
      ) {
        audio.pause();
        setPlaying(false);
      }
    };
    audio.onended = () => setPlaying(false);
    audio.onpause = () => setPlaying(false);
    await audio.play();
    if (audioRef.current === audio && playRequest.current === playback)
      setPlaying(true);
  }, [applyMix, path, plan, renderRange, session.mixChannel]);

  const stop = useCallback(() => {
    playRequest.current++;
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;
    setPlaying(false);
  }, []);

  useEffect(() => {
    const stopOther = (event: Event) => {
      if ((event as CustomEvent).detail !== owner.current) stop();
    };
    window.addEventListener("audiotheca:audition", stopOther);
    return () => window.removeEventListener("audiotheca:audition", stopOther);
  }, [stop]);
  async function handleAcoustIdLookup() {
    const request = generation.current;
    setAcoustIdBusy(true);
    setAcoustIdMsg(null);
    try {
      const res = await lookupAcoustId({ path });
      if (generation.current === request)
        setAcoustIdMsg(formatAcoustIdResult(res));
    } catch (err) {
      if (generation.current === request)
        setAcoustIdMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation.current === request) setAcoustIdBusy(false);
    }
  }

  const playRef = useRef(play);
  useEffect(() => {
    playRef.current = play;
  }, [play]);
  useEffect(() => {
    if (!autoPlay || session.autoAuditionMuted) return;
    void playRef.current().catch(() => undefined);
    return stop;
  }, [path, autoPlay, session.autoAuditionMuted, stop]);

  useEffect(() => {
    if (audioRef.current) applyMix(audioRef.current);
  }, [applyMix]);

  if (!isAuditionableFile(name)) return null;

  const visiblePeaks = peaks;
  const hasBadges = assetLufs != null || Boolean(assetBpm) || Boolean(assetKey);

  return (
    <div
      className={`audio-preview-strip ${compact ? "compact" : ""}`}
      onPointerEnter={() => setInspect(true)}
      onFocusCapture={() => setInspect(true)}
    >
      <button
        type="button"
        className="icon-btn audio-play-btn hvr-hl"
        title={playing ? t("Stop preview") : t("Preview audio")}
        aria-label={playing ? `Stop preview of ${name}` : `Preview ${name}`}
        onClick={(e) => {
          e.stopPropagation();
          if (playing) stop();
          else
            void play().catch((err) =>
              setPlayError(err instanceof Error ? err.message : String(err)),
            );
        }}
      >
        {playing ? "■" : "▶"}
      </button>
      {isWav && (
        <svg
          className="audio-waveform-svg axis-resize"
          viewBox={`0 0 ${Math.max(visiblePeaks.length, 1)} 1`}
          preserveAspectRatio="none"
          aria-label={t("Waveform trim: click start, shift-click end")}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(
              0,
              Math.min(1, (e.clientX - rect.left) / rect.width),
            );
            if (e.shiftKey) setTrimEnd(Math.max(trimStart + 0.001, ratio));
            else setTrimStart(Math.min(trimEnd - 0.001, ratio));
          }}
        >
          {loading ? (
            <rect
              x="0"
              y="0.4"
              width="100%"
              height="0.2"
              className="waveform-loading"
            />
          ) : (
            visiblePeaks.map((peak, index) => (
              <rect
                key={index}
                x={index}
                y={0.5 - peak / 2}
                width={0.9}
                height={Math.max(0.05, peak)}
                opacity={
                  index / visiblePeaks.length < trimStart ||
                  index / visiblePeaks.length > trimEnd
                    ? 0.2
                    : 1
                }
                className="waveform-bar"
              />
            ))
          )}
        </svg>
      )}
      {!compact && (
        <div className="library-preview-trim">
          <span>
            {duration
              ? currentTime.toFixed(2) + " / " + duration.toFixed(2) + " s"
              : t("Audition range")}
          </span>
          <label>
            {t("In")}{" "}
            <input
              aria-label={t("Audition trim in")}
              type="range"
              min={0}
              max={trimEnd - 0.001}
              step="0.001"
              value={trimStart}
              onChange={(e) => setTrimStart(Number(e.target.value))}
            />
            {Math.round(trimStart * 100)}%
          </label>
          <label>
            {t("Out")}{" "}
            <input
              aria-label={t("Audition trim out")}
              type="range"
              min={trimStart + 0.001}
              max={1}
              step="0.001"
              value={trimEnd}
              onChange={(e) => setTrimEnd(Number(e.target.value))}
            />
            {Math.round(trimEnd * 100)}%
          </label>
        </div>
      )}
      {playError && (
        <span role="alert" className="error">
          {playError}
        </span>
      )}
      {compact && hasBadges && (
        <span className="audio-preview-badges">
          {assetLufs != null ? (
            <Badge
              tone="ready"
              title={
                loudnessEngine
                  ? `Loudness engine: ${loudnessEngine}`
                  : t("Integrated loudness")
              }
            >
              {assetLufs} LUFS
            </Badge>
          ) : null}
          {assetBpm ? (
            <Badge
              tone="accent"
              title={bpmSource ? `BPM source: ${bpmSource}` : "BPM"}
            >
              {assetBpm} BPM
            </Badge>
          ) : null}
          {assetKey ? (
            <Badge
              tone="review"
              title={keySource ? `Key source: ${keySource}` : t("Key")}
            >
              {assetKey}
            </Badge>
          ) : null}
        </span>
      )}
      {!compact && (
        <span className="count-muted audio-preview-meta">
          {assetLufs != null ? (
            <Badge
              tone="ready"
              title={
                loudnessEngine
                  ? `Loudness engine: ${loudnessEngine}`
                  : t("Integrated loudness")
              }
            >
              {assetLufs} LUFS
            </Badge>
          ) : null}
          {assetBpm ? (
            <Badge
              tone="accent"
              title={bpmSource ? `BPM source: ${bpmSource}` : "BPM"}
            >
              {assetBpm} BPM
            </Badge>
          ) : null}
          {assetKey ? (
            <Badge
              tone="review"
              title={keySource ? `Key source: ${keySource}` : t("Key")}
            >
              {assetKey}
            </Badge>
          ) : null}
          {vendorHints.slice(0, 2).map((hint) => (
            <Badge key={hint} tone="accent" title={t("SFX-MAP BWF library hint")}>
              {hint}
            </Badge>
          ))}
          {session.mixChannel !== "stereo" ? ` ${session.mixChannel}` : null}
        </span>
      )}
      {!compact && (
        <div className="library-preview-match" role="group" aria-label={t("Preview in the project's tempo and key")}>
          <label className="checkbox-label" title={assetBpm ? `This sound is ${assetBpm} BPM` : t("This sound has no known tempo")}>
            <input
              type="checkbox"
              checked={session.tempoSync}
              disabled={!assetBpm}
              onChange={(e) => patch({ tempoSync: e.target.checked })}
            />
            {t("Play at")}
          </label>
          <input
            className="library-preview-bpm"
            type="number"
            min={20}
            max={300}
            aria-label={t("Project tempo in BPM")}
            value={session.projectBpm}
            onChange={(e) => patch({ projectBpm: Math.max(20, Math.min(300, Number(e.target.value) || 120)) })}
          />
          <span>BPM</span>
          <label className="checkbox-label" title={assetKey ? `This sound is in ${assetKey}` : t("This sound has no known key")}>
            <input
              type="checkbox"
              checked={session.keySync}
              disabled={!assetKey}
              onChange={(e) => patch({ keySync: e.target.checked })}
            />
            {t("In key")}
          </label>
          <select
            aria-label={t("Project key")}
            value={session.projectKey}
            onChange={(e) => patch({ projectKey: e.target.value })}
          >
            {["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"].map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <span className="count-muted" role="status">
            {rendering
              ? t("Matching…")
              : plan.speed !== 1 || plan.semitones
                ? [
                    plan.speed !== 1 ? `${Math.round(plan.speed * 100)}% speed` : "",
                    plan.semitones ? `${plan.semitones > 0 ? "+" : ""}${plan.semitones} semitones` : "",
                  ]
                    .filter(Boolean)
                    .join(", ")
                : t("As recorded")}
          </span>
          <span
            className="library-preview-drag"
            draggable
            title={t("Drag the selected range into Studio, or to your desktop as a WAV, as you hear it")}
            onPointerEnter={() => {
              // Render ahead so the drag can carry a WAV file; a drag must set its data synchronously.
              if (rendered.current?.key !== renderKey(plan)) void renderRange(plan).catch(() => undefined);
            }}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "copy";
              e.dataTransfer.setData("text/plain", path);
              e.dataTransfer.setData(EXPLORER_PATH_MIME, path);
              e.dataTransfer.setData(CLIP_RANGE_MIME, JSON.stringify({ path, start: trimStart, end: trimEnd }));
              const ready = rendered.current;
              if (ready && ready.key === renderKey(plan)) {
                e.dataTransfer.setData("DownloadURL", `audio/wav:${ready.name}:${ready.url}`);
              }
            }}
          >
            <span aria-hidden>⠿</span>{" "}{t("Drag out")}
          </span>
        </div>
      )}
      {!compact && broadcast && (
        <details className="audio-preview-bwf">
          <summary>{t("Broadcast WAV metadata")}</summary>
          <dl>
            {broadcast.rows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {!compact && (
        <span className="audio-preview-acoustid">
          <Button
            variant="ghost"
            size="sm"
            disabled={acoustIdBusy}
            title={t("Optional MusicBrainz/AcoustID lookup (needs ACOUSTID_CLIENT_KEY; skipped in air-gap)")}
            onClick={() => void handleAcoustIdLookup()}
          >
            {acoustIdBusy ? t("AcoustID…") : t("AcoustID")}
          </Button>
          {acoustIdMsg ? (
            <span className="count-muted">{acoustIdMsg}</span>
          ) : null}
        </span>
      )}
    </div>
  );
}

type BroadcastWav = { rows: [string, string][] };

const BEXT_LABELS: [string, string][] = [
  ["bext_description", "Description"],
  ["bext_originator", "Originator"],
  ["bext_originator_reference", "Originator reference"],
  ["bext_origination_date", "Origination date"],
  ["bext_origination_time", "Origination time"],
  ["bext_loudness_value", "Loudness (LUFS)"],
  ["bext_loudness_range", "Loudness range (LU)"],
  ["bext_max_true_peak", "Max true peak (dBTP)"],
  ["bext_max_momentary_loudness", "Max momentary (LUFS)"],
  ["bext_max_short_term_loudness", "Max short-term (LUFS)"],
  ["bext_coding_history", "Coding history"],
  ["bext_umid", "UMID"],
];

/** Readable BWF bext fields and chunk list, or null when the file carries none. */
function readBroadcastWav(
  bwf: { bext?: Record<string, unknown>; chunks?: unknown[] } | undefined,
  sampleRate: number | undefined,
): BroadcastWav | null {
  const bext = bwf?.bext ?? {};
  const text = (key: string) => (typeof bext[key] === "string" ? (bext[key] as string).trim() : "");
  const rows: [string, string][] = [];
  for (const [key, label] of BEXT_LABELS) {
    const value = text(key);
    if (value) rows.push([label, value]);
  }
  const reference = Number(text("bext_time_reference"));
  if (Number.isFinite(reference) && reference > 0) {
    rows.push(["Time reference", sampleRate
      ? `${formatTimecode(reference / sampleRate)} (${reference.toLocaleString()} samples)`
      : `${reference.toLocaleString()} samples`]);
  }
  if (text("bext_version")) rows.push(["BWF version", text("bext_version")]);
  const chunks = (bwf?.chunks ?? []).filter((chunk): chunk is string => typeof chunk === "string");
  const extra = chunks.filter((chunk) => !["fmt", "fmt ", "data"].includes(chunk));
  if (!rows.length && !extra.some((chunk) => ["bext", "iXML", "axml"].includes(chunk))) return null;
  if (chunks.length) rows.push(["Chunks", chunks.join(", ")]);
  return { rows };
}

function formatTimecode(seconds: number) {
  const whole = Math.floor(seconds);
  const pad = (value: number) => String(value).padStart(2, "0");
  const millis = Math.floor((seconds - whole) * 1000);
  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}.${String(millis).padStart(3, "0")}`;
}
