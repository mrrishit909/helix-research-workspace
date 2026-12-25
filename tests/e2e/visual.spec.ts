// Visual regression on key motion states (not just the first frame): the helix hero, the evidence graph before and after the
// critic's verdict applies (the same edge teal in 2024, red in 2026), and the agent map after the run.
import { expect, test } from "@playwright/test";
import { done, ready, state } from "./helpers.ts";

test.use({ reducedMotion: "reduce" }); // states land instantly and the helix does not spin, so each screenshot is of a settled state

test("helix hero, graph before and after the verdict, agent map", async ({ page }) => {
  test.skip(process.platform !== "darwin", "Baselines are macOS renders: Linux CI substitutes other system fonts and draws WebGL with software GL, so a few percent of the pixels differ. Run this spec locally on macOS.");
  await ready(page);
  await page.waitForTimeout(1200);
  await expect(page.locator(".globe-wrap")).toHaveScreenshot("helix-hero.png", { mask: [page.locator(".chapter")] });
  await ready(page, "/?run=1&y=2024&rm=1&layer=0");
  await done(page);
  await page.waitForTimeout(1200);
  await expect(page.locator(".globe-wrap")).toHaveScreenshot("graph-2024.png");
  await page.getByRole("button", { name: "Latest" }).click();
  await expect.poll(async () => (await state(page)).year).toBe(2026);
  await page.waitForTimeout(1200);
  await expect(page.locator(".globe-wrap")).toHaveScreenshot("graph-2026.png");
  await page.getByRole("button", { name: "Agent map" }).click();
  await page.waitForTimeout(500);
  await expect(page.locator(".agentmap svg")).toHaveScreenshot("agent-map.png");
});
