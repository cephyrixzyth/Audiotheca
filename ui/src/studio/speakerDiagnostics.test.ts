import { expect, it } from "vitest";
import { createSpeakerProbe, inspectSpeakerProbe } from "./speakerDiagnostics";
import type { SpeakerLayout } from "./speakerRouting";

const custom: SpeakerLayout = {
  name: "Stage",
  channels: [{ speaker: "Left", outputChannel: 3 }, { speaker: "Ceiling", outputChannel: 1 }],
};

function samples(frame?: number, value = 0.125) {
  const channel = new Float32Array(48);
  if (frame !== undefined) channel[frame] = value;
  return channel;
}

it("produces one low-level impulse per channel at distinct sample positions", () => {
  expect(createSpeakerProbe(2)).toEqual([samples(16), samples(32)]);
  expect(() => createSpeakerProbe(0)).toThrow(RangeError);
});

it("verifies sparse and reordered channels, including silent unused outputs", () => {
  const result = inspectSpeakerProbe(custom, [samples(), samples(32), samples(), samples(16)]);
  expect(result).toEqual({
    status: "passed",
    outputs: [
      { outputChannel: 0, speaker: null, maxError: 0 },
      { outputChannel: 1, speaker: "Ceiling", maxError: 0 },
      { outputChannel: 2, speaker: null, maxError: 0 },
      { outputChannel: 3, speaker: "Left", maxError: 0 },
    ],
  });
});

it("finds missing, misrouted, and leaking impulses", () => {
  const result = inspectSpeakerProbe(custom, [samples(16, 0.015625), samples(16), samples(), samples()]);
  expect(result).toMatchObject({
    status: "signal-mismatch",
    outputs: [{ maxError: 0.015625 }, { maxError: 0.125 }, { maxError: 0 }, { maxError: 0.125 }],
  });
});

it("rejects partial renders and non-finite samples", () => {
  expect(inspectSpeakerProbe(custom, [samples(), samples(32)])).toMatchObject({ status: "invalid-render" });
  expect(inspectSpeakerProbe(custom, [samples(16, NaN), samples(32), samples(), samples(16)])).toMatchObject({
    status: "signal-mismatch",
  });
});
