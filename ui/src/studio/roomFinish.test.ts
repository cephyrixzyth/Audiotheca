import { describe, expect, it } from "vitest";
import { GEAR_CATALOG, GEAR_PIECES, type GearSkins } from "../themes/gear";
import { RIG_THEMES } from "../themes/presets";
import { contrast, keyFace, legible, mix, readableOn, roomFinish, solid, solids, type SurfacePart } from "./roomFinish";

describe("room finish", () => {
  it("reads solid colours out of CSS values", () => {
    expect(solid("linear-gradient(180deg, #4a4f57, #3b4048)")).toBe("#4a4f57");
    expect(solid("linear-gradient(180deg, #4a4f57, #3B4048)", 1)).toBe("#3b4048");
    expect(solid("repeating-linear-gradient(90deg, rgb(255 255 255 / 0.07) 0 1px, transparent 1px 3px), linear-gradient(160deg, #cdd0d2, #aeb2b6)"))
      .toBe("#cdd0d2");
    expect(solid("#111")).toBe("#111111");
    expect(solid("transparent", 0, "#abcdef")).toBe("#abcdef");
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  });

  it("keeps a skin's own lettering when it reads, else swaps to ink that does", () => {
    expect(readableOn("#101010", "#f0f0f0")).toBe("#f0f0f0");
    expect(contrast(readableOn("#f0f0f0", "#e0e0e0"), "#f0f0f0")).toBeGreaterThanOrEqual(4.5);
    const [face, text] = keyFace("#d8382f");
    expect(contrast(text, face)).toBeGreaterThanOrEqual(4.5);
    expect(keyFace("#101010", "#f0f0f0")).toEqual(["#101010", "#f0f0f0"]);
  });

  it("leaves out pieces without a skin", () => {
    expect(roomFinish({})).toEqual({ id: "", surfaces: {} });
    const finish = roomFinish({ console: "oxford-e", meter: "moving-coil" });
    expect(Object.keys(finish).sort()).toEqual(["console", "id", "meter", "surfaces"]);
    expect(finish.console).toMatchObject({ name: "Oxford E", surface: "#4a4f57", cap: "#d9d9d2", });
    expect(finish.meter).toEqual({ low: "#26221b", well: "#efe4c4" });
    expect(roomFinish({ console: "oxford-g" }).id).not.toBe(finish.id);
  });

  it("gives every skin readable lettering on every surface it letters", () => {
    const pairs = (gear: GearSkins): [string, string][] => {
      const f = roomFinish(gear);
      return [
        ...(f.console ? [[f.console.text, f.console.surface], [f.console.keyText, f.console.key],
          [f.console.accentText, f.console.accent], [f.console.wellText, f.console.well]] : []),
        ...(f.rack ? [[f.rack.text, f.rack.face], [f.rack.wellText, f.rack.well], [f.rack.keyText, f.rack.key]] : []),
        ...(f.keys ? [[f.keys.whiteText, f.keys.white], [f.keys.blackText, f.keys.black]] : []),
        ...(f.browser ? [[f.browser.screenText, f.browser.screen], [f.browser.keyText, f.browser.key]] : []),
        ...(f.deck ? [[f.deck.text, f.deck.plate], [f.deck.keyText, f.deck.key], [f.deck.playText, f.deck.play],
          [f.deck.cueText, f.deck.cue]] : []),
        ...(f.mixer ? [[f.mixer.text, f.mixer.plate], [f.mixer.keyText, f.mixer.key]] : []),
        ...(f.pads ? f.pads.colors.map((color, i) => [f.pads!.text[i], color]) : []),
      ] as [string, string][];
    };
    for (const piece of GEAR_PIECES) {
      for (const skin of GEAR_CATALOG[piece]) {
        for (const [text, surface] of pairs({ [piece]: skin.id })) {
          expect(contrast(text, surface), `${skin.id}: ${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("gives the larger parts the skin's gradient and material", () => {
    expect(solids("linear-gradient(160deg, #cdd0d2, #aeb2b6 45%, #c8cbce)")).toEqual(["#cdd0d2", "#aeb2b6", "#c8cbce"]);
    const { surfaces } = roomFinish({ console: "oxford-e", deck: "kadoma-silver", rack: "kalamazoo-burst", mixer: "rotary-club", keys: "trumansburg-walnut" });
    expect(surfaces.console).toEqual({ stops: ["#4a4f57", "#3b4048"], shape: "down", grain: "speckle" });
    expect(surfaces.consoleCap).toEqual({ stops: ["#f4f4ef", "#d9d9d2", "#bdbdb5"], shape: "cap", line: "#111111" });
    expect(surfaces.deck).toMatchObject({ grain: "brushed" });
    expect(surfaces.platter).toMatchObject({ shape: "disc", grain: "grooves" });
    expect(surfaces.rim).toMatchObject({ shape: "disc", grain: "strobe" });
    expect(surfaces.rack).toMatchObject({ shape: "burst", grain: "wood" });
    expect(surfaces.mixerTrim).toMatchObject({ grain: "wood" });
    expect(surfaces.cheek).toMatchObject({ grain: "wood" });
    // A flat colour is shaded a little; a covered cabinet only where the skin asks for one.
    expect(roomFinish({ rack: "fullerton-blackpanel" }).surfaces).toMatchObject({ rack: { stops: ["#151515", "#121212"] }, rackBody: { grain: "pebble" } });
    expect(roomFinish({ rack: "sunset-limiter" }).surfaces.rackBody).toBeUndefined();
  });

  it("keeps lettering readable from one end of a gradient to the other", () => {
    const [stops, text] = legible(["#101010", "#909090"], "#f0f0f0");
    expect(text).toBe("#f0f0f0");
    expect(stops[0]).toBe("#101010");
    expect(contrast(text, stops[1])).toBeGreaterThanOrEqual(4.5);
    const lettered: [SurfacePart, (f: ReturnType<typeof roomFinish>) => string | undefined][] = [
      ["console", (f) => f.console?.text], ["rack", (f) => f.rack?.text], ["deck", (f) => f.deck?.text], ["mixer", (f) => f.mixer?.text],
    ];
    for (const piece of GEAR_PIECES) {
      for (const skin of GEAR_CATALOG[piece]) {
        const finish = roomFinish({ [piece]: skin.id });
        for (const [part, text] of lettered) {
          for (const stop of finish.surfaces[part]?.stops ?? []) {
            expect(contrast(text(finish)!, stop), `${skin.id}: ${part} at ${stop}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        // Every material a skin names is one the catalog's own vars colour.
        for (const key of Object.keys(skin.grain ?? {})) expect(skin.vars[key], `${skin.id}: ${key}`).toBeDefined();
      }
    }
  });

  it("finishes every piece of a rig theme", () => {
    for (const theme of RIG_THEMES) {
      const finish = roomFinish(theme.gear!);
      for (const piece of GEAR_PIECES) expect(finish[piece], `${theme.id} ${piece}`).toBeDefined();
    }
  });
});
