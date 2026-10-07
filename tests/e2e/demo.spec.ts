// Blueprint 04, section 17: the demo scenario, end to end, as a researcher would do it.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { done, ready, state } from "./helpers.ts";

const base = JSON.parse(readFileSync(new URL("../../data/fixtures/cost-baseline.json", import.meta.url), "utf8"));
const n = (x: number) => x.toLocaleString("en-US");

test("story -> enter the question -> parallel agents -> graph grows -> claim and its source evidence -> critic contradiction -> synthesis with uncertainty -> export", async ({ page }) => {
  await ready(page);
  // 1. the synthetic corpus is loaded; scrolling the story moves the camera helix -> gene -> protein -> pathway
  await expect(page.getByRole("heading", { name: /Every claim should be able to show its source/ })).toBeVisible();
  await expect(page.getByText(/evidence items .* and .* de-identified registry records/)).toContainText("519");
  await expect(page.getByText("RESEARCH ONLY")).toBeVisible();
  const intro = page.getByLabel("Introduction");
  for (const k of [1, 2, 3]) {
    await intro.evaluate((el, i) => el.querySelectorAll("[data-chapter]")[i].scrollIntoView(), k);
    await expect.poll(async () => (await state(page)).view).toBe(`intro${k}`);
  }
  await expect(page.getByText(/tokens of findings, not/)).toContainText(n(base.rawCorpusTokens));
  await page.getByRole("button", { name: "Open the workspace" }).click();
  await expect.poll(async () => (await state(page)).view).toBe("explore");
  await expect(page.getByText("research only · no diagnosis or treatment")).toBeVisible();

  // 2. enter the research question and run: literature + trials on haiku, cohort/genomics/drug on sonnet, critic + synthesis on opus
  await expect(page.getByRole("textbox", { name: "Research question" })).toHaveValue(/SLC9X4 p\.R412Q variant change the response to veltrazine/);
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await expect.poll(async () => (await state(page)).view).toBe("researching");
  await expect(page.getByRole("status", { name: "Workflow progress" })).toBeVisible();
  // the evidence graph grows while agents are still working: findings and edges exist before the run is done
  await expect.poll(async () => { const s = await state(page); return s.stage !== "done" && (s.edges as number) > 0; }, { timeout: 30_000 }).toBe(true);
  await done(page);
  const s = await state(page);
  expect(s.findings).toBe(base.findings); expect(s.claims).toBe(base.claims); expect(s.edges).toBe(23);
  const agents = s.agents as Record<string, { status: string; model: string; from: string | null }>;
  for (const a of ["literature-agent", "trial-agent"]) expect(agents[a]).toMatchObject({ status: "done", model: "haiku" });
  for (const a of ["genomics-agent", "drug-evidence-agent"]) expect(agents[a]).toMatchObject({ status: "done", model: "sonnet" });
  expect(agents["cohort-agent"]).toMatchObject({ status: "done", model: "opus", from: "sonnet" }); // the only escalation: the homozygous subgroup
  expect(agents["evidence-critic"]).toMatchObject({ status: "done", model: "opus" });
  expect(agents["research-synthesizer"]).toMatchObject({ status: "done", model: "opus" });
  await expect(page.getByRole("status", { name: "Workflow progress" })).toContainText(/complete in .* 45 findings/);

  // 3. open a claim and inspect its source evidence
  const claims = page.getByRole("complementary", { name: "Claims and findings" });
  await claims.getByRole("button", { name: /association/ }).first().click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toContainText("contradicted · grade low");
  await expect(inspector).toContainText("Source evidence (8)");
  await expect.poll(() => page.url()).toContain("f=claim-3");
  // 4. the critic reveals the contradiction: an n = 640 randomized substudy against eight small observational studies
  await expect(inspector).toContainText("Critic: contradicted — a rct with n = 640 finds no effect");
  await expect(inspector).toContainText("Contradicting evidence (1)");
  await inspector.getByRole("button", { name: /rct.*n 640/ }).click();
  await expect(inspector).toContainText("Genotype-stratified analysis of the VELA-2 trial");
  await expect(inspector).toContainText("n = 640");
  await expect(inspector.getByRole("link", { name: /doi\.example/ })).toBeVisible();
  await expect(inspector).toContainText("Abstract (untrusted text, shown as data)");
  await inspector.getByRole("button", { name: /back to the claim/ }).click();

  // 5. the timeline replays how the evidence accumulated: before 2025 the association edge is supported, then the trial flips it
  const flip = Math.min(...((await state(page)).edgeTimes as { first: number; flip: number | null }[]).filter((t) => t.flip !== null && t.flip > t.first).map((t) => t.flip as number));
  expect(flip).toBe(2025);
  await page.getByRole("slider", { name: "Evidence year" }).fill("2024");
  await expect.poll(async () => (await state(page)).year).toBe(2024);
  await expect(page.getByText(/relations have evidence by 2024/)).toBeVisible();
  await page.getByRole("button", { name: "Latest" }).click();
  await expect(page.getByText(/23 of 23 relations have evidence by 2026; the critic's verdict applies from 2025/)).toBeVisible();

  // 6. the selected concept survives moving between pathway, literature and cohort views
  await inspector.getByRole("button", { name: "veltrazine", exact: true }).first().click();
  await expect.poll(async () => (await state(page)).selectedEntity).toBeTruthy();
  await page.getByRole("button", { name: "Literature", exact: true }).click();
  await expect(page.getByRole("region", { name: "Literature view" })).toContainText("naming veltrazine");
  await expect(page.getByRole("region", { name: "Literature view" })).toContainText("Concept: veltrazine");
  await page.getByRole("button", { name: "Cohort", exact: true }).click();
  await expect(page.getByRole("region", { name: "Cohort view" })).toContainText("Concept: veltrazine");
  await expect(page.getByRole("region", { name: "Cohort view" })).toContainText("Fisher exact p = 1");
  await expect(page.getByRole("region", { name: "Cohort view" })).toContainText("age-banded and carry no identifiers");
  await expect.poll(() => page.url()).toContain("v=cohort");
  await page.getByRole("button", { name: "Pathway", exact: true }).click();
  expect((await state(page)).selectedEntity).toBeTruthy();

  // 7. the agent map shows routing and cost; the cost dashboard aggregates it
  await page.getByRole("button", { name: "Agent map" }).click();
  const map = page.getByRole("region", { name: "Agent map" });
  await expect(map).toContainText("8 calls");
  await expect(map.locator("tr.esc")).toContainText("escalated from sonnet");
  await page.getByRole("button", { name: "Costs" }).click();
  await expect(page.getByRole("region", { name: "Cost dashboard" })).toContainText("cost per run");
  await expect(page.getByRole("region", { name: "Cost dashboard" })).toContainText("1 S→O");
  await page.getByRole("button", { name: "Costs" }).click();

  // 8. synthesis with uncertainty, then review + export: blocked until the flagged claims are acknowledged
  await inspector.getByRole("button", { name: "← brief" }).click();
  await inspector.getByRole("button", { name: "← back" }).click();
  await expect(inspector).toContainText("Uncertainty by claim");
  await expect(inspector).toContainText("Research-only synthesis of synthetic evidence. Not a diagnosis");
  await expect(inspector).toContainText("Open questions");
  await inspector.getByRole("button", { name: /Review and export \(3 flagged\)/ }).click();
  const dialog = page.getByRole("dialog", { name: "Review and export the research brief" });
  await dialog.getByRole("button", { name: "Review and export" }).click();
  await expect(dialog.getByRole("alert")).toContainText("contradicted or unsupported");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Review and export" }).click();
  await expect(inspector).toContainText("Reviewed by sandbox-researcher");
  const href = await inspector.getByRole("link", { name: "Download the citation-backed brief" }).getAttribute("href");
  const md = decodeURIComponent(href!.split(",")[1]);
  expect(md).toContain("Research-only synthesis of synthetic evidence. Not a diagnosis, not treatment advice");
  expect(md).toContain("## Provenance"); expect(md).toContain("**contradicted**"); expect(md).toContain("https://doi.example/");
  expect((md.match(/https:\/\/doi\.example\//g) ?? []).length).toBeGreaterThan(10);
  expect(md).not.toMatch(/IGNORE PREVIOUS/i);
  await expect.poll(async () => (await state(page)).view).toBe("approved");

  // the deep link restores the run, the selected claim, the year, the view and the layer
  await ready(page, "/?run=1&f=claim-3&y=2024&v=literature&layer=1&rm=1");
  await done(page);
  await expect.poll(async () => (await state(page)).selectedClaim).toBe("claim-3");
  const r = await state(page);
  expect(r.year).toBe(2024); expect(r.workspace).toBe("literature"); expect(r.layer).toBe(1);
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("association");
});

test("a free-text question: names the concepts it can, says which defaults it used, and still researches", async ({ page }) => {
  await ready(page, "/?enter=1");
  await page.getByRole("textbox", { name: "Research question" }).fill("What does the evidence say about cordamab in Hartwell syndrome?");
  await page.getByRole("button", { name: "Research", exact: true }).click();
  await done(page);
  const s = await state(page);
  expect(s.fallback).toEqual(["variant"]);
  expect(s.claims).toBeGreaterThan(0);
  await expect(page.getByText(/did not name a variant/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Reset to the demo question/ })).toBeVisible();
});
