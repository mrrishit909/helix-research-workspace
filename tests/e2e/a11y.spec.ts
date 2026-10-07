// Reduced motion keeps every fact and task; keyboard alone can run the core flow; the 2D diagram and list view replace the canvas.
import { expect, test } from "@playwright/test";
import { done, ready, state } from "./helpers.ts";

test.use({ reducedMotion: "reduce" });

test("reduced motion: instant states, no travel, same information, same workflow", async ({ page }) => {
  await ready(page);
  expect((await state(page)).reduced).toBe(true);
  await page.getByRole("button", { name: "Research the question now" }).click();
  await done(page);
  expect((await state(page)).findings).toBe(45);
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeDisabled();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toContainText("Uncertainty by claim");
  await expect(inspector).toContainText("Contradictions");
  await page.getByRole("button", { name: "Genome", exact: true }).click();
  expect((await state(page)).layer).toBe(1);
  await expect(page.getByRole("complementary", { name: "Claims and findings" })).toContainText("7 with grades");
  // the state change is instant under reduced motion: the association edge is already contradicted at the latest year
  const s = await state(page);
  expect((s.edgeTimes as { first: number; flip: number | null }[]).some((t) => t.flip === 2025)).toBe(true);
});

test("keyboard only: research, step claims, layers, views, agent map, list view, back out", async ({ page }) => {
  await ready(page, "/?enter=1");
  await expect.poll(async () => (await state(page)).view).toBe("explore");
  await page.keyboard.press("r");
  await done(page);
  await page.keyboard.press("]");
  const first = (await state(page)).selectedClaim;
  expect(first).toBeTruthy();
  await page.keyboard.press("]");
  await expect.poll(async () => (await state(page)).selectedClaim).not.toBe(first);
  await page.keyboard.press("3");
  expect((await state(page)).layer).toBe(3);
  await page.keyboard.press("h");
  await expect(page.getByRole("region", { name: "Cohort view" })).toBeVisible();
  await page.keyboard.press("t");
  await expect(page.getByRole("region", { name: "Literature view" })).toBeVisible();
  await page.keyboard.press("a");
  await expect(page.getByRole("region", { name: "Agent map" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("l");
  const list = page.getByRole("main", { name: "List view" });
  await expect(list.getByRole("table").first()).toBeVisible();
  await expect(list).toContainText("Claims, grades and the critic's verdict (7)");
  await expect(list).toContainText("Evidence graph edges (23)");
  await expect(page.getByRole("region", { name: "Evidence graph diagram" })).toBeVisible();
  await page.keyboard.press("l");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await state(page)).selectedClaim).toBeNull();
  const unnamed = await page.locator("button:visible").evaluateAll((bs) => bs.filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label")).length);
  expect(unnamed).toBe(0);
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard" })).toBeVisible();
});

test("a phone-width screen gets the 2D diagram instead of the molecular scene, with every task available", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await ready(page, "/?enter=1");
  expect((await state(page)).listView).toBe(true);
  await expect(page.getByRole("region", { name: "Evidence graph diagram" })).toBeVisible();
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await done(page);
  expect((await state(page)).claims).toBe(7);
  await expect(page.getByRole("main", { name: "List view" })).toContainText("Claims, grades and the critic's verdict (7)");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await ctx.close();
});
