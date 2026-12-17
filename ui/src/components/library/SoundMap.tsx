import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  errorText,
  fetchSoundMap,
  type SoundMapCluster,
  type SoundMapPoint,
} from "../../api/features";
import { Button } from "../../ui";
import { LoadingStatus } from "../../ui/LoadingStatus";
import { count } from "../../utils/format";
import { indexFolderForFinder } from "../SampleFinder";

const RADIUS = 4;
const HIT = 10;
const PAD = 24;

function clusterName(cluster: SoundMapCluster | undefined): string {
  if (!cluster) return "";
  return cluster.tags.length ? cluster.tags.slice(0, 3).join(", ") : `Group ${cluster.id + 1}`;
}

function cssVar(el: Element, name: string, fallback: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

/**
 * Indexed sounds under a folder laid out so that nearby points sound alike.
 * Groups are named by their descriptor words; choosing a group highlights it,
 * hovering a point names it, and clicking a point selects that sound.
 */
export function SoundMap({ under, selectedPath, onPick }: {
  under: string;
  selectedPath?: string | null;
  onPick: (path: string) => void;
}) {
  const [points, setPoints] = useState<SoundMapPoint[]>([]);
  const [clusters, setClusters] = useState<SoundMapCluster[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [indexing, setIndexing] = useState<string | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [hover, setHover] = useState<SoundMapPoint | null>(null);
  const [size, setSize] = useState({ width: 600, height: 380 });
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSoundMap(under);
      setPoints(data.points);
      setClusters(data.clusters);
      setTotal(data.total);
      setFocus(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [under]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.max(280, Math.round(entry.contentRect.width));
      setSize({ width, height: Math.round(Math.min(520, Math.max(260, width * 0.62))) });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toScreen = useCallback(
    (x: number, y: number) => ({
      left: PAD + ((x + 1) / 2) * (size.width - PAD * 2),
      top: PAD + ((1 - y) / 2) * (size.height - PAD * 2),
    }),
    [size],
  );

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = size.width * dpr;
    el.height = size.height * dpr;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    const surface = cssVar(el, "--bg-panel", "#1e1c19");
    const accent = cssVar(el, "--accent", "#e76624");
    const muted = cssVar(el, "--text-muted", "#9c9c9c");
    const text = cssVar(el, "--text", "#efefef");
    const draw = (p: SoundMapPoint, fill: string, alpha: number, radius = RADIUS) => {
      const { left, top } = toScreen(p.x, p.y);
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(left, top, radius + 2, 0, Math.PI * 2);
      ctx.fillStyle = surface;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(left, top, radius, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    };
    // Background points first, the focused group on top, then the selection.
    for (const p of points) if (focus === null || p.cluster !== focus) draw(p, focus === null ? accent : muted, focus === null ? 0.85 : 0.35);
    if (focus !== null) for (const p of points) if (p.cluster === focus) draw(p, accent, 1);
    const picked = points.find((p) => p.path === selectedPath);
    if (picked) {
      draw(picked, text, 1, RADIUS + 1.5);
    }
    if (hover) draw(hover, text, 1, RADIUS + 1);
    ctx.globalAlpha = 1;
  }, [points, focus, hover, selectedPath, size, toScreen]);

  function nearest(event: React.MouseEvent<HTMLCanvasElement>): SoundMapPoint | null {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let best: SoundMapPoint | null = null;
    let bestDist = HIT * HIT;
    for (const p of points) {
      const { left, top } = toScreen(p.x, p.y);
      const d = (left - x) ** 2 + (top - y) ** 2;
      if (d <= bestDist) {
        best = p;
        bestDist = d;
      }
    }
    return best;
  }

  const byId = useMemo(() => new Map(clusters.map((c) => [c.id, c])), [clusters]);

  async function indexHere() {
    setError(null);
    try {
      await indexFolderForFinder(under, setIndexing);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIndexing(null);
    }
  }

  if (loading) return <LoadingStatus>Laying out sounds…</LoadingStatus>;

  return (
    <section className="sound-map" aria-label="Sound map">
      <p className="count-muted sound-map-intro">
        {points.length
          ? `${count(total, "indexed sound")} below this folder. Nearby points sound alike; choose a group to highlight it, click a point to select it.`
          : "No indexed sounds below this folder yet. Index it to see a map of how the sounds relate."}
        {points.length > 0 && points.length < total ? ` Showing ${points.length}.` : ""}
      </p>
      {error && <p className="error">{error}</p>}
      {indexing && <p className="count-muted" role="status">{indexing}</p>}
      {!points.length ? (
        <Button size="sm" disabled={!under || !!indexing} onClick={() => void indexHere()}>
          {indexing ? "Indexing…" : "Index this folder"}
        </Button>
      ) : (
        <>
          <div className="sound-map-groups" role="group" aria-label="Sound groups">
            {clusters.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={focus === c.id}
                onClick={() => setFocus(focus === c.id ? null : c.id)}
              >
                {clusterName(c)} <span className="count-muted">{c.size}</span>
              </button>
            ))}
          </div>
          <div className="sound-map-plot" ref={wrap} style={{ height: size.height }}>
            <canvas
              ref={canvas}
              style={{ width: size.width, height: size.height }}
              aria-hidden="true"
              onMouseMove={(e) => setHover(nearest(e))}
              onMouseLeave={() => setHover(null)}
              onClick={(e) => {
                const p = nearest(e);
                if (p) onPick(p.path);
              }}
              className={hover ? "is-pointing" : undefined}
            />
            {clusters.map((c) => {
              const at = toScreen(c.x, c.y);
              // Keep labels inside the plot: about 70 px each side, room above the point.
              const left = Math.min(Math.max(at.left, 70), size.width - 70);
              const top = Math.max(at.top, 30);
              return (
                <span
                  key={c.id}
                  className={`sound-map-label${focus === c.id ? " is-focus" : ""}`}
                  style={{ left, top }}
                  aria-hidden="true"
                >
                  {clusterName(c)}
                </span>
              );
            })}
            {hover && (
              <div
                className={`sound-map-tip${toScreen(hover.x, hover.y).left > size.width - 200 ? " to-left" : ""}`}
                role="tooltip"
                style={{ ...toScreen(hover.x, hover.y) }}
              >
                <strong>{hover.name}</strong>
                <span>{clusterName(byId.get(hover.cluster))}</span>
                {hover.duration_s != null && <span>{hover.duration_s.toFixed(2)} s</span>}
              </div>
            )}
          </div>
          <details className="sound-map-table">
            <summary>Show as a list</summary>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Sound</th>
                  <th>Group</th>
                  <th>Length</th>
                </tr>
              </thead>
              <tbody>
                {points
                  .filter((p) => focus === null || p.cluster === focus)
                  .map((p) => (
                    <tr key={p.path}>
                      <td>
                        <button type="button" className="linkish-btn" title={p.path} onClick={() => onPick(p.path)}>
                          {p.name}
                        </button>
                      </td>
                      <td>{clusterName(byId.get(p.cluster))}</td>
                      <td>{p.duration_s != null ? `${p.duration_s.toFixed(2)} s` : "—"}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
