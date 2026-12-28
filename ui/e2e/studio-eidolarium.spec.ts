import { expect, test, type Locator, type Page } from "@playwright/test";

/** Plays Eidolarium's side of the pairing in the page: answers the offer, receive-only. */
async function answer(page: Page, offer: string) {
  return page.evaluate(async (text) => {
    const peer = new RTCPeerConnection({ iceServers: [] });
    (window as unknown as { receivers: RTCPeerConnection[] }).receivers ??= [];
    (window as unknown as { receivers: RTCPeerConnection[] }).receivers.push(peer);
    await peer.setRemoteDescription(JSON.parse(text));
    await peer.setLocalDescription(await peer.createAnswer());
    await new Promise<void>((resolve) => {
      if (peer.iceGatheringState === "complete") return resolve();
      peer.addEventListener("icegatheringstatechange", () => peer.iceGatheringState === "complete" && resolve());
      setTimeout(resolve, 5000);
    });
    return JSON.stringify(peer.localDescription);
  }, offer);
}

async function pair(page: Page, panel: Locator) {
  await panel.getByRole("button", { name: "Create offer" }).first().click();
  const offer = await panel.getByRole("textbox", { name: "Offer for Eidolarium" }).inputValue();
  const sdp = JSON.parse(offer).sdp as string;
  expect(sdp.match(/^m=/gm)).toHaveLength(1);
  expect(sdp).toContain("a=sendonly");
  await panel.getByRole("textbox", { name: "Answer from Eidolarium" }).fill(await answer(page, offer));
  await panel.getByRole("button", { name: "Connect" }).click();
  await expect(panel.getByRole("status").first()).toHaveText("Sending", { timeout: 15_000 });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
});

test("sends the Studio master to Eidolarium and reroutes it live", async ({ page }) => {
  const panel = page.getByLabel("Studio", { exact: true }).locator("details.eidolarium-sends");
  await panel.getByText("Send to Eidolarium", { exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Send 1 source" })).toHaveValue("master");
  await pair(page, panel);
  await expect(panel.getByText("1 send live")).toBeVisible();
  await panel.getByRole("combobox", { name: "Send 1 source" }).selectOption("monitor");
  await expect(panel.getByRole("status").first()).toHaveText("Sending");
  await panel.getByRole("button", { name: "Stop send" }).click();
  await expect(panel.getByRole("status").first()).toHaveText("Stopped");
  await page.reload();
  await panel.getByText("Send to Eidolarium", { exact: true }).click();
  await expect(panel.getByRole("combobox", { name: "Send 1 source" })).toHaveValue("monitor");
});

test("sends a DJ deck and the master as two separate sends", async ({ page }) => {
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  const panel = page.getByLabel("DJ mode").locator("details.eidolarium-sends");
  await panel.getByText("Send to Eidolarium", { exact: true }).click();
  await panel.getByRole("button", { name: "Add send" }).click();
  await panel.getByRole("combobox", { name: "Send 2 source" }).selectOption("A:mix");
  await pair(page, panel.locator("li").nth(1));
  await expect(panel.getByText("1 send live")).toBeVisible();
  await panel.getByRole("button", { name: "Remove" }).first().click();
  await expect(panel.getByRole("combobox", { name: "Send 1 source" })).toHaveValue("A:mix");
});

async function fakeMidi(page: Page) {
  await page.addInitScript(() => {
    const sent: { data: number[]; at?: number }[] = [];
    (window as unknown as { midiSent: typeof sent }).midiSent = sent;
    const output = { id: "virtual-1", name: "Eidolarium in", send: (data: number[], at?: number) => sent.push({ data: [...data], at }) };
    Object.defineProperty(navigator, "requestMIDIAccess", {
      value: async () => ({ outputs: new Map([[output.id, output]]), inputs: new Map(), onstatechange: null }),
    });
  });
  await page.reload();
}

test("sends MIDI clock and time code from the Studio transport", async ({ page }) => {
  await fakeMidi(page);
  const panel = page.getByLabel("Studio", { exact: true }).locator("details", { hasText: "Sync out (MIDI clock and time code)" });
  await panel.getByText("Sync out (MIDI clock and time code)", { exact: true }).click();
  await panel.getByRole("combobox", { name: "MIDI output" }).selectOption({ label: "Eidolarium in" });
  await panel.getByRole("combobox", { name: "Time code" }).selectOption("25");
  await panel.getByRole("button", { name: "Send sync" }).click();
  await expect(panel.getByText("Sending sync")).toBeVisible();
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("button", { name: "Play mix" }).click();
  await page.waitForTimeout(4500);
  await page.getByRole("button", { name: "Pause mix" }).click();
  await page.waitForTimeout(300);
  const status = await page.evaluate(() => (window as unknown as { midiSent: { data: number[] }[] }).midiSent.map((m) => m.data[0]));
  expect(status).toContain(0xfa);
  expect(status.filter((s) => s === 0xf8).length).toBeGreaterThan(24);
  expect(status.filter((s) => s === 0xf1).length).toBeGreaterThan(100);
  expect(status[status.length - 1]).toBe(0xfc);
});

test("mirrors the DJ mixer as MIDI control changes", async ({ page }) => {
  await fakeMidi(page);
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  const panel = page.getByLabel("DJ mode").locator("details", { hasText: "Sync out (MIDI clock and time code)" });
  await panel.getByText("Sync out (MIDI clock and time code)", { exact: true }).click();
  await panel.getByRole("combobox", { name: "MIDI output" }).selectOption({ label: "Eidolarium in" });
  await panel.getByRole("combobox", { name: "Mixer as MIDI CC" }).selectOption("1");
  await panel.getByRole("button", { name: "Send sync" }).click();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { midiSent: { data: number[] }[] }).midiSent.filter((m) => m.data[0] === 0xb0).length)).toBe(17);
  const crossfader = await page.evaluate(() =>
    (window as unknown as { midiSent: { data: number[] }[] }).midiSent.find((m) => m.data[0] === 0xb0 && m.data[1] === 20)?.data);
  expect(crossfader).toEqual([0xb0, 20, 64]);
});

test("saves Studio markers as a cue file Eidolarium can import", async ({ page }) => {
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByText("Layouts", { exact: true }).click();
  await page.getByLabel("Studio layout preset").selectOption("podcast");
  const markers = page.locator('[data-studio-panel="markers"]');
  await markers.getByRole("button", { name: "Add marker" }).click();
  await markers.getByRole("textbox", { name: "Marker name 1" }).fill("Verse, one");
  await markers.getByRole("textbox", { name: "Marker name 1" }).press("Enter");
  const saved = page.waitForEvent("download");
  await markers.getByRole("button", { name: "Save for Eidolarium" }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toMatch(/ markers\.csv$/);
  const text = await (await file.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString("utf8"));
  expect(text).toMatch(/^time,name\n[\d.]+,"Verse, one"\n$/);
  await expect(markers.getByRole("status")).toContainText("Import markers");
});

test("sends Studio tempo and beats as OSC through the server", async ({ page }) => {
  const { createSocket } = await import("node:dgram");
  const socket = createSocket("udp4");
  const received: string[] = [];
  socket.on("message", (data) => received.push(data.subarray(0, data.indexOf(0)).toString()));
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  try {
    await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
    const panel = page.getByLabel("Studio", { exact: true }).locator("details").filter({ hasText: "OSC out" });
    await panel.getByText("OSC out", { exact: true }).click();
    await panel.getByRole("button", { name: "Test server loopback" }).click();
    await expect(panel.getByText(/Server loopback received 5 of 5 messages/)).toBeVisible();
    await panel.getByRole("textbox", { name: "OSC host" }).fill("127.0.0.1");
    await panel.getByRole("textbox", { name: "OSC port" }).fill(String(socket.address().port));
    await panel.getByRole("button", { name: "Save target" }).click();
    await expect(panel.getByText(/OSC goes to 127\.0\.0\.1:/)).toBeVisible();
    await panel.getByRole("button", { name: "Send OSC" }).click();
    await expect.poll(() => received.includes("/prism/bpm"), { timeout: 10_000 }).toBe(true);
    await page.getByRole("button", { name: "Play mix" }).click();
    await expect.poll(() => received.filter((a) => a === "/prism/beat").length, { timeout: 15_000 }).toBeGreaterThan(1);
    await panel.getByRole("button", { name: "Stop OSC" }).click();
  } finally {
    socket.close();
  }
});

test("a late OSC failure cannot stop a restarted send", async ({ page }) => {
  const panel = page.getByLabel("Studio", { exact: true }).locator("details").filter({ hasText: "OSC out" });
  await page.route("**/api/integrations/osc", (route) =>
    route.fulfill({ json: { enabled: true, host: "127.0.0.1", port: 9000 } }));
  let sends = 0;
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/integrations/osc/send", async (route) => {
    if (++sends === 1) {
      await first;
      await route.fulfill({ status: 503, json: { detail: "Old session failed" } });
    } else {
      await route.fulfill({ json: { ok: true, sent: 1 } });
    }
  });
  await panel.getByText("OSC out", { exact: true }).click();
  const start = panel.getByRole("button", { name: "Send OSC" });
  const stop = panel.getByRole("button", { name: "Stop OSC" });
  try {
    await start.click();
    await expect.poll(() => sends).toBe(1);
    await stop.click();
    await start.click();
    await expect(panel.getByRole("status")).toContainText("1 message accepted locally");
    const failed = page.waitForResponse((response) =>
      response.url().endsWith("/api/integrations/osc/send") && response.status() === 503);
    release();
    await (await failed).finished();
    await page.getByRole("button", { name: "Play mix" }).click();
    await expect.poll(() => sends).toBeGreaterThan(2);
    await expect(panel.getByText(/Old session failed/)).toHaveCount(0);
    await stop.click();
  } finally {
    release();
  }
});
