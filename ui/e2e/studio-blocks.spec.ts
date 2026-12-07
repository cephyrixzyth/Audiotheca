import { test, expect } from "@playwright/test";

test.use({
  launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader", "--autoplay-policy=no-user-gesture-required"] },
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.removeItem("audiotheca.studio.prefs");
  });
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
});

test("makes linked copies that share edits, and reverses clips", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByRole("button", { name: "Linked copy" }).click();
  const linked = page.getByRole("button", { name: /^Clip Glass keys.*, linked/ });
  await expect(linked).toHaveCount(2);
  await expect(page.locator(".daw-clip-inspector")).toContainText("Linked with 1 other clip");
  // Reversing one reverses both.
  await page.getByLabel("Reverse", { exact: true }).check();
  await expect(page.getByRole("button", { name: /^Clip Glass keys.*reversed, linked/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Reverse clip");
  await page.getByRole("button", { name: "Unlink" }).click();
  await expect(linked).toHaveCount(0);
});

test("bounces a track in place onto a new audio track", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Low tide/ }).click();
  await page.getByRole("button", { name: "Bounce in place" }).click();
  await expect(page.getByRole("button", { name: /^Clip Low tide \(bounced\)/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Bounce track in place");
  await expect(page.getByRole("button", { name: "Mute Low tide", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("jumps around the session from the map", async ({ page }) => {
  const map = page.getByRole("slider", { name: "Session map" });
  await expect(map).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await map.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const size = await map.evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));
  await map.click({ position: { x: Math.floor(size.width * 0.8), y: Math.floor(size.height / 2) } });
  await expect.poll(() => page.locator(".daw-timeline").evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await map.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => page.locator(".daw-timeline").evaluate((el) => el.scrollLeft)).toBe(0);
});

test("adds the new effects and toggles the master soft clipper", async ({ page }) => {
  await page.getByRole("tab", { name: "Mix" }).click();
  await page.getByRole("combobox", { name: "Add insert to Low tide" }).selectOption("filter");
  await expect(page.getByRole("region", { name: "Filter (sweepable) settings" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Filter (sweepable) settings" })).toContainText("Low-pass");
  await page.getByRole("combobox", { name: "Preset" }).selectOption({ label: "Wobble" });
  await page.getByRole("button", { name: "Save preset", exact: true }).click();
  const savePreset = page.getByRole("dialog", { name: "Save effect preset" });
  await savePreset.getByRole("textbox", { name: "Preset name" }).fill("Slow sweep");
  await savePreset.getByRole("button", { name: "Save preset", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Preset" }).getByRole("option", { name: "★ Slow sweep", exact: true })).toHaveCount(1);
  await page.getByRole("combobox", { name: "Add insert to Glass keys" }).selectOption("resonator");
  await expect(page.getByRole("region", { name: "Resonator settings" })).toBeVisible();
  const soft = page.getByLabel("Soft clip");
  await expect(soft).toBeChecked();
  await soft.uncheck();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Soft clipper off");
});

test("inserts and removes time across every track", async ({ page }) => {
  // The demo's clips start at zero, so a bar inserted at the start pushes them all along.
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("insert a bar");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Clip Low tide, 0:01\.500 to/ })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Command search" }).fill("remove the loop range");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Clip Low tide, 0:00\.000 to/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Remove bar");
});

test("draws a clip volume envelope with curves", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByText("Volume envelope").click();
  const env = page.getByRole("group", { name: /^Volume envelope for Glass keys/ });
  await env.scrollIntoViewIfNeeded();
  const box = (await env.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.1, box.y + box.height * 0.9);
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
  await expect(env).toHaveAttribute("aria-label", /2 points/);
  await page.getByRole("combobox", { name: "Envelope curve" }).selectOption("inOut");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Envelope curve");
  await page.getByRole("slider", { name: "Envelope point 2" }).press("ArrowDown");
  await expect(page.locator(".daw-clip.is-selected .daw-clip-envelope")).toHaveCount(1);
});

test("chokes a track and warps a clip to the beat", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Brush pulse/ }).click();
  await page.getByLabel(/^Choke:/).check();
  await expect(page.getByRole("slider", { name: "Choke fade" })).toBeVisible();
  await page.getByText(/^Warp markers/).click();
  await page.getByRole("button", { name: "Detect transients" }).click();
  await expect(page.getByRole("slider", { name: "Warp marker 1", exact: true })).toBeVisible();
  await page.getByRole("slider", { name: "Warp marker 1", exact: true }).press("ArrowRight");
  await page.getByRole("button", { name: "Apply warp" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Warp", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Remove warp" })).toBeEnabled();
  await page.getByRole("button", { name: "Remove warp" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Remove warp");
});

test("rebinds a shortcut and offers MIDI learn", async ({ page }) => {
  await page.getByText("Keyboard shortcuts").click();
  await page.getByRole("button", { name: "Change shortcut for Reverse clips" }).click();
  await page.keyboard.press("Shift+R");
  await expect(page.locator(".daw-shortcuts")).toContainText("Shift+R now does Reverse clips");
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.keyboard.press("Shift+R");
  await expect(page.getByRole("button", { name: /^Clip Glass keys.*reversed/ })).toBeVisible();
  // A stand-in controller so MIDI learn can be driven without hardware.
  await page.addInitScript(() => {
    const port = { id: "fake", name: "Test controller", onmidimessage: null as null | ((e: { data: Uint8Array }) => void) };
    const access = { inputs: new Map([["fake", port]]), onstatechange: null };
    Object.defineProperty(navigator, "requestMIDIAccess", { value: async () => access, configurable: true });
    (window as unknown as { midiSend: (b: number[]) => void }).midiSend = (b) => port.onmidimessage?.({ data: new Uint8Array(b) });
  });
  await page.reload();
  await page.getByText("Keyboard shortcuts").click();
  await expect(page.getByRole("button", { name: "Reset shortcut for Reverse clips" })).toBeVisible();
  await page.getByText("Recording", { exact: true }).click();
  await page.getByText(/^MIDI controller mappings/).click();
  await page.getByRole("combobox", { name: "Control strip" }).selectOption({ label: "Low tide" });
  await page.getByRole("combobox", { name: "Control to map" }).selectOption({ label: "Volume" });
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.locator(".daw-midi-learn")).toContainText("Move a knob");
  await page.evaluate(() => (window as unknown as { midiSend: (b: number[]) => void }).midiSend([0xb0, 21, 64]));
  await expect(page.getByRole("list", { name: "MIDI mappings" })).toContainText("CC 21 · ch 1 → Low tide · Volume");
  // Turning the knob all the way down silences the track.
  await page.evaluate(() => (window as unknown as { midiSend: (b: number[]) => void }).midiSend([0xb0, 21, 0]));
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo MIDI control");
  await page.getByRole("tab", { name: "Mix" }).click();
  await expect(page.getByRole("slider", { name: "Volume Low tide" })).toHaveValue("-60");
});

test("changes tempo and meter partway through the song", async ({ page }) => {
  await page.getByText(/^Tempo changes/).click();
  await page.getByRole("button", { name: "Add change at the playhead" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Add tempo change");
  const tempo = page.getByRole("spinbutton", { name: "Tempo of change 1" });
  await tempo.fill("60");
  await tempo.press("Enter");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Tempo change");
  await page.getByRole("combobox", { name: "Meter of change 1" }).selectOption("3/4");
  await expect(page.locator(".daw-tempo-mark").first()).toContainText("60");
  await expect(page.locator(".daw-tempo-mark").first()).toContainText("3/4");
  await page.getByRole("button", { name: "Remove tempo change at bar 2" }).click();
  await expect(page.locator(".daw-tempo-mark")).toHaveCount(0);
});

test("plays a clip on a sampler and switches to granular", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByRole("button", { name: "Play on a sampler" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Play on a sampler");
  await expect(page.getByRole("combobox", { name: "Instrument preset" })).toHaveValue("Sampler");
  const sample = page.getByRole("combobox", { name: "Instrument sample" });
  const chosen = await sample.inputValue();
  expect(chosen).not.toBe("");
  await page.getByRole("combobox", { name: "Instrument preset" }).selectOption("Granular shimmer");
  await expect(sample).toHaveValue(chosen);
  await expect(page.getByRole("slider", { name: "Grain size" })).toBeVisible();
  // Soloed, the grains are heard in the bounce.
  await page.getByRole("button", { name: "Solo Glass keys sampler" }).click();
  await page.getByText("Bounce mix or stems…").click();
  await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Bounce mix" }).click()]);
  await expect(page.locator(".daw-report-list")).toContainText("LUFS", { timeout: 30_000 });
  await expect(page.locator(".daw-report-list")).not.toContainText("-∞ LUFS");
});

test("runs a clip script and removes it again", async ({ page }) => {
  await page.getByRole("button", { name: /^Clip Glass keys/ }).click();
  await page.getByText(/^Clip script/).click();
  const code = page.getByRole("textbox", { name: "Script", exact: true });
  await code.fill("x * (");
  await expect(page.getByRole("alert")).toContainText("Line 1");
  await expect(page.getByRole("button", { name: "Run script" })).toBeDisabled();
  await page.getByRole("combobox", { name: "Script example" }).selectOption("Bitcrush");
  await expect(code).toHaveValue(/round\(x \/ step\)/);
  await page.getByRole("button", { name: "Run script" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Run script", { timeout: 30_000 });
  await expect(page.locator(".daw-script > summary")).toHaveText("Clip script: Bitcrush");
  await page.getByRole("button", { name: "Remove script" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveAttribute("title", "Undo Remove script");
  await expect(page.locator(".daw-script > summary")).toHaveText("Clip script");
});
