// Records the demo scenario as a captioned video (docs/video/demo.webm; convert with ffmpeg to mp4). Drives the static export
// served by scripts/serve.ts on :8569 (BASE env to match). Captions are an overlay injected for the recording only.
import { chromium, type Page } from "@playwright/test";
import { mkdirSync, renameSync } from "node:fs";

const url = process.env.URL ?? "http://127.0.0.1:8569/";
const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADFUL !== "1", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
mkdirSync("docs/video", { recursive: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: "docs/video", size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
const wait = (ms: number) => page.waitForTimeout(ms);
async function caption(p: Page, text: string, ms = 3500) {
  await p.evaluate((t) => {
    let el = document.getElementById("rec-caption");
    if (!el) { el = document.createElement("div"); el.id = "rec-caption"; el.style.cssText = "position:fixed;left:50%;bottom:118px;transform:translateX(-50%);z-index:99;max-width:820px;padding:10px 16px;border-radius:10px;background:rgba(3,5,10,.88);border:1px solid #5ef2c2;color:#e6ebf2;font:15px/1.4 system-ui;text-align:center;pointer-events:none"; document.body.appendChild(el); }
    el.textContent = t;
  }, text);
  await wait(ms);
}
type S = { load: { status: string }; stage: string; view: string };

const stage = (s: string) => page.waitForFunction((x) => (window as unknown as { __helix: { state: () => S } }).__helix.state().stage === x, s, { timeout: 90_000 });

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __helix?: { state: () => { load: { status: string } } } }).__helix?.state().load.status === "ready", null, { timeout: 60_000 });
await caption(page, "HELIX: a research-only workspace where seven agents work a precision-medicine question and every claim has to show its source.", 5500);
const intro = page.getByLabel("Introduction");
const scroll = async (n: number) => { for (let i = 0; i < n; i++) { await intro.evaluate((el) => el.scrollBy(0, 70)); await wait(110); } };
await caption(page, "519 synthetic evidence items and 3,000 de-identified registry records on one invented disease. No diagnosis, no treatment advice; no real gene, drug or patient.", 200);
await scroll(30); await wait(2500);
await caption(page, "Chapter 2: the genome. One missense variant in exon 10 of 14. 58 of 423 papers mention the disease or variant, and 26 of those are a preprint of a paper already counted.", 200);
await scroll(26); await wait(3500);
await caption(page, "The protein: the variant sits in the ninth transmembrane helix and cuts transporter activity to about 40% of wild type.", 200);
await scroll(26); await wait(3500);
await caption(page, "The pathway: eight small studies say carriers respond better to the drug; one randomized substudy of 640 patients says they do not. Watch the graph.", 200);
await scroll(26); await wait(3500);
await page.getByRole("button", { name: "Open the workspace" }).click();
await caption(page, "The workspace. The question is a text box; the evidence graph, claims and source evidence all hang off it.", 4000);
await page.getByRole("button", { name: "Research", exact: true }).click();
await caption(page, "Literature and trials run on the cheap tier; cohort, genomics and drug evidence on the mid tier; all five in parallel, each on its own slice.", 5000);
await page.getByRole("button", { name: "Agent map" }).click();
await caption(page, "The agent map shows routing live: haiku, sonnet, and opus only for the critic and the synthesizer. Edges are already growing in the graph behind it.", 5000);
await stage("done");
await caption(page, "One escalation: the cohort agent was only 50% sure about 37 treated homozygous carriers (a Wald interval). That 2x2 table, 65 tokens, went to opus for an exact test. The registry was never re-sent.", 7500);
await page.getByRole("button", { name: "Agent map" }).click();
await page.getByRole("button", { name: "Cohort", exact: true }).click();
await caption(page, "The cohort view: the model never sees a record. The pipeline aggregates 2,400 records into 18 cells; the statistics are computed by code.", 6000);
await page.getByRole("button", { name: "Pathway", exact: true }).click();
await page.getByRole("complementary", { name: "Claims and findings" }).getByRole("button", { name: /association/ }).first().click();
await caption(page, "Open a claim: 'carriers respond more often'. It rests on eight observational studies, five industry-funded. The critic marks it contradicted.", 6500);
await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: /rct.*n 640/ }).click();
await caption(page, "The contradicting source evidence: a genotype-stratified randomized trial, n = 640, interaction odds ratio 1.1 with an interval spanning 1. Citation, address, abstract (shown as untrusted text) and extracted claims.", 8000);
await page.getByRole("button", { name: /back to the claim/ }).click();
await page.getByRole("slider", { name: "Evidence year" }).fill("2024");
await caption(page, "Replay the evidence: in 2024 the association edge is teal. The trial reports in 2025 and ...", 4500);
await page.getByRole("button", { name: "Play", exact: true }).click();
await caption(page, "... the edge turns red as the verdict applies. Claim confidence and contradiction are state changes in the graph, not decoration.", 8000);
await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "← brief" }).click();
await page.getByRole("complementary", { name: "Inspector" }).evaluate((el) => el.scrollTo({ top: 360, behavior: "smooth" }));
await caption(page, "The synthesis grades every claim and says why: seven claims, two high, three flagged. Open questions name the pending genotype-stratified trial.", 7000);
await page.getByRole("button", { name: "Costs" }).click();
await caption(page, "Costs: $0.64 a run at list prices. The strongest tier reads 12,953 tokens, a sixteenth of the 206,585-token corpus; the synthesizer sees 7,339 of findings.", 7000);
await page.getByRole("button", { name: "Costs" }).click();
await page.getByRole("complementary", { name: "Inspector" }).evaluate((el) => el.scrollTo({ top: 9999, behavior: "smooth" }));
await page.getByRole("button", { name: /Review and export/ }).click();
await caption(page, "Review is a human gate. It refuses until the contradicted and unsupported claims are acknowledged, then exports the brief with the disclaimer and a citation for every claim.", 6500);
await page.getByRole("dialog").getByRole("checkbox").check();
await page.getByRole("dialog").getByRole("button", { name: "Review and export" }).click();
await caption(page, "Exported: claims, grades, contradictions, uncertainty, open questions and a provenance list with source addresses. In Docker this writes the audit log.", 5500);
await page.getByRole("button", { name: /Failure lab/ }).click();
await page.getByRole("menuitem", { name: /critic provider outage/ }).click();
await page.getByRole("button", { name: "Research again" }).click();
await stage("done");
await caption(page, "Failure: the critic's provider is down. The run is partial and says so; the brief carries no verdicts rather than faked ones, and the next run recovers.", 8000);
await page.getByRole("button", { name: /Failure lab/ }).click();
await page.getByRole("menuitem", { name: "Disarm faults" }).click();
await page.keyboard.press("l");
await caption(page, "Every fact is also in a 2D diagram and tables: the list view works without WebGL, on a phone, and under reduced motion.", 5500);
await page.keyboard.press("l");
await caption(page, "Synthetic data, simulated models, real routing. Code, tests and the write-up: mrrishit909/helix-research-workspace.", 4500);
console.log(JSON.stringify(await page.evaluate(() => (window as unknown as { __helix: { telemetry: () => unknown } }).__helix.telemetry())));
const v = page.video();
await ctx.close();
await browser.close();
if (v) renameSync(await v.path(), "docs/video/demo.webm");
console.log("wrote docs/video/demo.webm");
