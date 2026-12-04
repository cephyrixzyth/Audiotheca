import { describe, expect, it } from "vitest";
import { clampInstrument, INSTRUMENT_PRESETS, instrumentFromPreset } from "./instrument";
import { INSTRUMENT_PROFILES } from "./instrumentCatalog";

describe("the instrument catalogue", () => {
  it("offers at least thirty distinct voices with alternate setups", () => {
    expect(INSTRUMENT_PROFILES).toHaveLength(30);
    expect(new Set(INSTRUMENT_PROFILES.map((voice) => voice.name)).size).toBe(30);
    for (const profile of INSTRUMENT_PROFILES) {
      const close = instrumentFromPreset(profile.name);
      const live = instrumentFromPreset(profile.name + " · Live");
      expect(INSTRUMENT_PRESETS.some((preset) => preset.name === live.preset)).toBe(true);
      expect(close.type).toBe("modeled");
      expect(live.params).not.toEqual(close.params);
      expect(clampInstrument(close)).toEqual(close);
      expect(clampInstrument(live)).toEqual(live);
    }
  });
});
