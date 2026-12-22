import { useEffect, useRef, type DependencyList } from "react";

/**
 * Run `tick` now and then every `intervalMs` while the component is mounted.
 *
 * Polling stops while the tab is hidden and runs once as soon as it is shown
 * again, so background tabs do not keep asking the API. Pass `null` as the
 * interval to switch polling off. When a value in `deps` changes, `tick` runs
 * again at once and the interval restarts. `tick` itself may change on every
 * render without restarting anything.
 */
export function usePolling(tick: () => void, intervalMs: number | null, deps: DependencyList = []): void {
  const latest = useRef(tick);
  latest.current = tick;

  useEffect(() => {
    if (intervalMs == null) return undefined;
    let timer: number | undefined;
    const run = () => latest.current();
    const start = () => {
      if (timer !== undefined) return;
      run();
      timer = window.setInterval(run, intervalMs);
    };
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);
}
