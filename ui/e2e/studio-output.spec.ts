import { expect, test } from "@playwright/test";

for (const expectation of [
  {
    name: "Studio maps discrete master, bus and monitor signals without altering the bounce",
    reset: false,
    channels: [0, 0.0625, 0, 0, 0.5, 0, 0.125, 0.25],
  },
  {
    name: "Reset restores the default Studio mix and monitor with the transport playing",
    reset: true,
    channels: [0.5625, 0.875, 0, 0, 0, 0, 0, 0],
  },
]) {
  test(expectation.name, async ({ page }) => {
    await page.route("**/studio-output-test.html", (route) => route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Studio offline audio</title>",
    }));
    await page.goto("/studio-output-test.html");
    const result = await page.evaluate(async (reset) => {
      const enginePath = "/src/studio/engine.ts";
      const modelPath = "/src/studio/model.ts";
      const { Transport, renderSession } = await import(enginePath) as typeof import("../src/studio/engine");
      const { emptySession, newClip, newTrack } = await import(modelPath) as typeof import("../src/studio/model");

      const rate = 48000;
      const session = emptySession();
      session.master.softClip = false;
      const program = newTrack("program", "Program", 0);
      const extra = newTrack("extra", "Extra", 1);
      const bus = newTrack("aux", "Aux", 2, "bus");
      extra.output = bus.id;
      program.volume = extra.volume = 1;
      session.tracks = [program, extra, bus];
      const context = new OfflineAudioContext(8, 8192, rate);
      const bank = new Map<string, AudioBuffer>();
      for (const [track, levels] of [[program, [0.125, 0.25]], [extra, [0.375, 0.5]]] as const) {
        const source = { id: track.id, name: track.name, duration: 0.08 };
        session.sources.push(source);
        track.clips = [newClip(track.id + "-clip", source, 0)];
        const buffer = context.createBuffer(2, 3840, rate);
        levels.forEach((level, index) => buffer.getChannelData(index).fill(level));
        bank.set(source.id, buffer);
      }
      const transport = new Transport(context as unknown as AudioContext, bank, session);
      let output = await transport.setOutputPatch({
        deviceId: "",
        layout: {
          name: "Studio cue and monitors",
          channels: [
            { speaker: "Far right", outputChannel: 7 },
            { speaker: "Cue", outputChannel: 1 },
            { speaker: "Aux A", outputChannel: 4 },
            { speaker: "Far left", outputChannel: 6 },
          ],
        },
        routes: [
          { source: "master", channel: "left", speaker: "Far left" },
          { source: "master", channel: "right", speaker: "Far right" },
          { source: { busId: bus.id }, channel: "right", speaker: "Aux A" },
          { source: "monitor", channel: "left", speaker: "Cue" },
        ],
      });
      const monitorBuffer = context.createBuffer(2, 3840, rate);
      monitorBuffer.getChannelData(0).fill(0.0625);
      monitorBuffer.getChannelData(1).fill(0.125);
      const monitor = new AudioBufferSourceNode(context, { buffer: monitorBuffer });
      monitor.connect(transport.monitor);
      monitor.start(transport.play(session));
      if (reset) output = await transport.setOutputPatch(null);

      const render = await context.startRendering();
      const bounce = await renderSession(session, bank, { sampleRate: rate });
      function read(buffer: AudioBuffer, frame: number) {
        return Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index)[frame]);
      }
      return { output, live: read(render, 3600), bounced: read(bounce, 600) };
    }, expectation.reset);

    expect(result.output).toMatchObject({ status: "applied", state: { maxOutputChannels: 8, active: true } });
    expect(result.live).toEqual(expectation.channels);
    expect(result.bounced).toEqual([0.5, 0.75]);
  });
}
