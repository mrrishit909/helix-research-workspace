// The realistic failure cases are demonstrable and recover: a 429 storm on the cheap tiers (retries, then escalation), a critic
// provider outage (partial run, synthesis still happens), the evidence store going down, and GPU context loss.
import { expect, test } from "@playwright/test";
import { done, ready, state } from "./helpers.ts";
// Chrome on the Linux CI runner sometimes crashes the tab ("This page couldn't load") right after a WebGL context is
// lost on purpose; the app's own handler only flips a flag. On CI these tests get two retries and must still pass.
test.describe.configure({ retries: process.env.CI ? 2 : 0 });

test("429 storm on haiku and sonnet: retries, escalation, the run still completes", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: /429 storm/ }).click();
  await expect(page.getByText(/fault armed: rate_limited on haiku/)).toBeVisible();
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await done(page, 90_000);
  const s = await state(page);
  expect(s.findings).toBe(45);
  const inv = s.invocations as [string, string, number, string | null][];
  expect(inv.some(([, status, retries]) => status === "failed" && retries >= 1)).toBe(true); // a cheap-tier call gave up after 2 attempts
  expect(inv.some(([, status, , from]) => status === "success" && from !== null)).toBe(true); // and the escalated call answered
  await page.getByRole("button", { name: "Agent map" }).click();
  await expect(page.getByRole("region", { name: "Agent map" })).toContainText(/rate_limited|circuit_open/); // a storm on sonnet trips the circuit breaker
});

test("critic outage: a partial run whose claims are marked ungraded by a critic, and recovery on the next run", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: /critic provider outage/ }).click();
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await done(page, 90_000);
  const s = await state(page);
  const agents = s.agents as Record<string, { status: string; model: string }>;
  expect(agents["evidence-critic"]).toMatchObject({ status: "failed", model: "opus" }); // opus is the top tier: nothing above it to escalate to
  expect(s.runStatus).toBe("partial");
  expect(s.claims).toBeGreaterThan(0);
  expect((s.challenges as unknown[]).length).toBe(0);
  await expect(page.getByRole("status", { name: "Workflow progress" })).toContainText("partial");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("partial run");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Disarm faults" }).click();
  await expect(page.getByText(/fault armed/)).toHaveCount(0);
  await page.getByRole("button", { name: "Research again" }).click();
  await done(page, 90_000);
  expect((await state(page)).runStatus).toBe("complete");
  expect((await state(page)).claimList).toContainEqual(["claim-3", "association", "low", "contradicted", 8]);
});

test("evidence store outage: backoff retries, last good corpus stays usable, recovery", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Cut the evidence store" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Evidence store unavailable" })).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => ((await state(page)).feed as { status: string }).status).toBe("retrying");
  await page.getByRole("button", { name: "Research", exact: true }).click(); // still usable while down
  await done(page);
  await page.getByRole("button", { name: /Failure lab/ }).click();
  await page.getByRole("menuitem", { name: "Restore the evidence store" }).click();
  await expect(page.getByText(/Evidence store recovered/).first()).toBeVisible({ timeout: 40_000 });
  expect(((await state(page)).load as { status: string }).status).toBe("ready");
  expect((await state(page)).findings).toBe(45); // the run survived the reload
});

test("GPU context loss falls back to the 2D diagram and list view and comes back", async ({ page }) => {
  await ready(page, "/?enter=1");
  const ok = await page.evaluate(() => !!document.querySelector<HTMLCanvasElement>(".globe canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context"));
  test.skip(!ok, "no WEBGL_lose_context in this browser");
  await page.evaluate(() => { (window as unknown as { __lose: unknown }).__lose = document.querySelector<HTMLCanvasElement>(".globe canvas")!.getContext("webgl2")!.getExtension("WEBGL_lose_context"); (window as unknown as { __lose: { loseContext(): void } }).__lose.loseContext(); });
  await expect.poll(async () => (await state(page)).webgl).toBe("lost");
  await expect(page.getByRole("main", { name: "List view" })).toContainText("GPU context was lost");
  await expect(page.getByRole("region", { name: "Evidence graph diagram" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext());
  await expect.poll(async () => (await state(page)).webgl).toBe("ok");
});
