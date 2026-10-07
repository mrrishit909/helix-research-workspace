import { expect, type Page } from "@playwright/test";

export const state = (page: Page) => page.evaluate(() => {
  const h = (window as unknown as { __helix?: { state: () => Record<string, unknown> } }).__helix;
  if (!h) return { view: null, load: { status: "booting" } } as Record<string, unknown>;
  const s = h.state();
  const agents = s.agents as Record<string, { status: string; model: string; escalatedFrom?: string }>;
  const brief = s.brief as { claims: { id: string; kind: string; grade: string; verdict: string; evidence: string[] }[]; contradictions: unknown[] } | null;
  return { view: s.view, load: s.load, runStatus: (s.result as { status: string } | null)?.status ?? null, feed: s.feed, stage: s.stage, findings: (s.findings as unknown[]).length, edges: (s.edges as unknown[]).length, claims: brief?.claims.length ?? 0, claimList: brief?.claims.map((c) => [c.id, c.kind, c.grade, c.verdict, c.evidence.length]) ?? [], challenges: s.challenges, edgeTimes: s.edgeTimes, agents: Object.fromEntries(Object.entries(agents).map(([k, v]) => [k, { status: v.status, model: v.model, from: v.escalatedFrom ?? null }])), invocations: (s.invocations as { model_alias: string; status: string; retry_count: number; escalated_from: string | null }[]).map((i) => [i.model_alias, i.status, i.retry_count, i.escalated_from]), selectedClaim: s.selectedClaim, selectedEvidence: s.selectedEvidence, selectedEntity: s.selectedEntity, year: s.year, workspace: s.workspace, reduced: s.reduced, listView: s.listView, webgl: s.webgl, approval: s.approval ? { by: (s.approval as { approvedBy: string }).approvedBy } : null, layer: s.layer, panel: s.panel, faults: s.faults, fallback: s.fallback };
});
export async function ready(page: Page, url = "/") {
  await page.goto(url);
  await expect.poll(async () => (await state(page)).load, { timeout: 30_000 }).toMatchObject({ status: "ready" });
}
export async function done(page: Page, timeout = 60_000) {
  await expect.poll(async () => (await state(page)).stage, { timeout }).toBe("done");
}
