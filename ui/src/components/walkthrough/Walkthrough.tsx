import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { TabId } from "../../types";
import { Button } from "../../ui";
import { storeWalkthroughOutcome, type WalkthroughOutcome, type WalkthroughStep } from "./steps";
import "./walkthrough.css";

import { t } from "../../i18n";
interface Props {
  steps: WalkthroughStep[];
  onNavigate: (tab: TabId) => void;
  onClose: (outcome: WalkthroughOutcome) => void;
}

interface Box { top: number; left: number; width: number; height: number }

const PAD = 6;
const CARD_WIDTH = 360;
const GAP = 14;

/** Where the highlighted element is, or null when it is missing, hidden or off screen. */
function measure(selector: string | undefined): Box | null {
  if (!selector) return null;
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (rect.width < 4 || rect.height < 4 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) return null;
  // Large areas such as the whole page are clipped to the viewport so the ring stays visible.
  const top = Math.max(rect.top - PAD, 4);
  const left = Math.max(rect.left - PAD, 4);
  const bottom = Math.min(rect.bottom + PAD, vh - 4);
  const right = Math.min(rect.right + PAD, vw - 4);
  return { top, left, width: right - left, height: bottom - top };
}

/** Put the card beside the highlight: right, then below, then above, then left; centred when nothing fits. */
function placeCard(box: Box | null, card: { width: number; height: number }) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampTop = (top: number) => Math.min(Math.max(top, 12), Math.max(vh - card.height - 12, 12));
  const clampLeft = (left: number) => Math.min(Math.max(left, 12), Math.max(vw - card.width - 12, 12));
  if (!box || vw < 560) {
    if (box && vw < 560) {
      // Phones: dock the card at whichever edge the highlight is not on.
      const below = box.top + box.height / 2 < vh / 2;
      return { left: 12, top: below ? vh - card.height - 12 : 12 };
    }
    return { left: (vw - card.width) / 2, top: Math.max((vh - card.height) / 2, 12) };
  }
  if (box.left + box.width + GAP + card.width <= vw - 12) return { left: box.left + box.width + GAP, top: clampTop(box.top) };
  if (box.top + box.height + GAP + card.height <= vh - 12) return { left: clampLeft(box.left), top: box.top + box.height + GAP };
  if (box.top - GAP - card.height >= 12) return { left: clampLeft(box.left), top: box.top - GAP - card.height };
  if (box.left - GAP - card.width >= 12) return { left: box.left - GAP - card.width, top: clampTop(box.top) };
  return { left: clampLeft(box.left + box.width - card.width - 12), top: clampTop(box.top + box.height - card.height - 12) };
}

/**
 * A guided tour over the real app: each step opens its page, rings one part of it and explains it.
 * The first step offers to skip the tour; Escape or the close button skips it at any point.
 */
export function Walkthrough({ steps, onNavigate, onClose }: Props) {
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [cardPos, setCardPos] = useState<{ left: number; top: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const step = steps[Math.min(index, steps.length - 1)];
  const first = index === 0;
  const last = index === steps.length - 1;

  const close = useCallback((outcome: WalkthroughOutcome) => {
    storeWalkthroughOutcome(outcome);
    onClose(outcome);
  }, [onClose]);

  // Open the step's page, then follow its element while lazy pages load, the window resizes or the page scrolls.
  useEffect(() => {
    if (step.tab) onNavigate(step.tab);
    let frame = 0;
    let scrolled = false;
    const started = performance.now();
    const track = () => {
      if (!scrolled && step.target && performance.now() - started > 120) {
        const el = document.querySelector<HTMLElement>(step.target);
        if (el) {
          scrolled = true;
          const rect = el.getBoundingClientRect();
          if (rect.top < 0 || rect.top > window.innerHeight - 40) el.scrollIntoView({ block: "nearest" });
        }
      }
      setBox(prev => {
        const next = measure(step.target);
        if (prev && next && Math.abs(prev.top - next.top) < 1 && Math.abs(prev.left - next.left) < 1
          && Math.abs(prev.width - next.width) < 1 && Math.abs(prev.height - next.height) < 1) return prev;
        return next;
      });
      frame = window.setTimeout(track, 150);
    };
    track();
    return () => window.clearTimeout(frame);
    // onNavigate changes identity with the URL, and the step list is rebuilt on every render of
    // the app, so only the step's own fields decide when to navigate: depending on the object
    // would open the page again after each navigation and fill the browser history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id, step.tab, step.target]);

  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    setCardPos(placeCard(box, { width: el.offsetWidth, height: el.offsetHeight }));
  }, [box, index]);

  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(last ? "finished" : "skipped");
      } else if (event.key === "ArrowRight" && !last) {
        setIndex(i => i + 1);
      } else if (event.key === "ArrowLeft" && !first) {
        setIndex(i => i - 1);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [close, first, last]);

  const keepFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !card.current) return;
    const items = [...card.current.querySelectorAll<HTMLElement>("button:not([disabled]), [tabindex='-1']")];
    if (!items.length) return;
    const firstItem = items[0];
    const lastItem = items[items.length - 1];
    if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
    else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
  };

  return (
    <div className="walkthrough-layer" data-step={step.id}>
      {box
        ? <div className="walkthrough-ring" aria-hidden="true" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />
        : <div className="walkthrough-scrim" aria-hidden="true" />}
      <div className="walkthrough-blocker" aria-hidden="true" />
      <div
        ref={card}
        className={"walkthrough-card" + (first ? " is-offer" : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby="walkthrough-title"
        aria-describedby="walkthrough-body"
        style={{ width: `min(${CARD_WIDTH}px, calc(100vw - 24px))`, left: cardPos?.left ?? -9999, top: cardPos?.top ?? 0 }}
        onKeyDown={keepFocus}
      >
        <div className="walkthrough-head">
          <span className="walkthrough-count">{first ? t("Tour") : t("{index} of {total}", { index, total: steps.length - 1 })}</span>
          <button type="button" className="walkthrough-close" aria-label={t("Close the tour")} title={t("Close the tour (Esc)")}
            onClick={() => close(last ? "finished" : "skipped")}>×</button>
        </div>
        <h2 id="walkthrough-title" ref={title} tabIndex={-1}>{t(step.title)}</h2>
        <p id="walkthrough-body">{t(step.body)}</p>
        {!first && (
          <div className="walkthrough-dots" aria-hidden="true">
            {steps.slice(1).map((s, i) => <i key={s.id} data-on={i + 1 === index ? "" : undefined} />)}
          </div>
        )}
        <div className="walkthrough-actions">
          {first ? (
            <>
              <Button variant="ghost" onClick={() => close("skipped")}>{t("Skip the tour")}</Button>
              <Button variant="primary" onClick={() => setIndex(1)}>{t("Show me around")}</Button>
            </>
          ) : (
            <>
              {!last && <Button variant="ghost" className="walkthrough-skip" onClick={() => close("skipped")}>{t("Skip")}</Button>}
              <Button variant="secondary" onClick={() => setIndex(i => i - 1)}>{t("Back")}</Button>
              {last
                ? <Button variant="primary" onClick={() => close("finished")}>{t("Finish")}</Button>
                : <Button variant="primary" onClick={() => setIndex(i => i + 1)}>{t("Next")}</Button>}
            </>
          )}
        </div>
        {first && <p className="walkthrough-note">{t("You can take the tour later from Help or with Ctrl+K.")}</p>}
      </div>
    </div>
  );
}
