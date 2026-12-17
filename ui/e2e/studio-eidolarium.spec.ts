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
