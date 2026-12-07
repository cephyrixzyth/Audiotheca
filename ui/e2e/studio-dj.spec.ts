import { test, expect } from "@playwright/test";

test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

/** A 16-bit mono WAV with a kick-like hit on every beat. */
function beatWav(bpm: number, seconds: number): Buffer {
  const rate = 22050,
    frames = rate * seconds,
    wav = Buffer.alloc(44 + frames * 2);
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
  const period = (60 / bpm) * rate;
  for (let i = 0; i < frames; i++) {
    const k = i % period;
    const v = 0.8 * Math.exp(-k / 250) * Math.sin(k * 0.05) + 0.1 * Math.sin(i * 0.06);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 30000), 44 + i * 2);
  }
  return wav;
}

test("loads two decks, syncs them and sends a recorded mix to Studio", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("audiotheca.firstRunComplete", "1"));
  await page.goto("/#/studio");
  await expect(page.getByRole("button", { name: "Play mix" })).toBeEnabled();
  await page.getByRole("link", { name: "DJ mode" }).click();
  await page.getByLabel("Load a file on deck A").setInputFiles({ name: "a.wav", mimeType: "audio/wav", buffer: beatWav(124, 20) });
  await page.getByLabel("Load a file on deck B").setInputFiles({ name: "b.wav", mimeType: "audio/wav", buffer: beatWav(128, 20) });
  const tempo = page.locator(".dj-bpm b");
  await expect(tempo.first()).toHaveText(/^12[34]\.\d$/, { timeout: 15000 });
  await expect(tempo.last()).toHaveText(/^12[789]\.\d$/);
  await page.getByRole("button", { name: "Play deck A" }).click();
  await page.getByRole("button", { name: "Play deck B" }).click();
  await page.locator(".dj-deck-b").getByRole("button", { name: "SYNC" }).click();
  await expect(tempo.last()).toHaveText(await tempo.first().innerText());
  await page.locator(".dj-deck-a .dj-hotcue").first().click();
  await expect(page.locator(".dj-deck-a .dj-hotcue").first()).toHaveClass(/is-set/);
  await page.locator(".dj-deck-a .dj-loops").getByRole("button", { name: "4", exact: true }).click();
  await expect(page.locator(".dj-deck-a .dj-loops").getByRole("button", { name: "4", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "● Record mix" }).click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /Stop recording/ }).click();
  await page.getByRole("button", { name: "Send mix to Studio" }).click();
  await expect(page.getByRole("button", { name: /^Clip DJ mix/ })).toBeVisible({ timeout: 15000 });
});
