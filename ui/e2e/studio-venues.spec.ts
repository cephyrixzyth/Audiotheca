import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"] } });

test("loads the room materials and switches through all six venues", async ({ page }) => {
  const textures = new Set<string>();
  const errors: string[] = [];
  page.on("response", (response) => {
    const match = new URL(response.url()).pathname.match(/\/venues\/([^/]+\.jpg)$/);
    if (match && response.ok()) textures.add(match[1]);
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.addListener("console", (message) => {
    if (/WebGLProgram|context lost/i.test(message.text())) errors.push(message.text());
  });
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  const room = page.getByRole("region", { name: "Listening room" });
  const venue = room.getByRole("combobox", { name: "Venue", exact: true });
  await expect.poll(() => textures.size).toBe(5);
  for (const name of ["live-stage", "outdoor", "club", "rehearsal", "theater", "control-room"]) {
    await venue.selectOption(name);
    await expect(venue).toHaveValue(name);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  expect(errors).toEqual([]);
});

test("room gear edits the session and records a virtual instrument", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: () => Promise.reject(new Error("No audio input authorized")) });
  });
  await page.goto("/#/studio");
  await page.getByRole("button", { name: "Record-arm Low tide" }).click();
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  await page.getByLabel("Console design").selectOption("live");
  const gain = page.getByLabel("Room channel gain", { exact: true });
  const initial = await gain.textContent();
  await page.getByRole("button", { name: "Lower room channel gain" }).click();
  await expect(gain).not.toHaveText(initial ?? "");
  await page.getByRole("button", { name: "Add Compressor" }).click();
  await page.getByRole("button", { name: "Bypass Compressor" }).click();
  await expect(page.getByRole("button", { name: "Bypass Compressor" })).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Virtual instrument").selectOption("Trumpet");
  await page.getByRole("button", { name: "Record room instrument" }).click();
  await expect(page.getByRole("button", { name: "Stop room recording" })).toBeVisible();
  const note = page.getByRole("button", { name: "Play C4", exact: true });
  await note.focus();
  await page.keyboard.down("Enter");
  try {
    await expect(page.getByRole("button", { name: "Stop room recording" })).toBeVisible();
  } finally {
    await page.keyboard.up("Enter");
  }
  await page.getByRole("button", { name: "Stop room recording" }).click();
  await page.getByRole("tab", { name: "Arrange", exact: true }).click();
  await expect(page.getByRole("button", { name: /^MIDI clip Recorded MIDI/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Piano roll · Recorded MIDI" })).toContainText("1 notes");
});

test("switches venues, walks the actual audio listener, and returns to the mixing position", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    const ExistingContext = window.AudioContext;
    Object.assign(window, {
      AudioContext: class extends ExistingContext {
        constructor(options?: AudioContextOptions) {
          super(options);
          Object.assign(window, { testStudioListener: this.listener });
        }
      },
    });
  });
  await page.goto("/#/studio");
  const roomTab = page.getByRole("tab", { name: "Room", exact: true });
  await roomTab.click();

  const room = page.getByRole("region", { name: "Listening room" });
  const venue = room.getByRole("combobox", { name: "Venue", exact: true });
  const walk = room.getByRole("button", { name: "Walk room" });
  await expect(venue).toHaveValue("control-room");
  await venue.selectOption("live-stage");
  await expect(venue).toHaveValue("live-stage");
  const listener = (axis: "positionY" | "positionZ" | "forwardX" | "forwardY") => page.evaluate((param) =>
    (window as Window & { testStudioListener: AudioListener }).testStudioListener[param].value,
    axis,
  );
  const depth = () => listener("positionZ");
  const pitch = () => listener("forwardY");
  const eyeHeight = room.getByRole("combobox", { name: "Desktop eye height" });
  const pace = room.getByRole("combobox", { name: "Walk pace" });
  await eyeHeight.selectOption("seated");
  await pace.selectOption("gentle");

  await page.getByRole("button", { name: "Play mix" }).click();
  await expect(page.getByRole("button", { name: "Pause mix" })).toBeVisible();
  await walk.click();
  await expect.poll(depth).toBeCloseTo(1.2);
  await expect.poll(() => listener("positionY")).toBeCloseTo(1.2);
  await expect.poll(pitch).toBeLessThan(-0.25);
  const entryPitch = await pitch();
  await page.keyboard.down("w");
  try {
    await expect.poll(depth).toBeLessThan(0.85);
  } finally {
    await page.keyboard.up("w");
  }
  await page.keyboard.down("ArrowLeft");
  try {
    await expect.poll(() => listener("forwardX")).toBeLessThan(-0.2);
  } finally {
    await page.keyboard.up("ArrowLeft");
  }
  await page.keyboard.down("PageUp");
  try {
    await expect.poll(pitch).toBeGreaterThan(entryPitch + 0.2);
  } finally {
    await page.keyboard.up("PageUp");
  }
  await room.getByRole("button", { name: "Return to entry" }).click();
  await expect.poll(depth).toBeCloseTo(1.2);
  await expect.poll(() => listener("forwardX")).toBe(0);
  await expect.poll(pitch).toBeCloseTo(entryPitch);
  await page.keyboard.press("Escape");
  await expect(walk).toBeVisible();
  await expect.poll(depth).toBe(0);
  await expect.poll(pitch).toBe(0);

  await walk.click();
  await expect.poll(depth).toBeCloseTo(1.2);
  await page.getByRole("tab", { name: "Mix", exact: true }).click();
  await expect.poll(depth).toBe(0);
  await roomTab.click();
  await expect(venue).toHaveValue("live-stage");
  await expect(eyeHeight).toHaveValue("seated");
  await expect(pace).toHaveValue("gentle");
  await page.reload();
  await roomTab.click();
  await expect(eyeHeight).toHaveValue("seated");
  await expect(pace).toHaveValue("gentle");
});

test("opens the walkable booth and follows the selected surface", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio?studioMode=dj");
  await page.getByRole("button", { name: "Open 3D DJ booth" }).click();
  const booth = page.getByRole("region", { name: "DJ booth", exact: true });
  await expect(booth.getByLabel(/^3D DJ booth/)).toBeVisible();
  await page.getByLabel("DJ surface").selectOption("performance-pads");
  await expect(booth.getByLabel(/^3D DJ booth/)).toBeVisible();
  await booth.getByRole("button", { name: "Walk room" }).click();
  await expect(booth.locator("canvas[data-walking]")).toBeVisible();
  await page.getByRole("button", { name: "Close 3D DJ booth" }).click();
  await expect(booth).toHaveCount(0);
});

test("picks a venue from the picture strip and keeps the Venue list in step", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  const room = page.getByRole("region", { name: "Listening room" });
  const venue = room.getByRole("combobox", { name: "Venue", exact: true });
  await room.locator('.studio-venue-gallery button[data-venue="outdoor"]').click();
  await expect(venue).toHaveValue("outdoor");
  await expect(room.locator('.studio-venue-gallery button[data-venue="outdoor"]')).toHaveClass(/is-on/);
  await venue.selectOption("theater");
  await expect(room.locator('.studio-venue-gallery button[data-venue="theater"]')).toHaveClass(/is-on/);
  await expect(room.locator('.studio-venue-gallery button[data-venue="outdoor"]')).not.toHaveClass(/is-on/);
});

test("the room desk and instrument browser wear the chosen gear skins", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.setItem("audiotheca.gear.v1", JSON.stringify({ console: "oxford-e", keys: "stage-red", browser: "vacuum-display" }));
  });
  await page.goto("/#/studio");
  await expect(page.locator("html")).toHaveAttribute("data-gear-browser", "vacuum-display");
  await page.getByRole("tab", { name: "Room", exact: true }).click();
  await expect(page.getByRole("region", { name: "Room console" })).toContainText("Finish: Oxford E");
  const browser = page.locator(".studio-room-gear .studio-instrument-browser");
  await expect(browser).toHaveCSS("background-image", /linear-gradient/);
  const readout = browser.locator(".studio-instrument-readout");
  await expect(readout).toBeVisible();
  await page.getByLabel("Virtual instrument").selectOption("Trumpet");
  await expect(readout).toHaveAttribute("data-name", "Trumpet");
  await expect(readout).toHaveAttribute("data-family", "Brass");
  // Changing the layout rebuilds the skinned desk.
  await page.getByLabel("Console design").selectOption("live");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(errors).toEqual([]);
});

test("the 3D booth paints textured deck and mixer skins", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("audiotheca.firstRunComplete", "1");
    localStorage.setItem("audiotheca.gear.v1", JSON.stringify({ deck: "kadoma-silver", mixer: "rotary-club", pads: "osaka-rhythm" }));
  });
  await page.goto("/#/studio");
  await page.getByRole("link", { name: "DJ mode", exact: true }).click();
  await page.getByRole("button", { name: "Open 3D DJ booth" }).click();
  const booth = page.getByRole("region", { name: "DJ booth", exact: true });
  await expect(booth.getByLabel(/^3D DJ booth/)).toBeVisible();
  // Changing the surface rebuilds the skinned booth with the same textures.
  await page.getByLabel("DJ surface").selectOption("club-mixer");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(errors).toEqual([]);
});
