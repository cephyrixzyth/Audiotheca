import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"] } });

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
  const listener = (axis: "positionZ" | "forwardX" | "forwardY") => page.evaluate((param) =>
    (window as Window & { testStudioListener: AudioListener }).testStudioListener[param].value,
    axis,
  );
  const depth = () => listener("positionZ");
  const pitch = () => listener("forwardY");

  await page.getByRole("button", { name: "Play mix" }).click();
  await expect(page.getByRole("button", { name: "Pause mix" })).toBeVisible();
  await walk.click();
  await expect.poll(depth).toBeCloseTo(1.2);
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
});
