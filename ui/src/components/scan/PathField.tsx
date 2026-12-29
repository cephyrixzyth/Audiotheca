import { useId } from "react";
import { EXPLORER_PATH_MIME } from "../../contexts/FileExplorerContext";
import { Button } from "../../ui";
import { appendPathLine } from "../../utils/folderPicker";

import { t } from "../../i18n";
export function readDroppedPath(e: React.DragEvent): string | null {
  e.preventDefault();
  const raw =
    e.dataTransfer.getData(EXPLORER_PATH_MIME) ||
    e.dataTransfer.getData("text/plain");
  const trimmed = raw.trim();
  return trimmed || null;
}

export type PathFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
  browseLabel: string;
  placeholder?: string;
  multiline?: boolean;
};

/** A path input with a folder picker. Multi-line lists append dropped paths. */
export function PathField({ label, value, onChange, onBrowse, browseLabel, placeholder, multiline }: PathFieldProps) {
  const id = useId();
  const dropProps = {
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDrop: (e: React.DragEvent) => {
      const path = readDroppedPath(e);
      if (path) onChange(multiline ? appendPathLine(value, path) : path);
    },
  };
  return (
    <div className="context-field">
      <label className="context-label" htmlFor={id}>
        {label}
      </label>
      <div className="path-field-row">
        {multiline ? (
          <textarea
            id={id}
            className="field-input field-textarea path-drop-target"
            rows={2}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            {...dropProps}
          />
        ) : (
          <input
            id={id}
            type="text"
            className="field-input path-drop-target"
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            {...dropProps}
          />
        )}
        <Button variant="secondary" size="sm" aria-label={browseLabel} title={browseLabel} onClick={onBrowse}>
          {t("Choose…")}
        </Button>
      </div>
    </div>
  );
}
