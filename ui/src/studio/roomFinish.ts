import { findGearSkin, type GearGrain, type GearPiece, type GearSkins } from "../themes/gear";

/**
 * The 3D rooms' version of the gear skins. A skin is written as CSS, so each finish below picks
 * the solid colours out of its skin and pairs every surface with lettering that stays readable
 * on it. The larger parts also get a surface: the skin's gradient and the grain of its material,
 * which roomTexture.ts paints. A piece with no skin is left out, and its mesh keeps the room's
 * own look.
 */
export type Surface = {
  /** Colours from the top of the part to the bottom (from the centre outwards on a burst or disc). */
  stops: string[];
  /** How the stops run. A cap is a fader cap with a line across it; a disc is seen from above. */
  shape: "down" | "burst" | "cap" | "cap-across" | "disc";
  grain?: GearGrain;
  /** The line on a cap, or the dots and grooves of a disc. */
  line?: string;
};
export type SurfacePart = "console" | "consoleCap" | "rack" | "rackBody" | "cheek" | "browser"
  | "deck" | "platter" | "rim" | "label" | "mixer" | "mixerTrim" | "mixerCap";

export type RoomFinish = {
  /** Changes whenever any colour would, so meshes know when to rebuild. */
  id: string;
  /** Gradients and textures for the parts that have them; the rest are one flat colour. */
  surfaces: Partial<Record<SurfacePart, Surface>>;
  console?: {
    name: string; surface: string; text: string; edge: string; cap: string; key: string; keyText: string;
    accent: string; accentText: string; well: string; wellText: string; slot: string;
  };
  rack?: { body: string; face: string; text: string; well: string; wellText: string; key: string; keyText: string; pilot: string };
  keys?: { white: string; whiteText: string; black: string; blackText: string; cheek: string };
  meter?: { low: string; well: string };
  browser?: { body: string; screen: string; screenText: string; key: string; keyText: string; lamp: string };
  deck?: {
    plate: string; text: string; platter: string; rim: string; label: string; key: string; keyText: string;
    play: string; playText: string; cue: string; cueText: string;
  };
  mixer?: { plate: string; text: string; trim: string; cap: string; key: string; keyText: string; slot: string };
  pads?: { colors: [string, string, string, string]; text: [string, string, string, string] };
};

const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/gi;

/** The nth solid colour written in a CSS value, as #rrggbb. */
export function solid(value: string | undefined, index = 0, fallback = "#202428"): string {
  const found = value?.match(HEX)?.[index];
  if (!found) return fallback;
  const digits = found.slice(1);
  const full = digits.length <= 4 ? [...digits.slice(0, 3)].map((digit) => digit + digit).join("") : digits.slice(0, 6);
  return "#" + full.toLowerCase();
}

/** Every solid colour written in a CSS value, in order. */
export const solids = (value: string | undefined) => (value?.match(HEX) ?? []).map((_, index) => solid(value, index));

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

export function mix(from: string, to: string, amount: number): string {
  const a = channels(from);
  const b = channels(to);
  return "#" + a.map((value, i) => Math.round(value + (b[i] - value) * amount).toString(16).padStart(2, "0")).join("");
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((value) => {
    const unit = value / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** Every colour a finish uses, so the room can tell skinned parts from its own. */
export function finishColors(finish: RoomFinish): Set<string> {
  const found = new Set<string>();
  for (const part of Object.values(finish)) {
    if (typeof part !== "object") continue;
    for (const value of Object.values(part).flat()) if (typeof value === "string" && value.startsWith("#")) found.add(value);
  }
  return found;
}

const INK = "#14171a";
const PAPER = "#f4f5f0";

/** The preferred lettering colour if it reads on the surface, else dark or light ink. */
export function readableOn(surface: string, preferred?: string): string {
  if (preferred && contrast(preferred, surface) >= 4.5) return preferred;
  return contrast(INK, surface) >= contrast(PAPER, surface) ? INK : PAPER;
}

/**
 * A key face and its lettering. Mid-tone colours take neither dark nor light lettering well, so
 * such a face is deepened until light lettering reads.
 */
export function keyFace(color: string, preferred?: string): [face: string, text: string] {
  let face = color;
  for (let step = 0; step < 12 && contrast(readableOn(face, preferred), face) < 4.5; step++) face = mix(face, "#000000", 0.08);
  return [face, readableOn(face, preferred)];
}

/**
 * A surface's colours and the lettering for it. The lettering is chosen for the first colour;
 * any other colour it would not read on is moved away from it until it does.
 */
export function legible(stops: string[], preferred?: string): [stops: string[], text: string] {
  const text = readableOn(stops[0], preferred);
  const away = luminance(text) > 0.5 ? "#000000" : "#ffffff";
  return [stops.map((stop) => {
    for (let step = 0; step < 24 && contrast(text, stop) < 4.5; step++) stop = mix(stop, away, 0.08);
    return stop;
  }), text];
}

/** A one-colour part still gets a little shading down its face. */
const shaded = (stops: string[]) => stops.length > 1 ? stops : [stops[0], mix(stops[0], "#000000", 0.14)];

/** The surface of a part people read lettering on: the skin's gradient, kept readable. */
function lettered(value: string | undefined, preferred: string | undefined, grain: GearGrain = "speckle") {
  const [stops, text] = legible(shaded(solids(value).length ? solids(value) : [solid(value)]), preferred);
  const surface: Surface = { stops, shape: value?.startsWith("radial-gradient") ? "burst" : "down", grain };
  return { color: stops[0], text, surface };
}

/** A fader cap: its gradient with the line the skin draws across it. */
function capSurface(value: string | undefined, shape: "cap" | "cap-across"): Surface | undefined {
  const [top, mid, line, , low] = solids(value);
  return low ? { stops: [top, mid, low], shape, line } : undefined;
}

function percent(value: string | undefined, fallback: number) {
  const number = parseFloat(value ?? "");
  return Number.isFinite(number) ? number / 100 : fallback;
}

export function roomFinish(gear: GearSkins): RoomFinish {
  const skin = (piece: GearPiece) => findGearSkin(piece, gear[piece]);
  const finish: RoomFinish = { id: Object.entries(gear).map(([piece, id]) => `${piece}:${id}`).sort().join(","), surfaces: {} };
  const { surfaces } = finish;

  const desk = skin("console");
  if (desk) {
    const { vars } = desk;
    const { color: surface, text, surface: panel } = lettered(vars.panel, solid(vars.text), desk.grain?.panel);
    surfaces.console = panel;
    surfaces.consoleCap = capSurface(vars.cap, "cap");
    const [key, keyText] = keyFace(solid(vars.button), solid(vars["button-text"]));
    const [accent, accentText] = keyFace(solid(vars.knob));
    const well = solid(vars.slot);
    finish.console = {
      name: desk.name, surface, text, edge: solid(vars.edge),
      cap: solid(vars.cap, 1), key, keyText, accent, accentText, well, wellText: readableOn(well, "#e3f6ed"), slot: well,
    };
  }

  const rack = skin("rack");
  if (rack) {
    const { vars } = rack;
    const { color: face, text, surface } = lettered(vars.face, solid(vars.text), rack.grain?.face);
    surfaces.rack = surface;
    // The cabinet is covered rather than painted where the skin says so (tweed, textured vinyl).
    if (rack.grain?.edge) surfaces.rackBody = { stops: [solid(vars.edge)], shape: "down", grain: rack.grain.edge };
    const well = solid(vars.well);
    const [key, keyText] = keyFace(solid(vars.knob));
    finish.rack = {
      body: solid(vars.edge), face, text, well, wellText: readableOn(well, text), key, keyText,
      pilot: solid(vars.pilot),
    };
  }

  const keys = skin("keys");
  if (keys) {
    const white = solid(keys.vars.white);
    const black = solid(keys.vars.black);
    surfaces.cheek = { stops: shaded([solid(keys.vars.cheek)]), shape: "down", grain: keys.grain?.cheek ?? "speckle" };
    finish.keys = {
      white, whiteText: readableOn(white, solid(keys.vars["white-text"])),
      black, blackText: readableOn(black, solid(keys.vars["black-text"])), cheek: solid(keys.vars.cheek),
    };
  }

  const meter = skin("meter");
  if (meter) finish.meter = { low: solid(meter.vars.low), well: solid(meter.vars.well) };

  const browser = skin("browser");
  if (browser) {
    const { vars } = browser;
    const screen = solid(vars.screen);
    const [key, keyText] = keyFace(solid(vars.button), solid(vars["button-text"]));
    const body = lettered(vars.body, solid(vars.text), browser.grain?.body);
    surfaces.browser = body.surface;
    finish.browser = {
      body: body.color, screen, screenText: readableOn(screen, solid(vars["screen-text"])),
      key, keyText, lamp: solid(vars.lamp),
    };
  }

  const deck = skin("deck");
  if (deck) {
    const { vars } = deck;
    const { color: plate, text, surface } = lettered(vars.plate, solid(vars.text), deck.grain?.plate);
    surfaces.deck = surface;
    const platter = solid(vars.platter), rim = solid(vars.rim), label = solid(vars.label);
    const marks = (color: string) => mix(color, readableOn(color), 0.55);
    if (deck.grain?.platter) surfaces.platter = { stops: [platter], shape: "disc", grain: deck.grain.platter, line: marks(platter) };
    if (deck.grain?.rim) surfaces.rim = { stops: [rim], shape: "disc", grain: deck.grain.rim, line: marks(rim) };
    surfaces.label = { stops: [mix(label, "#ffffff", 0.12), label, mix(label, "#000000", 0.2)], shape: "disc", line: marks(label) };
    const [key, keyText] = keyFace(solid(vars.button), solid(vars.text));
    // Play and cue are lettering colours in the app; in the room they are the keys themselves.
    const [play, playText] = keyFace(solid(vars.play));
    const [cue, cueText] = keyFace(solid(vars.cue));
    finish.deck = {
      plate, text, platter, rim, label, key, keyText, play, playText, cue, cueText,
    };
  }

  const mixer = skin("mixer");
  if (mixer) {
    const { vars } = mixer;
    const { color: plate, text, surface } = lettered(vars.plate, solid(vars.text), mixer.grain?.plate);
    surfaces.mixer = surface;
    if (mixer.grain?.trim) surfaces.mixerTrim = { stops: shaded([solid(vars.trim)]), shape: "down", grain: mixer.grain.trim };
    // The crossfader cap wears the skin's line colour so it stands out from the plate, lined in the cap's own.
    const cap = solid(vars["cross-cap"], 2);
    surfaces.mixerCap = { stops: [mix(cap, "#ffffff", 0.1), cap, mix(cap, "#000000", 0.22)], shape: "cap-across", line: solid(vars["cross-cap"], 1) };
    const [key, keyText] = keyFace(solid(vars.button), solid(vars.text));
    finish.mixer = {
      plate, text, trim: solid(vars.trim), cap,
      key, keyText, slot: "#0a0b0d",
    };
  }

  const pads = skin("pads");
  if (pads) {
    // Unlit pads show part of their colour over a dark body, as they do in DJ mode.
    const fill = Math.max(0.35, percent(pads.vars["off-fill"], 0.35));
    const faces = ["c1", "c2", "c3", "c4"].map((slot) => keyFace(mix("#18191b", solid(pads.vars[slot]), fill)));
    finish.pads = {
      colors: faces.map(([face]) => face) as [string, string, string, string],
      text: faces.map(([, text]) => text) as [string, string, string, string],
    };
  }
  return finish;
}
