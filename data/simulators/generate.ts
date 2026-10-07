// Synthetic data generator: writes data/fixtures/{scenario,provenance,cost-baseline}.json. Deterministic for a seed.
// The cost baseline is the invocation ledger of one clean run; the token/cost regression test compares against it.
import { mkdirSync, writeFileSync } from "node:fs";
import { generateCorpus, research, SCENARIO_VERSION, WORKFLOW_VERSION } from "../../packages/domain/src/index.ts";
import { summarize } from "../../packages/agents/src/index.ts";

const seed = Number(process.env.SEED ?? 7);
const out = new URL("../fixtures/", import.meta.url);
mkdirSync(out, { recursive: true });
const sc = generateCorpus(seed);
writeFileSync(new URL("scenario.json", out), JSON.stringify(sc));
let t = 0;
const run = await research(sc, { runId: "baseline-run-0001", latencyScale: 0, now: () => (t += 1000) });
const summary = summarize(run.invocations);
const challenged = run.brief.claims.filter((c) => c.verdict !== "supported").length;
writeFileSync(new URL("cost-baseline.json", out), JSON.stringify({ workflow: WORKFLOW_VERSION, scenario: SCENARIO_VERSION, seed, totalCostUsd: summary.totalCostUsd, byAgent: summary.byAgent.map((a) => ({ agent: a.agent, model: a.model, calls: a.calls, inputTokens: a.inputTokens, outputTokens: a.outputTokens, costUsd: a.costUsd })), escalations: summary.escalations, rawCorpusTokens: run.rawCorpusTokens, synthesisInputTokens: run.synthesisInputTokens, findings: run.findings.length, claims: run.brief.claims.length, challenged, contradicted: run.brief.contradictions.length, papers: run.retrieval.papers, duplicatesRemoved: run.retrieval.duplicatesRemoved, cohortRecords: run.retrieval.cohortRecords }, null, 1));
writeFileSync(new URL("provenance.json", out), JSON.stringify({
  generated: new Date().toISOString(), seed, scenario: SCENARIO_VERSION, workflow: WORKFLOW_VERSION,
  note: "Everything in scenario.json is synthetic: the disease, gene, variant, proteins, pathways, compounds, trials, papers, authors and the registry cohort are invented and named so that none matches a real one; the cohort has age bands and no identifiers. No model is called: agents are deterministic analyzers charged simulated tokens at the configured price table.",
  counts: { entities: sc.entities.length, evidence: sc.evidence.length, papers: sc.evidence.filter((e) => e.type === "paper").length, trials: sc.evidence.filter((e) => e.type === "trial").length, cohortRecords: sc.cohort.length, plantedDuplicates: sc.planted.duplicates },
}, null, 1));
console.log(JSON.stringify({ msg: "generated", entities: sc.entities.length, evidence: sc.evidence.length, cohort: sc.cohort.length, findings: run.findings.length, claims: run.brief.claims.length, challenged, costUsd: summary.totalCostUsd, escalations: summary.escalations, synthesisTokens: run.synthesisInputTokens, rawTokens: run.rawCorpusTokens, retrieval: run.retrieval }));
