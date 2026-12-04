import { expect, test } from "@playwright/test";

const routingModule = "/src/studio/speakerRouting.ts";
const diagnosticsModule = "/src/studio/speakerDiagnostics.ts";

test("routes discrete synthetic impulses in Chromium without a hardware sink", async ({ page }) => {
  await page.goto("/favicon.png");
  const rendered = await page.evaluate(async ([routingPath, diagnosticsPath]) => {
    const routing: typeof import("../src/studio/speakerRouting") = await import(routingPath);
    const diagnostics: typeof import("../src/studio/speakerDiagnostics") = await import(diagnosticsPath);
    const layouts = [
      [routing.SPEAKER_PRESETS.mono, 1],
      [routing.SPEAKER_PRESETS.stereo, 2],
      [routing.SPEAKER_PRESETS["5.1"], 6],
      [routing.SPEAKER_PRESETS["5.1.2"], 8],
      [routing.SPEAKER_PRESETS["7.1.4"], 12],
      [{ name: "Custom", channels: [{ speaker: "Near", outputChannel: 9 }, { speaker: "Far", outputChannel: 2 }] }, 12],
    ] as const;

    const results: Record<string, { status: string; impulseOutputBySource: number[] }> = {};
    for (const [layout, outputCount] of layouts) {
      const probe = diagnostics.createSpeakerProbe(layout.channels.length);
      const context = new OfflineAudioContext(outputCount, probe[0].length, 48000);
      const source = context.createBufferSource();
      source.buffer = context.createBuffer(probe.length, probe[0].length, context.sampleRate);
      for (const [index, samples] of probe.entries()) source.buffer.getChannelData(index).set(samples);
      const connection = routing.connectSpeakerRouting(context, source, probe.length, layout);
      if (connection.status === "unsupported") throw new Error(connection.reason);
      source.start();
      const audio = await context.startRendering();
      const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
      results[layout.name] = {
        status: diagnostics.inspectSpeakerProbe(layout, channels).status,
        impulseOutputBySource: probe.map((samples) => {
          const frame = samples.findIndex((value) => value !== 0);
          return channels.findIndex((channel) => channel[frame] === 0.125);
        }),
      };
    }
    return results;
  }, [routingModule, diagnosticsModule]);

  expect(rendered).toEqual({
    Mono: { status: "passed", impulseOutputBySource: [0] },
    Stereo: { status: "passed", impulseOutputBySource: [0, 1] },
    "5.1": { status: "passed", impulseOutputBySource: [0, 1, 2, 3, 4, 5] },
    "5.1.2": { status: "passed", impulseOutputBySource: [0, 1, 2, 3, 4, 5, 6, 7] },
    "7.1.4": { status: "passed", impulseOutputBySource: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    Custom: { status: "passed", impulseOutputBySource: [9, 2] },
  });
});

test("refuses a surround-to-stereo route, releases a route, and avoids mixing concurrent routes", async ({ page }) => {
  await page.goto("/favicon.png");
  const result = await page.evaluate(async (routingPath) => {
    const routing: typeof import("../src/studio/speakerRouting") = await import(routingPath);
    const context = new OfflineAudioContext(2, 128, 48000);
    const source = context.createBufferSource();
    source.buffer = context.createBuffer(6, 128, context.sampleRate);
    source.buffer.getChannelData(0).fill(0.125);
    const rejected = routing.connectSpeakerRouting(context, source, 6, routing.SPEAKER_PRESETS["5.1"], routing.SPEAKER_PRESETS.stereo);

    const stereo = context.createBufferSource();
    stereo.buffer = context.createBuffer(2, 128, context.sampleRate);
    stereo.buffer.getChannelData(1).fill(0.25);
    const connection = routing.connectSpeakerRouting(context, stereo, 2, routing.SPEAKER_PRESETS.stereo);
    const overlapping = routing.connectSpeakerRouting(context, stereo, 2, routing.SPEAKER_PRESETS.stereo);
    const wrongSource = routing.connectSpeakerRouting(context, source, 6, routing.SPEAKER_PRESETS.stereo);
    if (connection.status === "unsupported") throw new Error(connection.reason);
    connection.disconnect();
    const mislabeledSource = routing.connectSpeakerRouting(context, source, 2, routing.SPEAKER_PRESETS.stereo);
    if (mislabeledSource.status !== "unsupported") mislabeledSource.disconnect();
    const interpretation = context.destination.channelInterpretation;
    const replacement = routing.connectSpeakerRouting(context, stereo, 2, routing.SPEAKER_PRESETS.stereo);
    if (replacement.status === "unsupported") throw new Error(replacement.reason);
    replacement.disconnect();
    source.start();
    stereo.start();
    const audio = await context.startRendering();
    return {
      rejected, overlapping, wrongSource, mislabeledSource, interpretation,
      silent: [0, 1].every((index) => audio.getChannelData(index).every((sample) => sample === 0)),
    };
  }, routingModule);

  expect(result).toMatchObject({
    rejected: { status: "unsupported", reason: "insufficient-output-channels" },
    overlapping: { status: "unsupported", reason: "destination-in-use" },
    wrongSource: { status: "unsupported", reason: "input-channel-mismatch" },
    mislabeledSource: { status: "unsupported", reason: "input-channel-mismatch" },
    interpretation: "speakers",
    silent: true,
  });
});
