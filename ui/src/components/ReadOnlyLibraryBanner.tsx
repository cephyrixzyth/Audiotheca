import { useEffect, useState } from "react";
import { fetchLibraryRoots } from "../api/client";
import { Button } from "../ui";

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

  useEffect(() => {
    const load = () => {
      void fetchLibraryRoots()
        .then((res) => {
          setReadOnly(res.read_only ?? []);
          setHint(res.read_only_hint ?? "");
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, []);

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
        <strong>Library is read-only</strong>
        <span className="count-muted">
          {readOnly.join(", ")} can be scanned but not changed. {hint}
        </span>
      </div>
      <Button variant="ghost" size="sm" onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  );
}
