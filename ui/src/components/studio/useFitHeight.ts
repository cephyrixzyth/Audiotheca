import { useLayoutEffect, useState } from "react";

/** Space kept free under a fitted element for its dock panel's padding, resize handle and border. */
const BOTTOM_GAP = 32;

/**
 * Height that lets `el` reach the bottom of the window from where it sits when the page is
 * scrolled to the top. When the controls above it leave less than `floor` of the window (a
 * short window, or setup panels open), it takes `floor` of the window height instead, so
 * scrolling the page once brings the whole panel into view.
 * Follows window resizes and layout changes above the element (folding panels, opening setup).
 */
export function fitHeight(el: HTMLElement, floor: number, min: number) {
  const top = el.getBoundingClientRect().top + window.scrollY;
  const view = window.innerHeight;
  const room = view - top - BOTTOM_GAP;
  const fallback = Math.min(view * floor, view - 64);
  return Math.round(Math.max(min, room >= view * floor * 0.66 ? room : fallback));
}

export function useFitHeight(el: HTMLElement | null, { floor = 0.6, min = 240, enabled = true } = {}) {
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    if (!el || !enabled) {
      setHeight(undefined);
      return;
    }
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // A hidden workspace (another tab) has no layout; keep the last good size.
        if (!el.isConnected || !el.offsetParent) return;
        setHeight(fitHeight(el, floor, min));
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    // Anything above the element changing size moves it, so watch the Studio root too.
    observer.observe(el.closest(".spatial-studio, .studio-workspace") ?? document.body);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [el, floor, min, enabled]);
  return height;
}
