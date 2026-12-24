/**
 * Gear skins: per-piece looks for the hardware-like parts of the app (mixer strips, DJ decks,
 * DJ mixer, keys, pads, effects rack, meters, instrument browser). The 3D rooms read the same
 * skins through studio/roomFinish.ts. Each skin is a set of CSS values that
 * gearSkins.css reads through `--g-<piece>-<key>` variables, switched on by a
 * `data-gear-<piece>` attribute on the root element. Names are homages to places and eras,
 * never brand or model names.
 */

export const GEAR_PIECES = ["console", "deck", "mixer", "keys", "pads", "rack", "meter", "browser"] as const;
export type GearPiece = (typeof GEAR_PIECES)[number];

/** A theme's (or the user's) skin choice per piece. */
export type GearSkins = Partial<Record<GearPiece, string>>;

/** What the user picked for a piece: follow the theme, the plain look, or a skin id. */
export type GearChoice = "theme" | "plain" | string;
export type GearOverrides = Partial<Record<GearPiece, GearChoice>>;

/** What a part is made of, for the 3D rooms: the texture painted over its colour. */
export type GearGrain = "speckle" | "brushed" | "hammered" | "wood" | "tweed" | "pebble" | "gloss" | "grooves" | "strobe";

export interface GearSkin {
  id: string;
  name: string;
  /** One line on the look, shown in the picker. */
  description: string;
  vars: Record<string, string>;
  /** The material of a part in the 3D rooms, by the var that colours it. Unlisted parts are painted. */
  grain?: Record<string, GearGrain>;
}

export const GEAR_PIECE_LABELS: Record<GearPiece, { label: string; hint: string }> = {
  console: { label: "Mixing console", hint: "Studio mixer strips, faders and buttons" },
  deck: { label: "Turntable decks", hint: "DJ deck plates, platters, play and cue" },
  mixer: { label: "DJ mixer", hint: "DJ mixer plate, knobs and faders" },
  keys: { label: "Keys", hint: "Piano roll keyboard" },
  pads: { label: "Pads", hint: "DJ hot cue pads" },
  rack: { label: "Effects rack", hint: "Insert slots and effect editor faceplates" },
  meter: { label: "Meters", hint: "Mixer and DJ level meters" },
  browser: { label: "Instrument browser", hint: "Instrument search, preset list and readout" },
};

const capV = (top: string, mid: string, line: string, low: string) =>
  `linear-gradient(to bottom, ${top}, ${mid} 44%, ${line} 46% 54%, ${mid} 56%, ${low})`;
const capH = (top: string, mid: string, line: string, low: string) =>
  `linear-gradient(to right, ${top}, ${mid} 44%, ${line} 46% 54%, ${mid} 56%, ${low})`;
const knobCap = (light: string, dark: string) =>
  `radial-gradient(circle at 35% 30%, ${light}, ${dark} 72%)`;

export const GEAR_CATALOG: Record<GearPiece, GearSkin[]> = {
  console: [
    {
      id: "oxford-e", name: "Oxford E",
      description: "Dark blue-grey strips, white caps with a black line, red-capped controls.",
      vars: {
        panel: "linear-gradient(180deg, #4a4f57, #3b4048)", "panel-master": "linear-gradient(180deg, #353940, #2a2e33)",
        edge: "#23262b", text: "#f1f1ec", muted: "#c4c7cb", well: "#24272c",
        button: "#5a6069", "button-text": "#f5f5f0", cap: capV("#f4f4ef", "#d9d9d2", "#111", "#bdbdb5"),
        slot: "#0b0c0e", knob: "#d8382f",
      },
    },
    {
      id: "oxford-g", name: "Oxford G",
      description: "The later, lighter grey desk with blue-capped controls.",
      vars: {
        panel: "linear-gradient(180deg, #969ba2, #858a92)", "panel-master": "linear-gradient(180deg, #7c8189, #6d727a)",
        edge: "#55595f", text: "#0f1114", muted: "#25292e", well: "#b4b8bd",
        button: "#c3c7cc", "button-text": "#0f1114", cap: capV("#fafaf5", "#e2e2dc", "#1b1b1b", "#c6c6bf"),
        slot: "#111", knob: "#2e6fd0",
      },
    },
    {
      id: "melbourn-80", name: "Melbourn 80",
      description: "Seventies blue-grey paint, grey caps and red marbled knobs.",
      vars: {
        panel: "linear-gradient(180deg, #52667a, #475b6e)", "panel-master": "linear-gradient(180deg, #44576a, #3a4c5e)",
        edge: "#3a4a57", text: "#f4efe2", muted: "#e1e6ea", well: "#3c4e5c",
        button: "#8a8f93", "button-text": "#101010", cap: capV("#b4b8bb", "#7d8285", "#e8e4da", "#5d6164"),
        slot: "#1a2128", knob: "#b5302a",
      },
    },
    {
      id: "long-island", name: "Long Island Discrete",
      description: "Compact black faceplates with small blue and white controls.",
      vars: {
        panel: "linear-gradient(180deg, #1d1f22, #141618)", "panel-master": "linear-gradient(180deg, #24272b, #1a1c1f)",
        edge: "#33373c", text: "#f2f2f2", muted: "#b6bec8", well: "#0a0b0c",
        button: "#2b2f35", "button-text": "#e9eef4", cap: capV("#2a2a2a", "#111", "#f2f2f2", "#000"),
        slot: "#000", knob: "#3a7bd5",
      },
    },
    {
      id: "hamamatsu-digital", name: "Hamamatsu Digital",
      description: "Silver digital desk with black caps and cyan details.",
      vars: {
        panel: "linear-gradient(180deg, #d3d7db, #c1c6cb)", "panel-master": "linear-gradient(180deg, #c4c9ce, #b2b8be)",
        edge: "#8d9399", text: "#15181b", muted: "#363c42", well: "#e6e9ec",
        button: "#2a2d31", "button-text": "#f1f3f4", cap: capV("#3a3d41", "#1b1d20", "#f4f4f4", "#0c0d0e"),
        slot: "#2a2d31", knob: "#1f8fbf",
      },
      grain: { panel: "brushed" },
    },
    {
      id: "shinagawa-broadcast", name: "Shinagawa Broadcast",
      description: "Putty broadcast desk with square keys and amber on-air lines.",
      vars: {
        panel: "linear-gradient(180deg, #ddd8cb, #cfc9ba)", "panel-master": "linear-gradient(180deg, #cdc7b7, #bfb8a6)",
        edge: "#9e9786", text: "#1d1b17", muted: "#433f36", well: "#f0ece2",
        button: "#f6f3eb", "button-text": "#1d1b17", cap: capV("#4d4d4d", "#2a2a2a", "#f39a2b", "#151515"),
        slot: "#3b3832", knob: "#c96a12",
      },
    },
  ],
  deck: [
    {
      id: "kadoma-silver", name: "Kadoma Silver",
      description: "Brushed silver plate, black mat, strobe dots and a green pitch light.",
      vars: {
        plate: "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.07) 0 1px, transparent 1px 3px), linear-gradient(160deg, #cdd0d2, #aeb2b6 45%, #c8cbce)", edge: "#7f8489", text: "#121416", muted: "#30353a",
        button: "#e6e8ea", platter: "#26282b", rim: "#dfe2e5", label: "#d8d2c4", "label-text": "#111",
        play: "#a32720", cue: "#8a5600", cap: capV("#f0f0f0", "#bfc2c5", "#1b1b1b", "#9da1a5"), led: "#2fbf5a",
      },
      grain: { plate: "brushed", platter: "grooves", rim: "strobe" },
    },
    {
      id: "kadoma-black", name: "Kadoma Black",
      description: "Matte black plate, silver strobe dots and a red-lit start button.",
      vars: {
        plate: "linear-gradient(160deg, #2c2e31, #1d1f22 50%, #2a2c2f)", edge: "#45494e", text: "#eef0f1", muted: "#b9bec3",
        button: "#33363a", platter: "#121314", rim: "#c3c7cb", label: "#c8c2b4", "label-text": "#111",
        play: "#ff8279", cue: "#f0b04a", cap: capV("#55585c", "#2d2f32", "#f2f2f2", "#1a1b1d"), led: "#4ee27a",
      },
      grain: { platter: "grooves", rim: "strobe" },
    },
    {
      id: "club-jog", name: "Club Jog",
      description: "Gloss black club player with a lit jog ring, orange cue and green play.",
      vars: {
        plate: "linear-gradient(180deg, #1a1b1e, #0f1012)", edge: "#2f3237", text: "#f2f4f7", muted: "#aeb7c1",
        button: "#25282d", platter: "#1c1f23", rim: "#8fd3ff", label: "#0d1a24", "label-text": "#8fd3ff",
        play: "#55e07f", cue: "#ffa640", cap: capV("#3a3d41", "#1b1d20", "#f4f4f4", "#0c0d0e"), led: "#8fd3ff",
      },
      grain: { plate: "gloss", platter: "grooves" },
    },
    {
      id: "broadcast-idler", name: "Broadcast Idler",
      description: "Cream hammertone radio deck with a heavy cast platter and chrome caps.",
      vars: {
        plate: "linear-gradient(160deg, #dcd4bf, #c9c0a8)", edge: "#8e8571", text: "#1f1b14", muted: "#433d30",
        button: "#efe8d6", platter: "#5d5a55", rim: "#ece5d2", label: "#9a2f24", "label-text": "#f4ecd8",
        play: "#24692f", cue: "#8a520c", cap: capV("#fafafa", "#c9c9c9", "#7a1e17", "#a5a5a5"), led: "#d8402f",
      },
      grain: { plate: "hammered", platter: "grooves", rim: "strobe" },
    },
  ],
  mixer: [
    {
      id: "club-booth", name: "Club Booth",
      description: "Black club mixer with rubber knobs and white pointers.",
      vars: {
        plate: "linear-gradient(180deg, #202226, #16181b)", edge: "#34383d", trim: "#34383d", text: "#f1f3f5", muted: "#b3bbc3",
        button: "#2a2d32", knob: knobCap("#4a4d52", "#1c1e21"), pointer: "#ffffff", ring: "#3a3e44",
        cap: capV("#3a3d41", "#1b1d20", "#f4f4f4", "#0c0d0e"), "cross-cap": capH("#3a3d41", "#1b1d20", "#f4f4f4", "#0c0d0e"),
      },
    },
    {
      id: "rotary-club", name: "Rotary Club",
      description: "Brushed silver rotary mixer with walnut side cheeks.",
      vars: {
        plate: "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.07) 0 1px, transparent 1px 3px), linear-gradient(160deg, #d0d3d5, #b0b4b8 50%, #c9ccce)", edge: "#80858a", trim: "#6b3f22", text: "#121416", muted: "#30353a",
        button: "#e4e6e8", knob: knobCap("#ffffff", "#9a9da1"), pointer: "#111111", ring: "#8c9095",
        cap: capV("#fafafa", "#c9c9c9", "#1b1b1b", "#a5a5a5"), "cross-cap": capH("#fafafa", "#c9c9c9", "#1b1b1b", "#a5a5a5"),
      },
      grain: { plate: "brushed", trim: "wood" },
    },
    {
      id: "battle-cut", name: "Battle Cut",
      description: "Compact scratch mixer in black and silver with yellow lines.",
      vars: {
        plate: "linear-gradient(180deg, #26272a, #1b1c1e)", edge: "#3d3f43", trim: "#f2c230", text: "#f4f4f4", muted: "#bdc0c4",
        button: "#303236", knob: knobCap("#d4d7db", "#62666b"), pointer: "#f2c230", ring: "#45484c",
        cap: capV("#3a3d41", "#1b1d20", "#f2c230", "#0c0d0e"), "cross-cap": capH("#3a3d41", "#1b1d20", "#f2c230", "#0c0d0e"),
      },
    },
    {
      id: "bristol-filter", name: "Bristol Filter",
      description: "Dark grey filter mixer with orange pointers and blue lights.",
      vars: {
        plate: "linear-gradient(180deg, #3a3d42, #2c2f33)", edge: "#4c5056", trim: "#ff8a2a", text: "#eef0f2", muted: "#b9bfc5",
        button: "#41454b", knob: knobCap("#5b5f65", "#24272a"), pointer: "#ff8a2a", ring: "#2a6fa8",
        cap: capV("#5b5f65", "#2c2f33", "#ff8a2a", "#18191b"), "cross-cap": capH("#5b5f65", "#2c2f33", "#ff8a2a", "#18191b"),
      },
    },
  ],
  keys: [
    {
      id: "concert-grand", name: "Concert Grand",
      description: "Ivory and ebony with a red felt strip.",
      vars: { white: "#f7f1e1", "white-text": "#3a3326", black: "#15120f", "black-text": "#d8d0bf", cheek: "#7a1f1f" },
    },
    {
      id: "hamamatsu-fm", name: "Hamamatsu FM",
      description: "Eighties digital synth: brown body and teal lettering.",
      vars: { white: "#ece9e2", "white-text": "#2b2622", black: "#1d1916", "black-text": "#7fd6c2", cheek: "#4a3328" },
    },
    {
      id: "osaka-poly", name: "Osaka Poly",
      description: "Grey and black poly synth with an orange button row.",
      vars: { white: "#f1f1ee", "white-text": "#222222", black: "#202124", "black-text": "#e6e6e6", cheek: "#d9532b" },
    },
    {
      id: "trumansburg-walnut", name: "Trumansburg Walnut",
      description: "Modular-era synth with walnut cheeks.",
      vars: { white: "#f3eee2", "white-text": "#2a251c", black: "#1c1a17", "black-text": "#e2dccf", cheek: "#6b4026" },
      grain: { cheek: "wood" },
    },
    {
      id: "combo-organ", name: "Combo Organ",
      description: "Sixties combo organ with reversed keys and an orange top.",
      vars: { white: "#26211e", "white-text": "#eadfcd", black: "#f1ebdf", "black-text": "#2a2421", cheek: "#d8621f" },
    },
    {
      id: "stage-red", name: "Stage Red",
      description: "Bright red stage keyboard.",
      vars: { white: "#f5f5f5", "white-text": "#222222", black: "#151515", "black-text": "#eeeeee", cheek: "#c8102e" },
    },
  ],
  pads: [
    {
      id: "osaka-rhythm", name: "Osaka Rhythm",
      description: "Drum machine step keys in red, orange, yellow and cream.",
      vars: {
        c1: "#d6332b", c2: "#ef8a26", c3: "#f2c94c", c4: "#ece6d6", "off-fill": "38%", "off-text": "#f4f1ea",
        "set-fill": "100%", "set-text": "#151515", glow: "0%", led: "#ff3b2f", radius: "0.2rem",
      },
    },
    {
      id: "osaka-nine", name: "Osaka Nine",
      description: "Grey step keys with red-orange lights.",
      vars: {
        c1: "#d7d4cc", c2: "#d7d4cc", c3: "#d7d4cc", c4: "#d7d4cc", "off-fill": "30%", "off-text": "#f0eee8",
        "set-fill": "100%", "set-text": "#1a1a1a", glow: "0%", led: "#ff5a2a", radius: "0.15rem",
      },
    },
    {
      id: "groove-station", name: "Groove Station",
      description: "Off-white rubber pads on a grey sampler.",
      vars: {
        c1: "#e7e3d8", c2: "#e7e3d8", c3: "#e7e3d8", c4: "#e7e3d8", "off-fill": "62%", "off-text": "#1c1c1c",
        "set-fill": "100%", "set-text": "#1c1c1c", glow: "0%", led: "#e2342b", radius: "0.5rem",
      },
    },
    {
      id: "club-rubber", name: "Club Rubber",
      description: "Black rubber pads lit in a different colour per slot.",
      vars: {
        c1: "#ff3b6b", c2: "#3bd1ff", c3: "#7cff5a", c4: "#ffb13b", "off-fill": "8%", "off-text": "#d9dde2",
        "set-fill": "30%", "set-text": "#ffffff", glow: "55%", led: "transparent", radius: "0.45rem",
      },
    },
  ],
  rack: [
    {
      id: "fullerton-blackpanel", name: "Fullerton Blackpanel",
      description: "Sixties amp: black panel, white script, red jewel light, silver grille.",
      vars: {
        face: "#151515", edge: "#3b3b3b", text: "#f5f2ea", muted: "#d0cbbf", well: "#0b0b0b", knob: "#d9d9d9",
        pilot: "#e0241f", trim: "repeating-linear-gradient(90deg, #c4c4c4 0 2px, #8a8a8a 2px 4px)",
      },
      grain: { edge: "pebble" },
    },
    {
      id: "fullerton-silverpanel", name: "Fullerton Silverpanel",
      description: "The late-sixties brushed silver panel with blue script.",
      vars: {
        face: "repeating-linear-gradient(90deg, rgb(255 255 255 / 0.07) 0 1px, transparent 1px 3px), linear-gradient(180deg, #d7d9db, #bfc2c5)", edge: "#8e9296", text: "#0f2f66", muted: "#24324a", well: "#eceef0", knob: "#1d1d1d",
        pilot: "#3f73d8", trim: "repeating-linear-gradient(90deg, #3c3c3c 0 2px, #1f1f1f 2px 4px)",
      },
      grain: { face: "brushed" },
    },
    {
      id: "fullerton-tweed", name: "Fullerton Tweed",
      description: "Fifties lacquered tweed with a brown panel and pointer knobs.",
      vars: {
        face: "linear-gradient(180deg, #5a3b26, #4a311f)", edge: "#c6a46a", text: "#f6ead0", muted: "#e4d3ae", well: "#3a2718", knob: "#e8d9b5",
        pilot: "#e0482f", trim: "repeating-linear-gradient(45deg, #d9bf86 0 3px, #a8854e 3px 5px, #e6d3a3 5px 7px)",
      },
      grain: { edge: "tweed" },
    },
    {
      id: "kalamazoo-burst", name: "Kalamazoo Burst",
      description: "Cherry sunburst finish, cream binding and gold knobs.",
      vars: {
        face: "radial-gradient(ellipse at 50% 10%, #a8561f 0%, #7d2114 50%, #33100a 100%)", edge: "#efe3c2", text: "#fff6e3", muted: "#fff0d8",
        well: "#2a0c07", knob: "#d9b45a", pilot: "#f2c45a", trim: "#efe3c2",
      },
      grain: { face: "wood" },
    },
    {
      id: "kalamazoo-goldtop", name: "Kalamazoo Goldtop",
      description: "Gold finish with cream binding and amber knobs.",
      vars: {
        face: "linear-gradient(160deg, #cfab50, #ae8a33 55%, #94732a)", edge: "#f0e6c8", text: "#1d1508", muted: "#33270e",
        well: "#efe4c2", knob: "#5a3a12", pilot: "#fff1c4", trim: "#f0e6c8",
      },
    },
    {
      id: "sunset-limiter", name: "Sunset Limiter",
      description: "Black studio limiter faceplate with a blue stripe and silver knobs.",
      vars: {
        face: "linear-gradient(180deg, #2a2d31, #1d1f22)", edge: "#45494e", text: "#e9edf2", muted: "#b5bec8", well: "#121315", knob: "#c7cbd0",
        pilot: "#e8e2c8", trim: "#3f6fb5",
      },
    },
    {
      id: "binghamton-blue", name: "Binghamton Blue",
      description: "Black glass hi-fi panel with glowing blue meters.",
      vars: {
        face: "linear-gradient(180deg, #08090b, #121418)", edge: "#2c3a4a", text: "#d6eaff", muted: "#9cc3ee", well: "#05070a", knob: "#3aa0ff",
        pilot: "#3aa0ff", trim: "linear-gradient(90deg, #0b2a4a, #2f7fd6, #0b2a4a)",
      },
      grain: { face: "gloss" },
    },
  ],
  meter: [
    {
      id: "led-ladder", name: "LED Ladder",
      description: "Green, amber and red LED segments.",
      vars: { low: "#3ccf5a", mid: "#f2c230", high: "#ef3d33", well: "#0d0f10", hold: "#ffffff" },
    },
    {
      id: "moving-coil", name: "Moving Coil",
      description: "Cream VU face with black marks and a red zone.",
      vars: { low: "#26221b", mid: "#26221b", high: "#c8312a", well: "#efe4c4", hold: "#c8312a" },
    },
    {
      id: "blue-glass", name: "Blue Glass",
      description: "Glowing blue hi-fi meter.",
      vars: { low: "#5fb6ff", mid: "#a9dcff", high: "#ff6b5a", well: "#06142a", hold: "#e6f4ff" },
    },
    {
      id: "plasma-bar", name: "Plasma Bar",
      description: "Orange plasma bargraph.",
      vars: { low: "#ff8a1f", mid: "#ffb54a", high: "#ff3b1f", well: "#1a0d05", hold: "#ffd9a0" },
    },
  ],
  browser: [
    {
      id: "backlit-lcd", name: "Backlit LCD",
      description: "Charcoal preset panel with a yellow-green backlit display.",
      vars: {
        body: "linear-gradient(180deg, #303236, #25272a)", edge: "#4a4d52", text: "#ecece6", muted: "#bcbfc2",
        screen: "#b7c94a", "screen-text": "#1c2408", button: "#4a4d52", "button-text": "#f2f2ee", lamp: "#ff5a4a",
      },
    },
    {
      id: "vacuum-display", name: "Vacuum Display",
      description: "Black glass panel with glowing blue-green characters.",
      vars: {
        body: "linear-gradient(180deg, #14171a, #0c0e10)", edge: "#2c3236", text: "#dfe7e8", muted: "#a4b4b7",
        screen: "#04100f", "screen-text": "#5ff2d6", button: "#23282b", "button-text": "#e6eeee", lamp: "#5ff2d6",
      },
      grain: { body: "gloss" },
    },
    {
      id: "red-segment", name: "Red Segment",
      description: "Grey rack sampler with a red LED window and cream keys.",
      vars: {
        body: "linear-gradient(180deg, #979b9e, #868a8d)", edge: "#5d6164", text: "#121416", muted: "#24282b",
        screen: "#240505", "screen-text": "#ff5a4c", button: "#e7e2d3", "button-text": "#1b1b1b", lamp: "#d8261b",
      },
    },
    {
      id: "walnut-preset", name: "Walnut Preset",
      description: "Walnut panel with a cream legend strip and ivory tab switches.",
      vars: {
        body: "linear-gradient(180deg, #6b4026, #55311c)", edge: "#3a2112", text: "#f6ead0", muted: "#e6d6b2",
        screen: "#efe4c4", "screen-text": "#2a1d0e", button: "#f1e9d2", "button-text": "#2a1d0e", lamp: "#f0a530",
      },
      grain: { body: "wood" },
    },
    {
      id: "osaka-module", name: "Osaka Module",
      description: "Black half-rack sound module with an orange display.",
      vars: {
        body: "linear-gradient(180deg, #1f2023, #17181a)", edge: "#3a3c40", text: "#ececec", muted: "#b4b7bc",
        screen: "#261000", "screen-text": "#ff9a3a", button: "#2e3034", "button-text": "#f0f0f0", lamp: "#ff9a3a",
      },
    },
  ],
};

export const GEAR_OVERRIDES_KEY = "audiotheca.gear.v1";

export function findGearSkin(piece: GearPiece, id: string | undefined): GearSkin | undefined {
  return id ? GEAR_CATALOG[piece].find((skin) => skin.id === id) : undefined;
}

/** Keeps only known pieces and skin ids. */
export function cleanGearSkins(value: unknown): GearSkins | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: GearSkins = {};
  for (const piece of GEAR_PIECES) {
    const id = (value as Record<string, unknown>)[piece];
    if (typeof id === "string" && findGearSkin(piece, id)) out[piece] = id;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The skin each piece ends up with: the user's pick wins, else the theme's. */
export function resolveGear(themeGear: GearSkins | undefined, overrides: GearOverrides): GearSkins {
  const out: GearSkins = {};
  for (const piece of GEAR_PIECES) {
    const choice = overrides[piece] ?? "theme";
    const id = choice === "theme" ? themeGear?.[piece] : choice === "plain" ? undefined : choice;
    if (findGearSkin(piece, id)) out[piece] = id;
  }
  return out;
}

export function gearCssVars(gear: GearSkins): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const piece of GEAR_PIECES) {
    const skin = findGearSkin(piece, gear[piece]);
    if (!skin) continue;
    for (const [key, value] of Object.entries(skin.vars)) vars[`--g-${piece}-${key}`] = value;
  }
  return vars;
}

const pieceDataKey = (piece: GearPiece) => "gear" + piece[0].toUpperCase() + piece.slice(1);

export function applyGear(gear: GearSkins, root: HTMLElement = document.documentElement): void {
  for (const piece of GEAR_PIECES) {
    for (const skin of GEAR_CATALOG[piece]) {
      for (const key of Object.keys(skin.vars)) root.style.removeProperty(`--g-${piece}-${key}`);
    }
    const id = gear[piece];
    if (id) root.dataset[pieceDataKey(piece)] = id;
    else delete root.dataset[pieceDataKey(piece)];
  }
  for (const [name, value] of Object.entries(gearCssVars(gear))) root.style.setProperty(name, value);
}

export function loadGearOverrides(): GearOverrides {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(GEAR_OVERRIDES_KEY) || "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: GearOverrides = {};
    for (const piece of GEAR_PIECES) {
      const choice = (parsed as Record<string, unknown>)[piece];
      if (choice === "plain" || (typeof choice === "string" && findGearSkin(piece, choice))) out[piece] = choice;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveGearOverrides(overrides: GearOverrides): void {
  try {
    localStorage.setItem(GEAR_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    /* quota */
  }
}
