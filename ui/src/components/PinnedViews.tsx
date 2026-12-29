import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { fetchPins, movePin, pinView, unpinView, type PinnedView } from "../api/client";
import { useToast } from "../ui";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { OPEN_COMMAND_PALETTE_EVENT } from "./CommandPalette";

import { t } from "../i18n";
/** Views pinned from the command palette or the Library's saved searches, one click away. */
export function PinnedViews() {
  const [pins, setPins] = useState<PinnedView[] | null>(null);
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const toast = useToast();

  const load = useCallback(() => {
    fetchPins()
      .then((res) => {
        setPins(res.pins);
        setError("");
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  useEffect(load, [load]);

  async function remove(pin: PinnedView) {
    try {
      await unpinView(pin.id);
      load();
      toast({
        message: `Unpinned “${pin.name}”.`,
        undo: async () => {
          await pinView(pin.name, pin.route);
          load();
        },
      });
    } catch (err) {
      toast({ tone: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function move(pin: PinnedView, delta: number) {
    try {
      setPins((await movePin(pin.id, delta)).pins);
    } catch (err) {
      toast({ tone: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  let body;
  if (error) body = <p className="error" role="alert">{error}</p>;
  else if (!pins) body = <p>{t("Loading pinned views…")}</p>;
  else if (!pins.length) {
    body = (
      <p className="pinned-empty">
        {t("Pin any page with its filters from the")}{" "}
        <button type="button" className="linkish-btn" onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))}>
          {t("command palette")}
        </button>{" "}
        {t("(“Pin this view to the dashboard”), or pin a saved search in the Library.")}
      </p>
    );
  } else {
    body = (
      <ul className="pinned-views">
        {pins.map((pin, index) => (
          <li key={pin.id}>
            <button type="button" className="ledger-link" title={pin.route} onClick={() => navigate(pin.route)}>
              <span><strong>{pin.name}</strong></span>
              <WorkspaceIcon name="chevron" size={16} />
            </button>
            <span className="pinned-actions">
              <button type="button" className="pinned-mini" aria-label={`Move ${pin.name} earlier`} disabled={index === 0} onClick={() => void move(pin, -1)}>
                ↑
              </button>
              <button type="button" className="pinned-mini" aria-label={`Move ${pin.name} later`} disabled={index === pins.length - 1} onClick={() => void move(pin, 1)}>
                ↓
              </button>
              <button type="button" className="pinned-mini" aria-label={`Unpin ${pin.name}`} onClick={() => void remove(pin)}>
                ×
              </button>
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section className="home-ledger home-pins">
      <div className="home-section-head">
        <h3>{t("Pinned views")}</h3>
      </div>
      {body}
    </section>
  );
}
