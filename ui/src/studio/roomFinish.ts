import { findGearSkin, type GearPiece, type GearSkins } from "../themes/gear";

/**
 * The 3D rooms' version of the gear skins. A skin is written as CSS (gradients, textures), and a
 * mesh needs one flat colour per part, so each finish below picks the solid colours out of its
 * skin and pairs every surface with lettering that stays readable on it. A piece with no skin
 * is left out, and its mesh keeps the room's own look.
 */
export type RoomFinish = {
  /** Changes whenever any colour would, so meshes know when to rebuild. */
  id: string;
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

function percent(value: string | undefined, fallback: number) {
  const number = parseFloat(value ?? "");
  return Number.isFinite(number) ? number / 100 : fallback;
}

export function roomFinish(gear: GearSkins): RoomFinish {
  const skin = (piece: GearPiece) => findGearSkin(piece, gear[piece]);
  const finish: RoomFinish = { id: Object.entries(gear).map(([piece, id]) => `${piece}:${id}`).sort().join(",") };

  const desk = skin("console");
  if (desk) {
    const { vars } = desk;
    const surface = solid(vars.panel);
    const [key, keyText] = keyFace(solid(vars.button), solid(vars["button-text"]));
    const [accent, accentText] = keyFace(solid(vars.knob));
    const well = solid(vars.slot);
    finish.console = {
      name: desk.name, surface, text: readableOn(surface, solid(vars.text)), edge: solid(vars.edge),
      cap: solid(vars.cap, 1), key, keyText, accent, accentText, well, wellText: readableOn(well, "#e3f6ed"), slot: well,
    };
  }

  const rack = skin("rack");
  if (rack) {
    const { vars } = rack;
    const face = solid(vars.face);
    const well = solid(vars.well);
    const [key, keyText] = keyFace(solid(vars.knob));
    const text = readableOn(face, solid(vars.text));
    finish.rack = {
      body: solid(vars.edge), face, text, well, wellText: readableOn(well, text), key, keyText,
      pilot: solid(vars.pilot),
    };
  }

  const keys = skin("keys");
  if (keys) {
    const white = solid(keys.vars.white);
    const black = solid(keys.vars.black);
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
    finish.browser = {
      body: solid(vars.body), screen, screenText: readableOn(screen, solid(vars["screen-text"])),
      key, keyText, lamp: solid(vars.lamp),
    };
  }

  const deck = skin("deck");
  if (deck) {
    const { vars } = deck;
    const plate = solid(vars.plate);
    const [key, keyText] = keyFace(solid(vars.button), solid(vars.text));
    // Play and cue are lettering colours in the app; in the room they are the keys themselves.
    const [play, playText] = keyFace(solid(vars.play));
    const [cue, cueText] = keyFace(solid(vars.cue));
    finish.deck = {
      plate, text: readableOn(plate, solid(vars.text)), platter: solid(vars.platter), rim: solid(vars.rim),
      label: solid(vars.label), key, keyText, play, playText, cue, cueText,
    };
  }

  const mixer = skin("mixer");
  if (mixer) {
    const { vars } = mixer;
    const plate = solid(vars.plate);
    const [key, keyText] = keyFace(solid(vars.button), solid(vars.text));
    finish.mixer = {
      plate, text: readableOn(plate, solid(vars.text)), trim: solid(vars.trim), cap: solid(vars["cross-cap"], 2),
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
