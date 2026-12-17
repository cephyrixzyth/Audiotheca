import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanGearSkins, findGearSkin, GEAR_CATALOG, GEAR_PIECES, gearCssVars, resolveGear } from "./gear";
import { BUILTIN_THEMES, RIG_THEMES, themeArtwork } from "./presets";

describe("gear skins", () => {
  it("has unique ids and the same variable set for every skin of a piece", () => {
    for (const piece of GEAR_PIECES) {
      const skins = GEAR_CATALOG[piece];
      expect(skins.length).toBeGreaterThanOrEqual(4);
      expect(new Set(skins.map((s) => s.id)).size).toBe(skins.length);
      const keys = Object.keys(skins[0].vars).sort();
      for (const skin of skins) expect(Object.keys(skin.vars).sort(), skin.id).toEqual(keys);
    }
  });

  it("defines every variable the stylesheet reads", () => {
    const css = readFileSync(new URL("./gearSkins.css", import.meta.url), "utf8");
    const used = new Set([...css.matchAll(/var\(--g-([a-z]+)-([a-z0-9-]+)/g)].map((m) => `${m[1]}:${m[2]}`));
    for (const entry of used) {
      const [piece, key] = entry.split(":") as [(typeof GEAR_PIECES)[number], string];
      expect(GEAR_PIECES, entry).toContain(piece);
      for (const skin of GEAR_CATALOG[piece]) expect(skin.vars, `${skin.id} lacks ${key}`).toHaveProperty(key);
    }
  });

  it("gives every rig theme a valid skin for every piece", () => {
    expect(RIG_THEMES).toHaveLength(10);
    for (const theme of RIG_THEMES) {
      expect(BUILTIN_THEMES).toContain(theme);
      for (const piece of GEAR_PIECES) expect(findGearSkin(piece, theme.gear?.[piece]), `${theme.id} ${piece}`).toBeDefined();
      // Rigs draw their artwork from the gear, not a room photo.
      expect(themeArtwork(theme)).toBe("tape-room");
    }
  });

  it("lets the user's pick win over the theme, and plain clear it", () => {
    const theme = { console: "oxford-e", deck: "kadoma-silver" };
    expect(resolveGear(theme, {})).toEqual(theme);
    expect(resolveGear(theme, { console: "plain", deck: "club-jog", keys: "stage-red" }))
      .toEqual({ deck: "club-jog", keys: "stage-red" });
    expect(resolveGear(undefined, { console: "theme" })).toEqual({});
    expect(resolveGear(theme, { console: "not-a-skin" })).toEqual({ deck: "kadoma-silver" });
  });

  it("keeps only known skins from imported themes", () => {
    expect(cleanGearSkins({ console: "oxford-e", deck: "nope", other: "x" })).toEqual({ console: "oxford-e" });
    expect(cleanGearSkins("oxford-e")).toBeUndefined();
    expect(cleanGearSkins({})).toBeUndefined();
  });

  it("prefixes variables by piece", () => {
    const vars = gearCssVars({ meter: "moving-coil" });
    expect(vars["--g-meter-well"]).toBe("#efe4c4");
    expect(Object.keys(vars).every((k) => k.startsWith("--g-meter-"))).toBe(true);
  });
});
