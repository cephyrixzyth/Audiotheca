import type { GearGrain } from "../themes/gear";
import type { Surface } from "./roomFinish";

/** The part of a 2D canvas the painter draws with, so it can be checked without a browser. */
export type Brush = Pick<CanvasRenderingContext2D,
  "fillStyle" | "strokeStyle" | "lineWidth" | "globalAlpha" | "fillRect" | "beginPath" | "moveTo" | "lineTo" | "arc"
  | "stroke" | "fill" | "createLinearGradient" | "createRadialGradient">;

/** Texture size in pixels. Parts are at most two metres across and seen from about one. */
export const SURFACE_SIZE = 512;

/** The same marks every time, so a skin looks the same on each visit and in each screenshot. */
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LIGHT = "#ffffff";
const DARK = "#000000";

function base(brush: Brush, size: number, { stops, shape }: Surface) {
  const centre = size / 2;
  const gradient = shape === "burst" ? brush.createRadialGradient(centre, size * 0.1, 0, centre, size * 0.1, size * 0.95)
    : shape === "disc" ? brush.createRadialGradient(centre, centre, 0, centre, centre, centre)
    : shape === "cap-across" ? brush.createLinearGradient(0, 0, size, 0)
    : brush.createLinearGradient(0, 0, 0, size);
  stops.forEach((stop, index) => gradient.addColorStop(stops.length > 1 ? index / (stops.length - 1) : 0, stop));
  brush.globalAlpha = 1;
  brush.fillStyle = gradient;
  brush.fillRect(0, 0, size, size);
}

const GRAINS: Record<GearGrain, (brush: Brush, size: number, random: () => number, line: string) => void> = {
  // Paint: a fine tooth that keeps a large flat panel from looking like a cut-out.
  speckle(brush, size, random) {
    for (let i = 0; i < 5200; i++) {
      brush.globalAlpha = 0.025 + random() * 0.04;
      brush.fillStyle = random() < 0.5 ? LIGHT : DARK;
      brush.fillRect(random() * size, random() * size, 1 + random(), 1 + random());
    }
  },
  // Brushed metal: long hairlines along the part.
  brushed(brush, size, random) {
    for (let i = 0; i < 1500; i++) {
      brush.globalAlpha = 0.03 + random() * 0.07;
      brush.fillStyle = random() < 0.55 ? LIGHT : DARK;
      const length = size * (0.15 + random() * 0.85);
      brush.fillRect(random() * size - length / 2, random() * size, length, 1);
    }
  },
  // Hammered enamel: soft dimples, lit from above.
  hammered(brush, size, random) {
    for (let i = 0; i < 620; i++) {
      const x = random() * size, y = random() * size, radius = 5 + random() * 11;
      const dimple = brush.createRadialGradient(x, y - radius * 0.3, 0, x, y, radius);
      dimple.addColorStop(0, "rgb(255 255 255 / 0.5)");
      dimple.addColorStop(0.5, "rgb(255 255 255 / 0)");
      dimple.addColorStop(0.78, "rgb(0 0 0 / 0.22)");
      dimple.addColorStop(1, "rgb(0 0 0 / 0)");
      brush.globalAlpha = 0.1 + random() * 0.1;
      brush.fillStyle = dimple;
      brush.beginPath();
      brush.arc(x, y, radius, 0, Math.PI * 2);
      brush.fill();
    }
  },
  // Wood: grain lines that wander along the part, a few of them heavy.
  wood(brush, size, random) {
    for (let i = 0; i < 110; i++) {
      const y = random() * size, wave = 2 + random() * 9, pace = 0.004 + random() * 0.012, phase = random() * 6.3;
      brush.globalAlpha = 0.06 + random() * (i % 9 ? 0.12 : 0.26);
      brush.strokeStyle = random() < 0.8 ? DARK : LIGHT;
      brush.lineWidth = 0.6 + random() * (i % 9 ? 1.6 : 3.4);
      brush.beginPath();
      for (let x = -8; x <= size + 8; x += 8) {
        const at = y + Math.sin(x * pace + phase) * wave;
        if (x < 0) brush.moveTo(x, at);
        else brush.lineTo(x, at);
      }
      brush.stroke();
    }
  },
  // Tweed: a diagonal weave of dark and light threads.
  tweed(brush, size, random) {
    brush.lineWidth = 2.2;
    for (let offset = -size; offset < size * 2; offset += 7) {
      for (const [slope, color, alpha] of [[1, DARK, 0.2], [-1, LIGHT, 0.16]] as const) {
        brush.globalAlpha = alpha + random() * 0.08;
        brush.strokeStyle = color;
        brush.beginPath();
        brush.moveTo(offset + (slope > 0 ? 0 : 3), slope > 0 ? 0 : size);
        brush.lineTo(offset + (slope > 0 ? 0 : 3) + size, slope > 0 ? size : 0);
        brush.stroke();
      }
    }
  },
  // Textured vinyl covering: small raised pebbles.
  pebble(brush, size, random) {
    for (let i = 0; i < 5200; i++) {
      const x = random() * size, y = random() * size, radius = 1.4 + random() * 2.2;
      for (const [shift, color] of [[-0.7, LIGHT], [0.7, DARK]] as const) {
        brush.globalAlpha = 0.07 + random() * 0.09;
        brush.fillStyle = color;
        brush.beginPath();
        brush.arc(x + shift, y + shift, radius, 0, Math.PI * 2);
        brush.fill();
      }
    }
  },
  // Gloss and glass: no tooth, only a soft reflection across the upper half.
  gloss(brush, size) {
    const sheen = brush.createLinearGradient(0, 0, size * 0.7, size);
    sheen.addColorStop(0, "rgb(255 255 255 / 0)");
    sheen.addColorStop(0.22, "rgb(255 255 255 / 0.2)");
    sheen.addColorStop(0.36, "rgb(255 255 255 / 0.04)");
    sheen.addColorStop(0.6, "rgb(255 255 255 / 0)");
    sheen.addColorStop(1, "rgb(0 0 0 / 0.3)");
    brush.globalAlpha = 1;
    brush.fillStyle = sheen;
    brush.fillRect(0, 0, size, size);
  },
  // A record or platter mat from above: fine grooves with wider gaps between bands.
  grooves(brush, size, random, line) {
    const centre = size / 2;
    for (let radius = size * 0.16; radius < centre; radius += 3) {
      const gap = Math.round(radius) % 57 < 4;
      brush.globalAlpha = gap ? 0.6 : 0.22 + random() * 0.3;
      brush.strokeStyle = gap ? DARK : line;
      brush.lineWidth = gap ? 2.4 : 1;
      brush.beginPath();
      brush.arc(centre, centre, radius, 0, Math.PI * 2);
      brush.stroke();
    }
  },
  // The strobe dots round the edge of a platter.
  strobe(brush, size, _random, line) {
    const centre = size / 2;
    brush.globalAlpha = 0.85;
    brush.fillStyle = line;
    for (let dot = 0; dot < 96; dot++) {
      const angle = dot / 96 * Math.PI * 2;
      brush.beginPath();
      brush.arc(centre + Math.cos(angle) * size * 0.481, centre + Math.sin(angle) * size * 0.481, size * 0.0085, 0, Math.PI * 2);
      brush.fill();
    }
  },
};

/** Paints a surface: its gradient, then the grain of its material, then any line or centre mark. */
export function paintSurface(brush: Brush, surface: Surface, size = SURFACE_SIZE) {
  base(brush, size, surface);
  const line = surface.line ?? DARK;
  if (surface.grain) GRAINS[surface.grain](brush, size, dice(surface.stops.join("").length * 7919 + surface.grain.length), line);
  brush.globalAlpha = 1;
  if (surface.shape === "cap" || surface.shape === "cap-across") {
    // The line sits in a shallow groove across the middle of the cap.
    brush.fillStyle = line;
    if (surface.shape === "cap") brush.fillRect(0, size * 0.45, size, size * 0.1);
    else brush.fillRect(size * 0.45, 0, size * 0.1, size);
  } else if (surface.shape === "disc" && !surface.grain) {
    // A record label: a ring near its edge and the spindle in the middle.
    brush.strokeStyle = brush.fillStyle = line;
    brush.lineWidth = size * 0.012;
    brush.beginPath();
    brush.arc(size / 2, size / 2, size * 0.42, 0, Math.PI * 2);
    brush.stroke();
    brush.beginPath();
    brush.arc(size / 2, size / 2, size * 0.045, 0, Math.PI * 2);
    brush.fill();
  }
}
