import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

function tone(frequency: number) {
  const rate = 16_000;
  const frames = rate * 6;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(9000 * Math.sin(i * Math.PI * 2 * frequency / rate)), 44 + i * 2);
  }
  return wav;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
});

test("mixes and records a live input and releases it on exit", async ({ page }) => {
  await page.addInitScript(() => {
    const RealContext = window.AudioContext;
    let context: AudioContext;
    window.AudioContext = class extends RealContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        context = this;
      }
    };
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      const destination = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      const level = context.createGain();
      tone.frequency.value = 523.25;
      level.gain.value = 0.2;
      tone.connect(level).connect(destination);
      tone.start();
      Object.assign(window, { djInputTrack: destination.stream.getAudioTracks()[0] });
      return destination.stream;
    } });
  });
  await page.reload();
  await page.getByText("DJ audio devices", { exact: true }).click();
  await page.getByRole("button", { name: "Connect line input" }).click();
  const gain = page.getByRole("slider", { name: "Line input mix level" });
  const meter = page.getByLabel("Master output level", { exact: true });
  await expect(gain).toBeEnabled();
  await expect(meter).toHaveAttribute("value", "0");
  await gain.press("End");
  await expect.poll(async () => Number(await meter.getAttribute("value"))).toBeGreaterThan(0.08);
  const record = page.getByRole("button", { name: "Record mix" });
  await record.click();
  // Collect several codec frames from the steady input before finalizing.
  await page.waitForTimeout(350);
  await page.getByRole("button", { name: "Stop mix recording" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download mix" }).click()]);
  const bytes = await readFile((await download.path())!);
  const peak = await page.evaluate(async (data) => {
    const context = new OfflineAudioContext(1, 128, 16000);
    const samples = (await context.decodeAudioData(Uint8Array.from(data).buffer)).getChannelData(0);
    return samples.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
  }, Array.from(bytes));
  expect(peak).toBeGreaterThan(0.08);
  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { djInputTrack: MediaStreamTrack }).djInputTrack.readyState)).toBe("ended");
});

test("cancels a pending line input and can connect again before the browser responds", async ({ page }) => {
  await page.addInitScript(() => {
    const RealContext = window.AudioContext;
    let context: AudioContext;
    window.AudioContext = class extends RealContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        context = this;
      }
    };
    const requested: (() => MediaStreamTrack)[] = [];
    Object.assign(window, { captureRequests: requested });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: () => new Promise<MediaStream>((resolve) => {
      requested.push(() => {
        const { stream } = context.createMediaStreamDestination();
        resolve(stream);
        return stream.getAudioTracks()[0];
      });
    }) });
  });
  await page.reload();
  await page.getByText("DJ audio devices", { exact: true }).click();
  const requestCount = () => page.evaluate(() => (window as Window & { captureRequests: unknown[] }).captureRequests.length);
  const connect = page.getByRole("button", { name: "Connect line input", exact: true });
  await connect.click();
  await expect.poll(requestCount).toBe(1);
  await page.getByRole("button", { name: "Cancel line input connection" }).click();
  await connect.click();
  await expect.poll(requestCount).toBe(2);
  expect(await page.evaluate(async () => {
    const requests = (window as Window & { captureRequests: (() => MediaStreamTrack)[] }).captureRequests;
    const late = requests[0]();
    await Promise.resolve();
    return late.readyState;
  })).toBe("ended");
  await expect(page.getByRole("button", { name: "Cancel line input connection" })).toBeVisible();
  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await connect.click();
  await expect.poll(requestCount).toBe(3);
  await page.evaluate(() => { (window as Window & { captureRequests: (() => MediaStreamTrack)[] }).captureRequests[2](); });
  await expect(page.getByRole("button", { name: "Disconnect line input" })).toBeVisible();
});

test("previews a deck on a separate headphone output without sending it to the master", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", { value: async () => [
      { kind: "audiooutput", deviceId: "speakers", label: "Studio speakers" },
      { kind: "audiooutput", deviceId: "phones", label: "Studio headphones" },
    ] });
    Object.defineProperty(AudioContext.prototype, "setSinkId", { value: async () => {} });
    Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", { value: async function (this: HTMLMediaElement, deviceId: string) {
      Object.assign(window, { cueDevice: deviceId, cueStream: this.srcObject });
    } });
  });
  await page.reload();
  const deck = page.getByRole("region", { name: "Deck A" });
  await deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "cue.wav", mimeType: "audio/wav", buffer: tone(440) });
  await page.getByRole("slider", { name: "Crossfader", exact: true }).press("End");
  await page.getByText("DJ audio devices", { exact: true }).click();
  await expect(page.getByLabel("Headphone cue device")).toBeDisabled();
  await page.getByLabel("DJ playback device").selectOption("speakers");
  await page.getByRole("button", { name: "Apply DJ output" }).click();
  await expect(page.getByLabel("Headphone cue device").locator('option[value="speakers"]')).toHaveCount(0);
  await page.getByLabel("Headphone cue device").selectOption("phones");
  await page.getByRole("button", { name: "Enable headphone cue" }).click();
  await expect(page.getByRole("button", { name: "Cue Deck A", exact: true })).toBeEnabled();
  await expect(page.getByLabel("DJ playback device")).toBeDisabled();
  await page.getByRole("button", { name: "Cue Deck A", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cue Deck A", exact: true })).toHaveAttribute("aria-pressed", "true");
  const phones = page.getByRole("button", { name: "Headphones Deck A" });
  await expect(phones).toHaveAttribute("aria-pressed", "true");
  await phones.click();
  await expect(page.getByRole("button", { name: "Cue Deck A", exact: true })).toHaveAttribute("aria-pressed", "false");
  await phones.click();
  await expect(page.getByRole("button", { name: "Cue Deck A", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("slider", { name: "Headphone cue level" }).press("End");
  await deck.getByRole("button", { name: "Play Deck A" }).click();
  const cuePeak = await page.evaluate(async () => {
    const { cueDevice, cueStream } = window as Window & { cueDevice: string; cueStream: MediaStream };
    if (cueDevice !== "phones") throw new Error("Unexpected headphone output " + cueDevice);
    const context = new AudioContext();
    await context.resume();
    const meter = context.createAnalyser();
    context.createMediaStreamSource(cueStream).connect(meter);
    const frame = new Float32Array(meter.fftSize);
    let peak = 0;
    for (let i = 0; i < 20 && peak < 0.01; ++i) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      meter.getFloatTimeDomainData(frame);
      peak = frame.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), peak);
    }
    await context.close();
    return peak;
  });
  expect(cuePeak).toBeGreaterThan(0.08);
  const master = page.getByLabel("Master output level", { exact: true });
  await expect.poll(async () => Number(await master.getAttribute("value"))).toBeLessThan(0.001);
  await page.getByRole("button", { name: "Record mix", exact: true }).click();
  const stop = page.getByRole("button", { name: "Stop mix recording" });
  await expect(stop).toBeEnabled();
  const position = deck.getByRole("slider", { name: "Deck A position" });
  const recordingStarted = Number(await position.inputValue());
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(recordingStarted + 0.3);
  await stop.click();
  const mix = page.getByRole("link", { name: "Download mix" });
  await expect(mix).toBeVisible();
  const recordedPeak = await mix.evaluate(async (element: HTMLAnchorElement) => {
    const context = new OfflineAudioContext(1, 128, 16000);
    const data = await (await fetch(element.href)).arrayBuffer();
    const samples = (await context.decodeAudioData(data)).getChannelData(0);
    return samples.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), 0);
  });
  expect(recordedPeak).toBeLessThan(0.001);
  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { cueStream: MediaStream }).cueStream.getAudioTracks()[0].readyState)).toBe("ended");
});

test("taps tempo, aligns hot cues and shifts loops without moving the master crossfader", async ({ page }) => {
  const a = page.getByRole("region", { name: "Deck A" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "tap-test.wav", mimeType: "audio/wav", buffer: tone(440) });
  const tap = a.getByRole("button", { name: "Tap tempo" });
  await expect(tap).toBeEnabled();
  const originalClock = await page.evaluateHandle(() => performance.now);
  try {
    for (const time of [10000, 10500, 11000, 11500]) {
      await page.evaluate((at) => { performance.now = () => at; }, time);
      await tap.click();
    }
  } finally {
    await page.evaluate((now) => { performance.now = now; }, originalClock);
    await originalClock.dispose();
  }
  await expect(a.getByLabel("Deck A track BPM")).toHaveValue("120");

  const position = a.getByRole("slider", { name: "Deck A position" });
  await position.fill("0.2");
  await a.getByRole("button", { name: "Set beat at playhead" }).click();
  await expect(a.getByText("Beat grid aligned")).toBeVisible();
  await position.fill("0.36");
  await a.getByRole("button", { name: "Set cue 1" }).click();
  await position.press("Home");
  await a.getByRole("button", { name: "Jump to cue 1" }).click();
  await expect(position).toHaveValue("0.2");
  const saved = page.waitForEvent("download");
  await a.getByRole("button", { name: "Save Deck A hot cues for Eidolarium" }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/ markers\.csv$/);
  const csv = Buffer.concat(await (await file.createReadStream()).toArray()).toString("utf8");
  expect(csv).toBe("time,name\n0.2,Cue 1\n");
  await a.getByLabel("Deck A loop length").selectOption("2");
  await a.getByRole("button", { name: "Loop Deck A" }).click();
  await a.getByRole("button", { name: "Loop forward" }).click();
  await expect(position).toHaveValue("1.2");
  await a.getByRole("button", { name: "Loop back" }).click();
  await expect(position).toHaveValue("0.2");
  await page.getByRole("combobox", { name: "Crossfader curve" }).selectOption("sharp");
  await expect(page.getByRole("slider", { name: "Crossfader", exact: true })).toHaveValue("0");
});

test("loads both decks, syncs tempo, recalls a hot cue and records the master mix", async ({ page }) => {
  // Deck analysis, real-time recording, download, and navigation share one budget.
  test.setTimeout(120_000);
  const a = page.getByRole("region", { name: "Deck A" });
  const b = page.getByRole("region", { name: "Deck B" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "one.wav", mimeType: "audio/wav", buffer: tone(440) });
  await b.getByLabel("Load audio for Deck B").setInputFiles({ name: "two.wav", mimeType: "audio/wav", buffer: tone(660) });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await expect(b.getByRole("button", { name: "Play Deck B" })).toBeEnabled();
  await a.getByLabel("Deck A track BPM").fill("120");
  await a.getByLabel("Deck A track BPM").press("Enter");
  await b.getByLabel("Deck B track BPM").fill("100");
  await b.getByLabel("Deck B track BPM").press("Enter");
  await b.getByRole("button", { name: "Sync to Deck A" }).click();
  await expect(b.getByLabel("Deck B effective BPM")).toHaveText("120.0 BPM");

  const position = a.getByRole("slider", { name: "Deck A position" });
  await position.press("ArrowRight");
  await a.getByRole("button", { name: "Set cue 1" }).click();
  await position.press("Home");
  await a.getByRole("button", { name: "Jump to cue 1" }).click();
  expect(Number(await position.inputValue())).toBeGreaterThan(0);
  await a.getByLabel("Deck A loop length").selectOption("4");
  await a.getByRole("button", { name: "Loop Deck A" }).click();
  await expect(a.getByRole("button", { name: "Loop Deck A" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("slider", { name: "Crossfader" }).press("Home");
  await page.getByRole("button", { name: "Record mix" }).click();
  await a.getByRole("button", { name: "Play Deck A" }).click();
  await b.getByRole("button", { name: "Play Deck B" }).click();
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0.65);
  await page.getByRole("button", { name: "Stop mix recording" }).click();
  const recording = page.getByRole("link", { name: "Download mix" });
  const [download] = await Promise.all([page.waitForEvent("download"), recording.click()]);
  const bytes = await readFile((await download.path())!);
  const result = await page.evaluate(async (encodedRecording) => {
    const ctx = new OfflineAudioContext(1, 128, 16000);
    const samples = Uint8Array.from(atob(encodedRecording), (byte) => byte.charCodeAt(0));
    const audio = await ctx.decodeAudioData(samples.buffer);
    const channel = audio.getChannelData(0);
    const powerAt = (hz: number) => {
      let real = 0, imaginary = 0;
      for (let i = 0; i < channel.length; i++) {
        const phase = 2 * Math.PI * i * hz / audio.sampleRate;
        real += channel[i] * Math.cos(phase);
        imaginary += channel[i] * Math.sin(phase);
      }
      return Math.hypot(real, imaginary) / channel.length;
    };
    return { duration: audio.duration, left: powerAt(440), right: powerAt(660 * 1.2) };
  }, bytes.toString("base64"));
  expect(result.duration).toBeGreaterThan(0.5);
  expect(result.left).toBeGreaterThan(0.025);
  expect(result.right).toBeLessThan(result.left / 10);

  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("region", { name: "Library explorer" })).toBeVisible();
  await page.getByRole("link", { name: "Studio", exact: true }).click();
  await expect(page.getByRole("link", { name: "Studio", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(recording).toBeVisible();
});

test("browses a disposable library and loads a real streamed track into a deck", async ({ page }) => {
  const listing = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/browse" && response.ok());
  await page.getByRole("button", { name: "Browse folders" }).click();
  const directory = await (await listing).json();
  const root = directory.path || directory.entries.find((entry: { is_dir: boolean }) => entry.is_dir)?.path;
  expect(basename(root)).toBe("library");
  expect(basename(dirname(root))).toMatch(/^audiotheca-browser-/);
  const filename = "DJ library tone.opus";
  const clip = await readFile(join(__dirname, "fixtures", "library-tone.opus"));
  await writeFile(join(root, filename), clip);
  const library = page.getByRole("region", { name: "DJ library" });
  await library.getByRole("searchbox", { name: "Search library audio" }).fill("DJ library tone");
  await library.getByRole("button", { name: "Search", exact: true }).click();
  await library.getByRole("button", { name: `Load ${filename} to Deck B` }).click();
  const deck = page.getByRole("region", { name: "Deck B" });
  await expect(deck.getByText(filename, { exact: true })).toBeVisible();
  await deck.getByRole("button", { name: "Play Deck B" }).click();
  await expect.poll(async () => Number(await deck.getByRole("slider", { name: "Deck B position" }).inputValue())).toBeGreaterThan(0.1);
});

test("runs a Workstation command when DJ mode was opened directly", async ({ page }) => {
  await page.reload();
  await expect(page.getByRole("region", { name: "DJ mode", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("add audio track");
  await page.getByRole("option", { name: "Add audio track Studio", exact: true }).click();
  await expect(page.getByRole("link", { name: "Workstation", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: /^Audio \d+ ·/ })).toBeVisible();
});

test("DJ surface layouts rearrange the live controls without resetting the decks", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const surface = page.getByLabel("DJ surface");
  const a = page.getByRole("region", { name: "Deck A" });
  const b = page.getByRole("region", { name: "Deck B" });
  const mixer = page.getByRole("region", { name: "DJ mixer" });
  const crossfader = mixer.getByRole("slider", { name: "Crossfader" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "surface.wav", mimeType: "audio/wav", buffer: tone(440) });
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await a.getByRole("button", { name: "Set cue 1" }).click();
  await crossfader.press("Home");

  await expect(surface).toHaveValue("dual-decks");
  expect((await mixer.boundingBox())!.y).toBeGreaterThan((await a.boundingBox())!.y);
  expect((await b.boundingBox())!.x).toBeGreaterThan((await a.boundingBox())!.x);

  await surface.selectOption("club-mixer");
  const clubMixer = (await mixer.boundingBox())!;
  expect(clubMixer.y).toBeCloseTo((await a.boundingBox())!.y, 0);
  expect(clubMixer.x).toBeGreaterThan((await a.boundingBox())!.x);
  expect(clubMixer.x).toBeLessThan((await b.boundingBox())!.x);

  await surface.selectOption("performance-pads");
  expect((await mixer.boundingBox())!.y).toBeLessThan((await a.boundingBox())!.y);
  expect((await b.boundingBox())!.y).toBeGreaterThan((await a.boundingBox())!.y);
  await expect(a.getByText("surface.wav")).toBeVisible();
  await expect(a.getByRole("button", { name: "Jump to cue 1" })).toBeVisible();
  await expect(crossfader).toHaveValue("-1");

  await page.setViewportSize({ width: 390, height: 844 });
  await surface.scrollIntoViewIfNeeded();
  await expect(surface).toBeInViewport();
  expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(390);
  await page.reload();
  await expect(page.getByLabel("DJ surface")).toHaveValue("performance-pads");
});

type MidiFixture = {
  send: (status: number, number: number, value: number, spare?: boolean) => void;
  disconnect: () => void;
  reconnect: () => void;
  requests: () => number;
};

async function fakeMidi(page: Page, denied = false) {
  await page.addInitScript((reject) => {
    type Port = {
      id: string;
      name: string;
      state: string;
      onmidimessage: ((event: { data: Uint8Array }) => void) | null;
    };
    const main: Port = { id: "main", name: "Main controller", state: "connected", onmidimessage: null };
    const spare: Port = { id: "spare", name: "Other controller", state: "connected", onmidimessage: null };
    const access = { inputs: new Map([[main.id, main], [spare.id, spare]]), onstatechange: null as null | (() => void) };
    let requestCount = 0;
    Object.defineProperty(navigator, "requestMIDIAccess", {
      configurable: true,
      value: async () => {
        requestCount++;
        if (reject) throw new DOMException("MIDI permission denied", "NotAllowedError");
        return access;
      },
    });
    const fixture: MidiFixture = {
      send: (status, number, value, fromSpare) => {
        (fromSpare ? spare : main).onmidimessage?.({ data: Uint8Array.of(status, number, value) });
      },
      disconnect: () => {
        main.state = spare.state = "disconnected";
        access.inputs.delete(main.id);
        access.onstatechange?.();
      },
      reconnect: () => {
        main.state = "connected";
        access.inputs.set(main.id, main);
        access.onstatechange?.();
      },
      requests: () => requestCount,
    };
    (window as Window & { djMidiFixture: MidiFixture }).djMidiFixture = fixture;
  }, denied);
  await page.reload();
  await page.getByText("MIDI controller", { exact: true }).click();
}

const sendMidi = (page: Page, status: number, control: number, value: number, spare = false) =>
  page.evaluate(([status, control, value, spare]) => {
    (window as Window & { djMidiFixture: MidiFixture }).djMidiFixture.send(status, control, value, !!spare);
  }, [status, control, value, spare ? 1 : 0]);

test("learns device-specific CC and note mappings that operate live decks and mix audio", async ({ page }) => {
  await fakeMidi(page);
  const midi = page.locator(".dj-midi");
  const deck = page.getByRole("region", { name: "Deck A" });
  const fader = page.getByRole("slider", { name: "Crossfader" });
  const meter = page.getByRole("meter", { name: "Master output level" });
  const position = deck.getByRole("slider", { name: "Deck A position" });
  const loop = deck.getByRole("button", { name: "Loop Deck A" });
  expect(await page.evaluate(() => (window as Window & { djMidiFixture: MidiFixture }).djMidiFixture.requests())).toBe(0);
  await midi.getByRole("button", { name: "Enable MIDI" }).click();
  await expect(midi.getByRole("status")).toContainText("Main controller");

  async function learn(target: string, status: number, control: number, value = 127) {
    await midi.getByLabel("Control to map").selectOption({ label: target });
    await midi.getByRole("button", { name: "Learn control", exact: true }).click();
    await expect(midi.getByText("Learning " + target)).toBeVisible();
    await sendMidi(page, status, control, value);
    await expect(midi.getByText("Mapping set for " + target + ".")).toBeVisible();
    await expect(midi.getByText(/Main controller · Channel/)).toBeVisible();
    await sendMidi(page, status, control, 0);
  }

  await deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "mapped.wav", mimeType: "audio/wav", buffer: tone(440) });
  await expect(deck.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await deck.getByLabel("Deck A track BPM").fill("120");
  await deck.getByLabel("Deck A track BPM").press("Enter");

  await learn("Crossfader", 0xb1, 27, 0);
  await sendMidi(page, 0xb1, 27, 127, true);
  await expect(fader).toHaveValue("-1");
  await sendMidi(page, 0xb0, 27, 127);
  await expect(fader).toHaveValue("-1");

  await learn("Deck A play/pause", 0x92, 40);
  await expect(deck.getByRole("button", { name: "Play Deck A" })).toBeEnabled();
  await sendMidi(page, 0x92, 40, 127);
  await expect(deck.getByRole("button", { name: "Pause Deck A" })).toBeEnabled();
  await expect.poll(() => meter.evaluate((element: HTMLMeterElement) => element.value)).toBeGreaterThan(0.05);
  await sendMidi(page, 0xb1, 27, 127);
  await expect(fader).toHaveValue("1");
  await expect.poll(() => meter.evaluate((element: HTMLMeterElement) => element.value)).toBeLessThan(0.005);
  await sendMidi(page, 0x82, 40, 31);
  await sendMidi(page, 0x92, 40, 127);
  await expect(deck.getByRole("button", { name: "Play Deck A" })).toBeEnabled();

  await learn("Deck A cue 1", 0x92, 41);
  await position.press("Home");
  await position.press("ArrowRight");
  await expect(deck.getByRole("button", { name: "Set cue 1" })).toBeEnabled();
  await sendMidi(page, 0x92, 41, 127);
  await expect(deck.getByRole("button", { name: "Jump to cue 1" })).toBeEnabled();
  await position.press("Home");
  await sendMidi(page, 0x92, 41, 0);
  await sendMidi(page, 0x92, 41, 127);
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0);

  await learn("Deck A loop", 0xb2, 30);
  await expect(loop).toHaveAttribute("aria-pressed", "false");
  await sendMidi(page, 0xb2, 30, 127);
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await sendMidi(page, 0xb2, 30, 127);
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await sendMidi(page, 0xb2, 30, 0);
  await sendMidi(page, 0xb2, 30, 127);
  await expect(loop).toHaveAttribute("aria-pressed", "false");

  await page.evaluate(() => (window as Window & { djMidiFixture: MidiFixture }).djMidiFixture.disconnect());
  await expect(midi.getByRole("status")).toContainText("Connect a MIDI controller");
  await sendMidi(page, 0xb1, 27, 0);
  await expect(fader).toHaveValue("1");
  await page.evaluate(() => (window as Window & { djMidiFixture: MidiFixture }).djMidiFixture.reconnect());
  await expect(midi.getByRole("status")).toContainText("Main controller");
  await sendMidi(page, 0xb1, 27, 64);
  await expect(fader).toHaveValue("0");

  await page.getByRole("link", { name: "Workstation", exact: true }).click();
  await expect(page.getByRole("link", { name: "Workstation", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(midi).toBeHidden();
  await sendMidi(page, 0xb1, 27, 127);
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await expect(fader).toHaveValue("0");
  await expect(midi.getByRole("button", { name: "Enable MIDI" })).toBeEnabled();

  await page.reload();
  await page.getByText("MIDI controller", { exact: true }).click();
  await expect(midi.getByText("Main controller · Channel 2 · CC 27")).toBeVisible();
  await midi.getByRole("button", { name: "Enable MIDI" }).click();
  await expect(midi.getByRole("status")).toContainText("Main controller");
  await sendMidi(page, 0xb1, 27, 0);
  await expect(fader).toHaveValue("-1");
  await midi.getByRole("button", { name: "Remove mapping" }).click();
  await sendMidi(page, 0xb1, 27, 127);
  await expect(fader).toHaveValue("-1");
});

test("MIDI permission denial leaves the onscreen controls available", async ({ page }) => {
  await fakeMidi(page, true);
  const midi = page.locator(".dj-midi");
  await midi.getByRole("button", { name: "Enable MIDI" }).click();
  await expect(midi.getByRole("status")).toContainText("MIDI permission denied");
  await expect(midi.getByRole("button", { name: "Learn control" })).toBeDisabled();
  const fader = page.getByRole("slider", { name: "Crossfader" });
  await fader.press("End");
  await expect(fader).toHaveValue("1");
});

test("adds a recorded DJ mix to the Workstation and reopens the saved audio clip", async ({ page }) => {
  await page.reload();
  const dj = page.getByRole("region", { name: "DJ mode", exact: true });
  const a = dj.getByRole("region", { name: "Deck A" });
  const workstation = page.getByRole("link", { name: "Workstation", exact: true });
  await expect(workstation).not.toHaveAttribute("aria-current", "page");
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "recorded tone.wav", mimeType: "audio/wav", buffer: tone(440) });
  await dj.getByRole("button", { name: "Record mix", exact: true }).click();
  await a.getByRole("button", { name: "Play Deck A" }).click();
  const position = a.getByRole("slider", { name: "Deck A position" });
  await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0.5);
  await dj.getByRole("button", { name: "Stop mix recording" }).click();

  const send = dj.getByRole("button", { name: "Add mix to Workstation timeline" });
  await expect(dj.getByText(/The recording is ready to add to the Workstation/)).toBeVisible();
  await expect(dj.getByRole("link", { name: "Download mix" })).toBeVisible();
  await expect(workstation).not.toHaveAttribute("aria-current", "page");
  let downloads = 0;
  page.on("download", () => downloads++);
  await send.click();

  const studio = page.getByRole("region", { name: "Studio", exact: true });
  const clip = studio.getByRole("button", { name: /^Clip Audiotheca DJ mix\.(webm|m4a|ogg),/ });
  await expect(workstation).toHaveAttribute("aria-current", "page");
  await expect(clip).toHaveCount(1);
  await expect(clip).toBeVisible();
  await expect(studio.getByRole("heading", { name: /^Audiotheca DJ mix\.(webm|m4a|ogg)$/ })).toBeVisible();
  await expect(studio.getByText("Autosaved on this device", { exact: true })).toBeVisible();
  expect(downloads).toBe(0);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(clip).toHaveCount(1);
  await expect(clip).toBeVisible();
});

test("restores track cues and tempo, zooms the waveform and jumps by beats", async ({ page }) => {
  const deck = page.getByRole("region", { name: "Deck A" });
  const track = { name: "remember-cues.wav", mimeType: "audio/wav", buffer: tone(440) };
  const load = () => deck.getByLabel("Load audio for Deck A").setInputFiles(track);
  const bpm = deck.getByLabel("Deck A track BPM");
  const waveform = deck.getByRole("slider", { name: "Deck A position" });
  await load();
  await bpm.fill("120");
  await bpm.press("Enter");
  await waveform.fill("0.5");
  await deck.getByRole("button", { name: "Set cue 1" }).click();
  await page.reload();
  await load();
  await expect(bpm).toHaveValue("120");
  await deck.getByRole("button", { name: "Jump to cue 1" }).click();
  await expect(waveform).toHaveValue("0.5");
  const full = Number(await waveform.getAttribute("max"));
  await expect(deck.getByRole("img", { name: "Deck A waveform, 8 seconds across" })).toBeVisible();
  await deck.getByRole("button", { name: "Zoom in waveform" }).click();
  await expect(deck.getByRole("img", { name: "Deck A waveform, 4 seconds across" })).toBeVisible();
  await deck.getByRole("button", { name: "Zoom out waveform" }).click();
  await deck.getByRole("button", { name: "Zoom out waveform" }).click();
  await expect(deck.getByRole("img", { name: "Deck A waveform, 16 seconds across" })).toBeVisible();
  // Zooming the detail view leaves the whole-track position control alone.
  expect(Number(await waveform.getAttribute("max"))).toBe(full);
  await deck.getByRole("button", { name: "Forward 4 beats" }).click();
  await expect(waveform).toHaveValue("2.5");
  await deck.getByRole("button", { name: "Cue transport" }).click();
  // Pressing CUE again on a stopped deck at its cue point must not start playback.
  await deck.getByRole("button", { name: "Cue transport" }).click();
  await expect(deck.getByRole("button", { name: "Play Deck A" })).toBeVisible();
  await expect(waveform).toHaveValue("2.5");
  await deck.getByRole("button", { name: "Play Deck A" }).click();
  await expect(deck.getByRole("button", { name: "Pause Deck A" })).toBeVisible();
  await deck.getByRole("button", { name: "Cue transport" }).click();
  await expect(deck.getByRole("button", { name: "Play Deck A" })).toBeVisible();
  await expect(waveform).toHaveValue("2.5");
});

function groove() {
  // A C major chord with a click on every beat at 120 BPM.
  const rate = 22_050;
  const frames = rate * 10;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  const notes = [130.81, 261.63, 329.63, 392];
  for (let i = 0; i < frames; i++) {
    let sample = 0;
    for (const note of notes) sample += Math.sin(i * Math.PI * 2 * note / rate) * 0.12;
    const sinceBeat = i % (rate / 2);
    if (sinceBeat < 400) sample += Math.exp(-sinceBeat / 80) * Math.sin(sinceBeat * 0.9) * 0.6;
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32000), 44 + i * 2);
  }
  return wav;
}

test("detects tempo, beat grid and key, and drives key lock, faders, kills, echo and loop sizes", async ({ page }) => {
  const deck = page.getByRole("region", { name: "Deck A" });
  await deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "groove.wav", mimeType: "audio/wav", buffer: groove() });
  await expect(deck.getByLabel("Deck A track BPM")).toHaveValue(/^1(19\.\d+|20(\.\d+)?)$/);
  await expect(deck.getByText("Beat grid aligned")).toBeVisible();
  const key = deck.getByLabel("Deck A key");
  await expect(key).toHaveText("8B · C");

  const keyLock = deck.getByRole("button", { name: /^Key lock/ });
  await expect(keyLock).toBeEnabled();
  await deck.getByLabel("Deck A speed range").selectOption("8");
  await expect(deck.getByRole("slider", { name: "Deck A speed" })).toHaveAttribute("max", "1.08");
  await deck.getByRole("slider", { name: "Deck A speed" }).fill("1.06");
  await expect(key).toHaveText("3B · D♭");
  await keyLock.click();
  await expect(deck.getByRole("button", { name: "Key lock on" })).toHaveAttribute("aria-pressed", "true");
  await expect(key).toHaveText("8B · C");
  await deck.getByRole("button", { name: "Reset speed" }).click();
  await expect(deck.getByText("±0.00%")).toBeVisible();

  const mixer = page.getByRole("region", { name: "Channel A" });
  await mixer.getByRole("slider", { name: "Deck A volume" }).fill("0.4");
  await expect(mixer.getByText("40%", { exact: true })).toBeVisible();
  await mixer.getByRole("button", { name: "Kill Deck A low" }).click();
  await expect(mixer.getByRole("button", { name: "Kill Deck A low" })).toHaveAttribute("aria-pressed", "true");
  await expect(mixer.getByText("Killed", { exact: true })).toBeVisible();
  await mixer.getByRole("slider", { name: "Deck A echo amount" }).fill("0.5");
  await mixer.getByLabel("Deck A echo time").selectOption("0.5");
  await expect(mixer.getByText("50%", { exact: true })).toBeVisible();

  await deck.getByRole("button", { name: "Halve Deck A loop" }).click();
  await expect(deck.getByLabel("Deck A loop length")).toHaveValue("2");
  await deck.getByLabel("Deck A loop length").selectOption("0.25");
  await expect(deck.getByRole("button", { name: "Halve Deck A loop" })).toBeDisabled();
  await deck.getByRole("button", { name: "Loop Deck A" }).click();
  await deck.getByRole("button", { name: "Double Deck A loop" }).click();
  await expect(deck.getByLabel("Deck A loop length")).toHaveValue("0.5");

  await deck.getByRole("button", { name: "Play Deck A" }).click();
  await expect.poll(async () => Number(await page.getByLabel("Deck A level").getAttribute("value"))).toBeGreaterThan(0.01);
  await deck.getByRole("button", { name: "Pause Deck A" }).click();
});

test("refuses tracks too long to hold in memory before decoding them", async ({ page }) => {
  const deck = page.getByRole("region", { name: "Deck A" });
  // Seventy minutes of 8 kHz, 8-bit silence: small on disk, but over a gigabyte once decoded.
  const rate = 8_000;
  const frames = rate * 70 * 60;
  const wav = Buffer.alloc(44 + frames, 128);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames, 40);
  await deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "long-set.wav", mimeType: "audio/wav", buffer: wav });
  await expect(page.getByRole("alert")).toContainText(/Decks hold up to \d+ minutes of audio/);
  await expect(deck.getByText("No track loaded")).toBeVisible();
});

test("auto-levels tracks on load and keeps mixer settings across loads", async ({ page }) => {
  const deck = page.getByRole("region", { name: "Deck A" });
  const load = () => deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "groove.wav", mimeType: "audio/wav", buffer: groove() });
  await load();
  const channel = page.getByRole("region", { name: "Channel A" });
  const trim = channel.getByRole("slider", { name: "Deck A trim" });
  await expect(trim).not.toHaveValue("0");
  await channel.getByRole("button", { name: "Kill Deck A low" }).click();
  await channel.getByRole("slider", { name: "Deck A filter" }).fill("-0.5");
  await page.getByLabel("Auto-level tracks").uncheck();
  await load();
  await expect(trim).toHaveValue("0");
  await expect(channel.getByRole("button", { name: "Kill Deck A low" })).toHaveAttribute("aria-pressed", "true");
  await expect(channel.getByRole("slider", { name: "Deck A filter" })).toHaveValue("-0.5");
  await page.reload();
  await expect(page.getByLabel("Auto-level tracks")).not.toBeChecked();
});

test("mixer knobs turn by dragging up and return to rest on double-click", async ({ page }) => {
  const deck = page.getByRole("region", { name: "Deck A" });
  await deck.getByLabel("Load audio for Deck A").setInputFiles({ name: "knob.wav", mimeType: "audio/wav", buffer: tone(440) });
  const channel = page.getByRole("region", { name: "Channel A" });
  const high = channel.getByRole("slider", { name: "Deck A high EQ" });
  await expect(high).toBeEnabled();
  await high.scrollIntoViewIfNeeded();
  const box = (await high.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 4 });
  await page.mouse.up();
  expect(Number(await high.inputValue())).toBeGreaterThan(0);
  await high.dblclick();
  await expect(high).toHaveValue("0");
  await high.press("ArrowDown");
  await expect(high).toHaveValue("-1");
  await expect(channel.getByText("−1 dB", { exact: true })).toBeVisible();
});

test("plays decks past B from the keyboard after choosing their pair", async ({ page }) => {
  await page.getByLabel("Number of decks").selectOption("4");
  const a = page.getByRole("region", { name: "Deck A" });
  const c = page.getByRole("region", { name: "Deck C" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "a.wav", mimeType: "audio/wav", buffer: groove() });
  await c.getByLabel("Load audio for Deck C").setInputFiles({ name: "c.wav", mimeType: "audio/wav", buffer: groove() });
  await expect(a.getByText("Beat grid aligned")).toBeVisible();
  await expect(c.getByText("Beat grid aligned")).toBeVisible();
  const keys = page.locator(".dj-keys");
  await expect(keys.locator("summary")).toContainText("Decks A and B");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("x");
  await expect(keys.locator("summary")).toContainText("Decks C and D");
  await page.keyboard.press("q");
  await expect(c.getByRole("button", { name: "Pause Deck C" })).toBeVisible();
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeVisible();
  await page.keyboard.press("q");
  await page.keyboard.press("z");
  await expect(keys.locator("summary")).toContainText("Decks A and B");
  await page.keyboard.press("q");
  await expect(a.getByRole("button", { name: "Pause Deck A" })).toBeVisible();
  await expect(c.getByRole("button", { name: "Play Deck C" })).toBeVisible();
  await page.keyboard.press("q");
});

test("plays decks from the keyboard and shows the beat phase between them", async ({ page }) => {
  const a = page.getByRole("region", { name: "Deck A" });
  const b = page.getByRole("region", { name: "Deck B" });
  await a.getByLabel("Load audio for Deck A").setInputFiles({ name: "a.wav", mimeType: "audio/wav", buffer: groove() });
  await b.getByLabel("Load audio for Deck B").setInputFiles({ name: "b.wav", mimeType: "audio/wav", buffer: groove() });
  await expect(a.getByText("Beat grid aligned")).toBeVisible();
  await expect(b.getByText("Beat grid aligned")).toBeVisible();
  await expect(page.getByLabel("Beat phase")).toHaveText("In phase");
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("1");
  await expect(a.getByRole("button", { name: "Jump to cue 1" })).toBeVisible();
  await page.keyboard.press("q");
  await expect(a.getByRole("button", { name: "Pause Deck A" })).toBeVisible();
  await expect(a.getByText(/^\d+\.[1-4]$/)).toBeVisible();
  await page.keyboard.press("q");
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeVisible();
  await expect(page.getByLabel("Beat phase")).not.toHaveText("Needs a beat grid on both decks");
  // Typing in a field must not drive the decks.
  await a.getByLabel("Deck A track BPM").press("q");
  await expect(a.getByRole("button", { name: "Play Deck A" })).toBeVisible();
});
