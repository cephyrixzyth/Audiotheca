import { describe, expect, it } from "vitest";
import { clampSfx, defaultSfx, renderSfx, SFX_KINDS, vary } from "./sfx";

describe("sound designer", () => {
  it("renders every recipe: stereo, the right length, never silent or over full scale", () => {
    for (const recipe of SFX_KINDS) {
      const spec = defaultSfx(recipe, 3);
      spec.params.length = Math.min(spec.params.length, 1.5);
      spec.params.space = 0;
      const out = renderSfx(spec, 24000);
      expect(out, recipe).toHaveLength(2);
      expect(out[0].length, recipe).toBe(Math.round(spec.params.length * 24000));
      let peak = 0, finite = true;
      for (const c of out) for (const s of c) (finite &&= Number.isFinite(s)), (peak = Math.max(peak, Math.abs(s)));
      expect(finite, recipe).toBe(true);
      expect(peak, recipe).toBeGreaterThan(0.1);
      expect(peak, recipe).toBeLessThanOrEqual(0.71);
    }
  });

  it("renders the same audio for the same spec, and different audio for another seed", () => {
    const a = renderSfx(defaultSfx("explosion", 5), 16000);
    const b = renderSfx(defaultSfx("explosion", 5), 16000);
    const c = renderSfx(defaultSfx("explosion", 6), 16000);
    expect(a[0]).toEqual(b[0]);
    expect(a[0]).not.toEqual(c[0]);
  });

  it("adds a tail for space and keeps settings in range", () => {
    const dry = { ...defaultSfx("blip"), params: { ...defaultSfx("blip").params, space: 0 } };
    const wet = { ...dry, params: { ...dry.params, space: 0.8 } };
    expect(renderSfx(wet, 16000)[0].length).toBeGreaterThan(renderSfx(dry, 16000)[0].length);
    const wild = clampSfx({ recipe: "nope" as never, params: { length: 900, pitch: -99 }, seed: -4.2 });
    expect(wild.recipe).toBe("whoosh");
    expect(wild.params.length).toBe(30);
    expect(wild.params.pitch).toBe(-24);
    const v = vary(defaultSfx("laser"), 0.5, 9);
    expect(v.seed).toBe(9);
    expect(v.params.length).toBe(defaultSfx("laser").params.length);
  });
});
