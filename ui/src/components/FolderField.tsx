import { useRef, useState } from "react";
import { Button } from "../ui";
import { FolderPicker } from "./FolderPicker";

import { t } from "../i18n";
/**
 * A folder path box with a Choose… picker and Clear, for panels that work on part of the library.
 * onPick fires once a folder is settled on (picked, Enter, leaving the box or Clear), for views that load on it.
 */
export function FolderField({ value, onChange, onPick, label, placeholder }: { value: string; onChange: (v: string) => void; onPick?: (v: string) => void; label: string; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const picked = useRef<string | null>(null);
  const pick = (v: string) => {
    if (!onPick || picked.current === v) return;
    picked.current = v;
    onPick(v);
  };
  return (
    <div className="form-field health-folder">
      <span>{label}</span>
      <div className="health-folder-row">
        <input className="field-input" value={value} placeholder={placeholder ?? t("All library folders")} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") pick(e.currentTarget.value.trim()); }} onBlur={(e) => pick(e.currentTarget.value.trim())} />
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t("Choose…")}</Button>
        {value && <Button size="sm" variant="ghost" onClick={() => { onChange(""); pick(""); }}>{t("Clear")}</Button>}
      </div>
      <FolderPicker open={open} onOpenChange={setOpen} title={label} initialPath={value} onSelect={(path) => { onChange(path); pick(path); setOpen(false); }} />
    </div>
  );
}
