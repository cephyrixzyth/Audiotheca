import { useState } from "react";
import { Button, Dialog } from "../../ui";
import "./nameDialog.css";

import { t } from "../../i18n";
export function NameDialog({ title, label, action, initial = "", limit, required, close, save }: {
  title: string;
  label: string;
  action: string;
  initial?: string;
  limit: number;
  required?: boolean;
  close: () => void;
  save: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const value = required ? name.trim() : name;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }} title={title} description={`Enter a name up to ${limit} characters.`}>
      <form className="studio-name-form" onSubmit={(event) => {
        event.preventDefault();
        if (required && !value) return;
        save(value);
        close();
      }}>
        <label className="daw-field">
          <span>{label}</span>
          <input type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={limit} />
        </label>
        <div className="studio-name-actions">
          <Button type="button" onClick={close}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" disabled={required && !value}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}
