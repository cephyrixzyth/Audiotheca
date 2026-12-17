import { LabeledSelect } from "../ui";
import { usePreviewSession } from "../hooks/usePreviewSession";

/** Tempo, key, pitch and channel controls for Library previews. */
export function PreviewSessionPanel() {
  const { session, patch } = usePreviewSession();

  return (
    <div className="preview-session-panel">
      <p className="count-muted">How sounds play when you preview them in the Library.</p>
      <div className="preview-session-grid">
        <label>
          Project BPM
          <input
            type="number"
            min={20}
            max={300}
            value={session.projectBpm}
            onChange={(e) => patch({ projectBpm: Number(e.target.value) || 120 })}
          />
        </label>
        <label>
          Project key
          <input
            type="text"
            maxLength={3}
            value={session.projectKey}
            onChange={(e) => patch({ projectKey: e.target.value.toUpperCase() })}
          />
        </label>
        <label className="preview-toggle">
          <input
            type="checkbox"
            checked={session.tempoSync}
            onChange={(e) => patch({ tempoSync: e.target.checked })}
          />
          Play at the project tempo
        </label>
        <label className="preview-toggle">
          <input
            type="checkbox"
            checked={session.keySync}
            onChange={(e) => patch({ keySync: e.target.checked })}
          />
          Play in the project key
        </label>
        <label>
          Pitch shift (semitones)
          <input
            type="number"
            min={-12}
            max={12}
            value={session.pitchShiftSemitones}
            onChange={(e) => patch({ pitchShiftSemitones: Number(e.target.value) || 0 })}
          />
        </label>
        <LabeledSelect
          label="Mix matrix"
          value={session.mixChannel}
          onChange={(e) =>
            patch({ mixChannel: e.target.value as "stereo" | "mono" | "left" | "right" })
          }
        >
          <option value="stereo">Stereo</option>
          <option value="mono">Mono</option>
          <option value="left">Left only</option>
          <option value="right">Right only</option>
        </LabeledSelect>
        <label className="preview-toggle">
          <input
            type="checkbox"
            checked={session.autoAuditionMuted}
            onChange={(e) => patch({ autoAuditionMuted: e.target.checked })}
          />
          Mute automatic preview
        </label>
        <label>
          Trim start
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(session.trimStart * 100)}
            onChange={(e) => patch({ trimStart: Number(e.target.value) / 100 })}
          />
        </label>
        <label>
          Trim end
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(session.trimEnd * 100)}
            onChange={(e) => patch({ trimEnd: Number(e.target.value) / 100 })}
          />
        </label>
      </div>
    </div>
  );
}
