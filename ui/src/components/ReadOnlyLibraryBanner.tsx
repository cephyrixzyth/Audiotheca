import { useState } from "react";
import { usePolling } from "../hooks/usePolling";
import { fetchLibraryRoots } from "../api/client";
import { Button } from "../ui";

import { t } from "../i18n";
const DISMISS_KEY = "audiotheca.readOnlyBanner.dismissed";

function readDismissed(): string {
  try {
    return window.sessionStorage.getItem(DISMISS_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Says up front when the library is mounted read-only, so live actions don't just fail. */
export function ReadOnlyLibraryBanner() {
  const [readOnly, setReadOnly] = useState<string[]>([]);
  const [hint, setHint] = useState("");
  const [dismissed, setDismissed] = useState(readDismissed);

  usePolling(() => {
    void fetchLibraryRoots()
      .then((res) => {
        setReadOnly(res.read_only ?? []);
        setHint(res.read_only_hint ?? "");
      })
      .catch(() => undefined);
  }, 60_000);

  const key = readOnly.join("|");
  if (!readOnly.length || dismissed === key) return null;

  const dismiss = () => {
    setDismissed(key);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, key);
    } catch {
      /* session storage unavailable */
    }
  };

  return (
    <div className="process-banner read-only-banner" role="status" data-testid="read-only-library">
      <div className="process-banner-text">
        <strong>{t("Library is read-only")}</strong>
        <span className="count-muted">
          {t("{roots} can be scanned but not changed.", { roots: readOnly.join(", ") })}{" "}{hint}
        </span>
      </div>
      <Button variant="ghost" size="sm" onClick={dismiss}>
        {t("Dismiss")}
      </Button>
    </div>
  );
}
