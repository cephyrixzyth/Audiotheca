import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { FOLLOW_ACTIONS, LAUNCH_MODES, QUANTIZE_STEPS, addScene, emptyLauncher, removeScene, removeSlot, setSlot, slotAt, slotFromClip } from "../../studio/launcher";
import type { FollowAction, LaunchMode, LaunchSlot, Launcher as LauncherModel } from "../../studio/launcher";
import type { LaunchState } from "../../studio/launchRuntime";
import { isMidi } from "../../studio/model";
import type { Clip, Session, Track } from "../../studio/model";
import { randomId } from "../../utils/randomId";
import "./sequencing.css";

import { t as tl } from "../../i18n";
export type LauncherApi = {
  session: Session;
  /** The arrangement clip selected now, which an empty slot can take. */
  clip?: Clip;
  track?: Track;
  change: (next: Session, label: string) => void;
  launch: (slotId: string) => void;
  launchScene: (scene: number) => void;
  stopTrack: (trackId: string) => void;
  stopAll: () => void;
  /** Starts (playing the arrangement if needed) or stops writing what the launcher plays into the arrangement. */
  record: (on: boolean) => void;
  state: () => LaunchState | null;
};

/** Clips per track and scene for playing live, with follow actions. */
export function Launcher({ api }: { api: LauncherApi }) {
  const s = api.session;
  const l: LauncherModel = s.launcher ?? emptyLauncher();
  const tracks = s.tracks.filter((t) => t.kind !== "bus");
  const [picked, setPicked] = useState<string | null>(null);
  const [state, setState] = useState<LaunchState | null>(null);

  const read = useRef(api.state);
  read.current = api.state;
  useEffect(() => {
    const id = setInterval(() => setState(read.current()), 80);
    return () => clearInterval(id);
  }, []);

  const save = (next: LauncherModel, label: string) => api.change({ ...s, launcher: next }, label);
  const slot = l.slots.find((x) => x.id === picked);
  const editSlot = (patch: Partial<LaunchSlot>) => slot && save(setSlot(l, { ...slot, ...patch }), "Edit launcher slot");

  function fill(track: Track, scene: number) {
    const c = api.clip;
    if (!c || api.track?.id !== track.id) return;
    const next = slotFromClip(randomId(), track.id, scene, c);
    save(setSlot(l, next), "Put clip in launcher");
    setPicked(next.id);
  }

  const playing = new Map((state?.playing ?? []).map((p) => [p.track, p]));
  const queued = new Map((state?.queued ?? []).map((q) => [q.track, q]));

  return (
    <section className="seq-panel launch-panel" aria-label={tl("Clip launcher")}>
      <header className="seq-bar">
        <label className="daw-field">
          <span>{tl("Launch on")}</span>
          <select aria-label={tl("Launch quantize")} value={l.quantize} onChange={(e) => save({ ...l, quantize: Number(e.currentTarget.value) }, "Launch quantize")}>
            {QUANTIZE_STEPS.map((q) => <option key={q.bars} value={q.bars}>{q.label}</option>)}
          </select>
        </label>
        <button type="button" className="daw-button" onClick={() => save(addScene(l, randomId()), "Add scene")}>
          {tl("Add scene")}
        </button>
        <button type="button" className="daw-button" onClick={api.stopAll}>
          {tl("Stop all clips")}
        </button>
        <button type="button" className={"daw-button" + (state?.recording ? " is-recording" : "")} aria-pressed={!!state?.recording}
          title={tl("Write what the launcher plays into the arrangement at the playhead; the clips it covers are replaced")}
          onClick={() => api.record(!state?.recording)}>
          {state?.recording ? tl("■ Stop recording") : tl("● Record to arrangement")}
        </button>
      </header>
      <div className="launch-scroll">
        <table className="launch-grid">
          <thead>
            <tr>
              <th scope="col">{tl("Scene")}</th>
              {tracks.map((t) => (
                <th key={t.id} scope="col" style={{ "--clip-color": t.color } as CSSProperties}>
                  <span className="launch-track">{t.name}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {l.scenes.map((scene, row) => (
              <tr key={scene.id}>
                <th scope="row">
                  <button type="button" className="daw-mini launch-scene" aria-label={"Launch " + scene.name} onClick={() => api.launchScene(row)}>
                    ▶
                  </button>
                  <input aria-label={"Name of scene " + (row + 1)} value={scene.name} maxLength={100} onChange={(e) => { const name = e.currentTarget.value; save({ ...l, scenes: l.scenes.map((x, i) => (i === row ? { ...x, name } : x)) }, "Rename scene"); }} />
                  <button type="button" className="daw-mini" aria-label={"Remove " + scene.name} title={tl("Remove this scene and its slots")} onClick={() => save(removeScene(l, row), "Remove scene")}>
                    ×
                  </button>
                </th>
                {tracks.map((t) => {
                  const x = slotAt(l, t.id, row);
                  if (!x) {
                    const can = !!api.clip && api.track?.id === t.id && isMidi(api.clip) === (t.kind === "midi");
                    return (
                      <td key={t.id}>
                        <button type="button" className="launch-empty" disabled={!can} title={can ? tl("Put the selected clip here") : tl("Select a clip on this track to put it here")} aria-label={`Empty slot, ${t.name}, ${scene.name}`} onClick={() => fill(t, row)}>
                          {can ? "+" : ""}
                        </button>
                      </td>
                    );
                  }
                  const now = playing.get(t.id);
                  const isPlaying = now?.slot === x.id;
                  const isQueued = queued.get(t.id)?.slot === x.id;
                  const progress = isPlaying && state ? Math.max(0, ((state.now - now!.started) % now!.length) / now!.length) : 0;
                  const mode = x.mode ?? "trigger";
                  return (
                    <td key={t.id}>
                      <div className={"launch-slot" + (isPlaying ? " is-playing" : "") + (isQueued ? " is-queued" : "") + (picked === x.id ? " is-picked" : "")} style={{ "--clip-color": t.color, "--progress": progress } as CSSProperties}>
                        <button
                          type="button"
                          className="launch-play"
                          aria-label={(isPlaying ? "Playing " : "Launch ") + x.name}
                          onPointerDown={() => {
                            if (mode === "gate") api.launch(x.id);
                          }}
                          onPointerUp={() => {
                            if (mode === "gate") api.stopTrack(t.id);
                          }}
                          onClick={() => {
                            if (mode === "gate") return;
                            if (mode === "toggle" && isPlaying) api.stopTrack(t.id);
                            else api.launch(x.id);
                          }}
                        >
                          {isPlaying ? "■" : "▶"}
                        </button>
                        <button type="button" className="launch-name" onClick={() => setPicked(x.id === picked ? null : x.id)} title={tl("Edit this slot")}>
                          {x.name}
                          {x.follow && <small> ↪</small>}
                        </button>
                        <i className="launch-progress" />
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <th scope="row" />
              {tracks.map((t) => (
                <td key={t.id}>
                  <button type="button" className="daw-mini launch-stop" aria-label={"Stop " + t.name} disabled={!playing.has(t.id) && !queued.has(t.id)} onClick={() => api.stopTrack(t.id)}>
                    {tl("■ Stop")}
                  </button>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {slot && (
        <div className="launch-editor" role="group" aria-label={"Slot " + slot.name}>
          <label className="daw-field">
            <span>{tl("Name")}</span>
            <input aria-label={tl("Slot name")} value={slot.name} maxLength={200} onChange={(e) => editSlot({ name: e.currentTarget.value })} />
          </label>
          <label className="daw-field">
            <span>{tl("Launch mode")}</span>
            <select aria-label={tl("Launch mode")} value={slot.mode ?? "trigger"} onChange={(e) => editSlot({ mode: e.currentTarget.value as LaunchMode })}>
              {LAUNCH_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <label className="daw-check">
            <input type="checkbox" checked={!!slot.follow} onChange={(e) => editSlot({ follow: e.currentTarget.checked ? { a: "next", b: "again", chance: 1, bars: 4 } : undefined })} />
            {tl("Follow action")}
          </label>
          {slot.follow && (
            <>
              <label className="daw-field">
                <span>{tl("After (bars)")}</span>
                <input type="number" aria-label={tl("Follow after bars")} min={0.25} max={256} step={0.25} value={slot.follow.bars} onChange={(e) => editSlot({ follow: { ...slot.follow!, bars: Math.max(0.25, Math.min(256, e.currentTarget.valueAsNumber || 1)) } })} />
              </label>
              <label className="daw-field">
                <span>{tl("Then")}</span>
                <select aria-label={tl("Follow action A")} value={slot.follow.a} onChange={(e) => editSlot({ follow: { ...slot.follow!, a: e.currentTarget.value as FollowAction } })}>
                  {FOLLOW_ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </label>
              <label className="daw-field">
                <span>{tl("Chance ·")}{" "}{Math.round(slot.follow.chance * 100)}%</span>
                <input type="range" aria-label={tl("Follow chance")} min={0} max={1} step={0.05} value={slot.follow.chance} onChange={(e) => editSlot({ follow: { ...slot.follow!, chance: e.currentTarget.valueAsNumber } })} />
              </label>
              <label className="daw-field">
                <span>{tl("Otherwise")}</span>
                <select aria-label={tl("Follow action B")} value={slot.follow.b} onChange={(e) => editSlot({ follow: { ...slot.follow!, b: e.currentTarget.value as FollowAction } })}>
                  {FOLLOW_ACTIONS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </label>
            </>
          )}
          <button type="button" className="daw-button" onClick={() => { save(removeSlot(l, slot.id), "Remove launcher slot"); setPicked(null); }}>
            {tl("Remove slot")}
          </button>
        </div>
      )}
      <p className="daw-hint">{tl("Select a clip in the arrangement, then click + in its track's column to put it in a slot. Slots loop until stopped and start on the launch grid. The launcher plays on top of the arrangement.")}</p>
    </section>
  );
}
