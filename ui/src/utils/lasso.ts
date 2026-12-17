export type Pt = { x: number; y: number };

/** True when a point lies inside a closed polygon (even-odd rule). */
export function insidePolygon(p: Pt, polygon: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** How far a drag has travelled, to tell a click from a lasso. */
export function pathSpan(path: readonly Pt[]): number {
  if (path.length < 2) return 0;
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}
