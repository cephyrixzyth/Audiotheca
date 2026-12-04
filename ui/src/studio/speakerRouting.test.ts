import { describe, expect, it } from "vitest";
import { planSpeakerRouting, SPEAKER_PRESETS, type SpeakerLayout } from "./speakerRouting";

const sparseStereo: SpeakerLayout = {
  name: "Second pair",
  channels: [{ speaker: "FL", outputChannel: 2 }, { speaker: "FR", outputChannel: 3 }],
};

describe("speaker routing plans", () => {
  it.each([
    ["mono", ["FC"]],
    ["stereo", ["FL", "FR"]],
    ["quad", ["FL", "FR", "SL", "SR"]],
    ["5.1", ["FL", "FR", "FC", "LFE", "SL", "SR"]],
    ["7.1", ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR"]],
    ["5.1.2", ["FL", "FR", "FC", "LFE", "SL", "SR", "TML", "TMR"]],
    ["7.1.4", ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR", "TFL", "TFR", "TBL", "TBR"]],
  ] as const)("keeps %s in its defined source and output order", (id, names) => {
    const preset = SPEAKER_PRESETS[id];
    const plan = planSpeakerRouting(preset, names.length);
    expect(plan).toMatchObject({ status: "ready", requiredOutputChannels: names.length });
    expect(preset.channels).toEqual(names.map((speaker, outputChannel) => ({ speaker, outputChannel })));
  });

  it("sizes a sparse custom assignment by its highest output slot and preserves source order", () => {
    const custom = {
      name: "Stage monitors",
      channels: [{ speaker: "Far right", outputChannel: 7 }, { speaker: "Front fill", outputChannel: 1 }],
    };
    expect(planSpeakerRouting(custom, 8)).toMatchObject({ status: "ready", layout: custom, requiredOutputChannels: 8 });
    expect(planSpeakerRouting(custom, 7)).toMatchObject({
      status: "unsupported", reason: "insufficient-output-channels", requiredOutputChannels: 8,
    });
  });

  it.each([
    { name: "empty", channels: [] },
    { name: " ", channels: [{ speaker: "Front", outputChannel: 0 }] },
    { name: "blank label", channels: [{ speaker: " ", outputChannel: 0 }] },
    { name: "invalid slot", channels: [{ speaker: "Front", outputChannel: -1 }] },
    { name: "fractional slot", channels: [{ speaker: "Front", outputChannel: 1.5 }] },
    { name: "slot beyond supported range", channels: [{ speaker: "Front", outputChannel: 32 }] },
    { name: "duplicate slot", channels: [{ speaker: "Left", outputChannel: 2 }, { speaker: "Right", outputChannel: 2 }] },
    { name: "duplicate speaker", channels: [{ speaker: "Front", outputChannel: 1 }, { speaker: " front ", outputChannel: 2 }] },
  ])("refuses an invalid custom assignment ($name)", (layout) => {
    expect(planSpeakerRouting(layout, 32)).toMatchObject({ status: "unsupported", reason: "invalid-layout" });
  });

  it("refuses a surround source on stereo even with a stereo fallback", () => {
    expect(planSpeakerRouting(SPEAKER_PRESETS["5.1"], 2, SPEAKER_PRESETS.stereo)).toMatchObject({
      status: "unsupported", reason: "insufficient-output-channels", requiredOutputChannels: 6, maxOutputChannels: 2,
    });
  });

  it("uses a caller-supplied fallback only if it keeps the same speakers in source order", () => {
    expect(planSpeakerRouting(sparseStereo, 2, SPEAKER_PRESETS.stereo)).toMatchObject({
      status: "fallback", layout: SPEAKER_PRESETS.stereo, requestedOutputChannels: 4, requiredOutputChannels: 2,
    });
    const swappedSource = {
      name: "Reordered input", channels: [{ speaker: "FR", outputChannel: 0 }, { speaker: "FL", outputChannel: 1 }],
    };
    expect(planSpeakerRouting(sparseStereo, 2, swappedSource)).toMatchObject({
      status: "unsupported", reason: "insufficient-output-channels",
    });
    expect(planSpeakerRouting(sparseStereo, 4, SPEAKER_PRESETS.stereo)).toMatchObject({
      status: "ready", layout: sparseStereo,
    });
  });

  it("refuses routing when there is no reported output capacity", () => {
    expect(planSpeakerRouting(SPEAKER_PRESETS.mono, 0)).toMatchObject({
      status: "unsupported", reason: "output-unavailable",
    });
  });
});
