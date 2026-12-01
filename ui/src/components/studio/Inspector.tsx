import { FADE_SHAPES, clipEnd, editClip, editTrack, formatClock, fromDb, sourceOf, toDb } from "../../studio/model";
import type { Clip, FadeShape, Point, Session, Track } from "../../studio/model";
import { trimEnd, trimStart } from "../../studio/edit";
import type { AudioBank } from "../../studio/engine";
import { Button } from "../../ui";
import { useEffect, useRef } from "react";
import { waveformPeaks } from "../../studio/waveform";

export type InspectorApi = {
  session: Session;
  bank: AudioBank;
  track?: Track;
  clip?: Clip;
  /** Live edit inside a gesture (slider drag); commit() files one undo step. */
  preview: (next: Session, label: string) => void;
  commit: () => void;
  change: (next: Session, label: string) => void;
  command: (name: "split" | "duplicate" | "delete" | "removeTrack") => void;
};

export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit,
  display,
  set,
  done,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  display?: string;
  set: (n: number) => void;
  done?: () => void;
}) {
  return (
    <label className="studio-slider">
      <span>{label}</span>
      <output>{display ?? (unit === "%" ? Math.round(value * 100) + "%" : value.toFixed(2) + " " + unit)}</output>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(e.currentTarget.valueAsNumber)}
        onPointerUp={done}
        onKeyUp={done}
        onBlur={done}
      />
    </label>
  );
}

/** Whole-source overview with the clip's region highlighted. */
function SourceWave({ clip, buffer, color }: { clip: Clip; buffer?: AudioBuffer; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!buffer || !canvas || !ctx) return;
    const draw = () => {
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio));
      const { width, height } = canvas;
      const peaks = waveformPeaks(buffer, 400);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = color;
      for (let i = 0; i < peaks.length; i++) {
        const t = ((i + 0.5) / peaks.length) * buffer.duration;
        ctx.globalAlpha = t < clip.offset || t > clip.offset + clip.length ? 0.21 : 0.95;
        const y = Math.max(1, peaks[i] * height * 0.48);
        ctx.fillRect((i * width) / peaks.length, height / 2 - y, Math.max(1, width / peaks.length - 1), y * 2);
      }
      ctx.globalAlpha = 1;
      for (const b of [clip.offset, clip.offset + clip.length])
        ctx.fillRect(Math.min(width - 2, (b / buffer.duration) * width), 0, 2, height);
    };
    draw();
    const obs = new ResizeObserver(draw);
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [buffer, clip.offset, clip.length, color]);
  return <canvas className="studio-wave" ref={ref} role="img" aria-label={`${clip.name} source, using ${clip.offset.toFixed(2)} s to ${(clip.offset + clip.length).toFixed(2)} s`} />;
}

export function Inspector({ api }: { api: InspectorApi }) {
  const { session: s, track: t, clip: c } = api;
  if (!t) return <p className="daw-empty">Select a track or clip.</p>;
  const setTrack = (patch: Partial<Track>) => api.preview(editTrack(s, t.id, patch), "Edit track");
  const setClip = (patch: Partial<Clip>, label = "Edit clip") => c && api.preview(editClip(s, c.id, patch), label);
  const source = c && sourceOf(s, c.sourceId);
  return (
    <>
      <div className="studio-current-clip">
        <i style={{ background: t.color }} />
        {t.kind === "bus" ? "Bus" : "Track"} inspector
      </div>
      <header>
        <h3>{t.name}</h3>
      </header>
      <div className="studio-switches">
        <Button active={t.mute} aria-pressed={t.mute} title="Silence this track" onClick={() => api.change(editTrack(s, t.id, { mute: !t.mute }), "Mute")}>
          Mute
        </Button>
        <Button active={t.solo} aria-pressed={t.solo} onClick={() => api.change(editTrack(s, t.id, { solo: !t.solo }), "Solo")}>
          Solo
        </Button>
        <Button size="sm" variant="ghost" onClick={() => api.command("removeTrack")}>
          Remove track
        </Button>
      </div>
      <div className="studio-sliders">
        <Slider label="Gain" value={Math.min(1.5, t.volume)} min={0} max={1.5} unit="%" set={(volume) => setTrack({ volume })} done={api.commit} />
        {t.panMode === "stereo" && (
          <Slider
            label="Pan"
            value={t.pan}
            min={-1}
            max={1}
            unit=""
            display={Math.abs(t.pan) < 0.005 ? "C" : (t.pan < 0 ? "L" : "R") + Math.round(Math.abs(t.pan) * 100)}
            set={(pan) => setTrack({ pan })}
            done={api.commit}
          />
        )}
      </div>
      <label className="daw-check">
        <input
          type="checkbox"
          checked={t.panMode === "3d"}
          onChange={(e) => api.change(editTrack(s, t.id, { panMode: e.target.checked ? "3d" : "stereo" }), "Panning mode")}
        />
        Place in the 3D listening room (binaural)
      </label>
      {t.panMode === "3d" && (
        <details className="studio-coordinates">
          <summary>Speaker position</summary>
          <div className="studio-sliders">
            {(["Left / right", "Height", "Back / front"] as const).map((label, i) => (
              <Slider
                key={label}
                label={label}
                value={t.position[i]}
                unit="m"
                min={[-3.4, 0.25, -4][i]}
                max={[3.4, 3, 2][i]}
                set={(n) => {
                  const position = [...t.position] as Point;
                  position[i] = n;
                  setTrack({ position });
                }}
                done={api.commit}
              />
            ))}
          </div>
        </details>
      )}
      {c && (
        <section className="daw-clip-inspector" aria-label="Clip editor">
          <div className="studio-current-clip">
            <i style={{ background: t.color }} />
            Clip editor
          </div>
          <label className="daw-field">
            <span>Clip name</span>
            <input
              key={c.id + c.name}
              defaultValue={c.name}
              maxLength={120}
              aria-label="Clip name"
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (name && name !== c.name) api.change(editClip(s, c.id, { name }), "Rename clip");
              }}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </label>
          <SourceWave clip={c} buffer={api.bank.get(c.sourceId)} color={t.color} />
          <p className="daw-hint">
            {formatClock(c.start)} – {formatClock(clipEnd(c))} on the timeline
          </p>
          <div className="studio-switches">
            <Button size="sm" onClick={() => api.command("split")} title="Split at the playhead (S)">
              Split
            </Button>
            <Button size="sm" onClick={() => api.command("duplicate")} title="Duplicate (Ctrl+D)">
              Duplicate
            </Button>
            <Button size="sm" variant="ghost" onClick={() => api.command("delete")} title="Delete (Del)">
              Delete clip
            </Button>
            <label className="daw-check">
              <input type="checkbox" checked={!!c.mute} onChange={(e) => api.change(editClip(s, c.id, { mute: e.target.checked }), "Mute clip")} />
              Mute clip
            </label>
          </div>
          <div className="studio-sliders">
            <Slider
              label="Clip gain"
              value={Math.max(-36, toDb(c.gain))}
              min={-36}
              max={12}
              step={0.1}
              unit="dB"
              display={(toDb(c.gain) === -Infinity ? "-∞" : toDb(c.gain).toFixed(1)) + " dB"}
              set={(db) => setClip({ gain: db <= -36 ? 0 : fromDb(db) }, "Clip gain")}
              done={api.commit}
            />
            <Slider
              label="Timeline position"
              value={c.start}
              min={0}
              max={Math.max(30, c.start + 10)}
              step={0.001}
              unit="s"
              set={(start) => setClip({ start }, "Move clip")}
              done={api.commit}
            />
            <Slider
              step={0.001}
              label="Trim in"
              value={c.offset}
              min={0}
              max={c.offset + c.length - 0.01}
              unit="s"
              set={(offset) => api.preview(trimStart(s, c.id, c.start + (offset - c.offset)), "Trim clip start")}
              done={api.commit}
            />
            <Slider
              step={0.001}
              label="Trim out"
              value={c.offset + c.length}
              min={c.offset + 0.01}
              max={source?.duration ?? c.offset + c.length}
              unit="s"
              set={(end) => api.preview(trimEnd(s, c.id, c.start + (end - c.offset)), "Trim clip end")}
              done={api.commit}
            />
            <Slider label="Fade in" value={c.fadeIn} min={0} max={c.length} step={0.001} unit="s" set={(fadeIn) => setClip({ fadeIn }, "Fade in")} done={api.commit} />
            <Slider label="Fade out" value={c.fadeOut} min={0} max={c.length} step={0.001} unit="s" set={(fadeOut) => setClip({ fadeOut }, "Fade out")} done={api.commit} />
          </div>
          <div className="daw-fade-shapes">
            {(["fadeInShape", "fadeOutShape"] as const).map((key) => (
              <label key={key} className="daw-field">
                <span>{key === "fadeInShape" ? "Fade-in shape" : "Fade-out shape"}</span>
                <select value={c[key]} onChange={(e) => api.change(editClip(s, c.id, { [key]: e.target.value as FadeShape }), "Fade shape")}>
                  {FADE_SHAPES.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
