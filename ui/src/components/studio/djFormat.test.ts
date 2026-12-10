import { describe, expect, it } from "vitest";
import { deckClock, pitchLabel } from "./DjDeckPanel";
import { meterFill } from "./DjMixer";

describe("DJ readouts", () => {
  it("formats deck clocks to a tenth of a second", () => {
    expect(deckClock(0)).toBe("0:00.0");
    expect(deckClock(65.24)).toBe("1:05.2");
    expect(deckClock(-3)).toBe("0:00.0");
  });
  it("signs the pitch offset", () => {
    expect(pitchLabel(1)).toBe("±0.00%");
    expect(pitchLabel(1.06)).toBe("+6.00%");
    expect(pitchLabel(0.955)).toBe("−4.50%");
  });
  it("maps levels onto a 48 dB meter", () => {
    expect(meterFill(0)).toBe(0);
    expect(meterFill(1)).toBe(1);
    expect(meterFill(10 ** (-24 / 20))).toBeCloseTo(0.5);
    expect(meterFill(2)).toBe(1);
  });
});
