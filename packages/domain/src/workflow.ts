// The HELIX application workflow (blueprint section 2), as code:
//   research question -> deterministic retrieval over the raw corpus -> five retrieval/analysis agents in parallel
//   (literature + trials on haiku; cohort, genomics, drug evidence on sonnet) -> evidence graph -> critic (opus)
//   -> synthesis (opus, compact findings + challenges only) -> researcher review (human approval).
// Runs unchanged in a Web Worker (public sandbox) and in the API (persisted, audited).
import { Runtime, tokens, type AgentResult, type AgentSpec, type Finding, type Invocation, type RuntimeEvent, type Fault } from "@helix/agents";
import { analyzeCohort, drugEvidence, genomics, literature, retrieve, trials, type CohortInput, type Table2x2, type DrugInput, type GenomicsInput, type LiteratureInput, type TrialInput } from "./analysis.ts";
import { buildGraph, critique, synthesize, type CriticInput, type SynthesisInput } from "./synthesis.ts";
import type { Challenge, Corpus, Edge, ResearchBrief } from "./types.ts";

export const WORKFLOW_VERSION = "research-v1";
/** The demo question's concepts, by entity key: used when a free-text question does not name a disease, variant or compound. */
export const DEFAULT_CONCEPT_KEYS = ["HS", "SLC9X4", "SLC9X4:p.R412Q", "VELTRAZINE"];

const out = (r: { findings: Finding[]; confidence: number; assumptions: string[]; warnings?: string[] }) => ({ status: (r.findings.length ? "success" : "partial") as "success" | "partial", confidence: r.confidence, findings: r.findings, assumptions: r.assumptions, warnings: r.warnings ?? [] });

export const AGENTS = {
  literature: { name: "literature-agent", model: "haiku", effort: "low", promptVersion: "v1", description: "Retrieve, deduplicate and structure papers.", minConfidence: 0.5, maxAttempts: 2, deadlineMs: 15_000, run: (i) => out(literature(i)) } as AgentSpec<LiteratureInput>,
  cohort: { name: "cohort-agent", model: "sonnet", effort: "medium", promptVersion: "v1", description: "Analyze approved de-identified cohort statistics using code, not free-form guessing.", minConfidence: 0.6, maxAttempts: 2, deadlineMs: 20_000,
    run: (i, ctx) => out(analyzeCohort({ ...i, deep: ctx.model === "opus" })),
    // escalation sends only the 2x2 table behind the weak subgroup, not the cohort cells
    compact: (i, prev) => { const weak = prev.findings.find((f) => f.confidence < 0.6 && f.id === "cohort-homozygous"); return weak ? { ...i, cells: [], subgroup: weak.data.table as Table2x2 } : i; } } as AgentSpec<CohortInput>,
  genomics: { name: "genomics-agent", model: "sonnet", effort: "medium", promptVersion: "v1", description: "Interpret variant/pathway relationships with explicit evidence.", minConfidence: 0.6, maxAttempts: 2, deadlineMs: 20_000, run: (i) => out(genomics(i)) } as AgentSpec<GenomicsInput>,
  trial: { name: "trial-agent", model: "haiku", effort: "low", promptVersion: "v1", description: "Find and structure relevant clinical trials.", minConfidence: 0.5, maxAttempts: 2, deadlineMs: 15_000, run: (i) => out(trials(i)) } as AgentSpec<TrialInput>,
  drug: { name: "drug-evidence-agent", model: "sonnet", effort: "medium", promptVersion: "v1", description: "Summarize evidence around compounds and mechanisms.", minConfidence: 0.6, maxAttempts: 2, deadlineMs: 20_000, run: (i) => out(drugEvidence(i)) } as AgentSpec<DrugInput>,
  critic: { name: "evidence-critic", model: "opus", effort: "high", promptVersion: "v1", description: "Search for contradictory evidence, bias and unsupported inference.", minConfidence: 0, maxAttempts: 2, deadlineMs: 40_000,
    run: (i) => { const r = critique(i); return { status: "success", confidence: r.confidence, findings: r.findings, assumptions: ["the better-designed, larger study outweighs a smaller one on the same relation"], warnings: r.challenges.map((c) => `${c.findingId} ${c.verdict}`) }; } } as AgentSpec<CriticInput>,
  synthesizer: { name: "research-synthesizer", model: "opus", effort: "high", promptVersion: "v1", description: "Produce a research brief with provenance and uncertainty.", minConfidence: 0.3, maxAttempts: 2, deadlineMs: 40_000,
    run: (i) => { const r = synthesize(i); return { status: "success", confidence: r.confidence, findings: [{ id: "synthesis", type: "research_brief", summary: r.brief.title, confidence: r.confidence, evidence: [...new Set(r.brief.claims.flatMap((c) => c.evidence))], entities: [...new Set(i.findings.flatMap((f) => f.entities))], data: r.brief as unknown as Record<string, unknown> }], assumptions: r.assumptions, warnings: [] }; } } as AgentSpec<SynthesisInput>,
};

export interface WorkflowProgress { stage: "retrieve" | "agents" | "graph" | "critic" | "synthesize" | "done"; message: string; agent?: RuntimeEvent; /** findings an agent just returned (the graph grows as agents come back) */ partial?: Finding[] }

/** Entity ids a free-text question names (case-insensitive match on entity names and keys). Falls back to the corpus question's
 *  concepts for any of disease / variant / compound the text does not name, and says so. */
export function conceptsFor(text: string, corpus: Pick<Corpus, "entities" | "question">): { concepts: string[]; fallback: string[] } {
  const t = text.toLowerCase();
  const hits = corpus.entities.filter((e) => ["disease", "gene", "variant", "compound"].includes(e.type) && (t.includes(e.name.toLowerCase().replace(" (synthetic)", "")) || t.includes(e.key.toLowerCase()) || t.includes(e.key.split(":").at(-1)!.toLowerCase())));
  const fallback: string[] = [];
  const out = new Set(hits.map((h) => h.id));
  const base = corpus.question.concepts.length ? corpus.question.concepts : corpus.entities.filter((e) => DEFAULT_CONCEPT_KEYS.includes(e.key)).map((e) => e.id);
  for (const type of ["disease", "variant", "compound"]) if (!hits.some((h) => h.type === type)) { const d = corpus.entities.find((e) => e.type === type && base.includes(e.id)); if (d) { out.add(d.id); fallback.push(type); } }
  const v = corpus.entities.find((e) => e.type === "variant" && out.has(e.id)); if (v) { const g = corpus.entities.find((e) => e.type === "gene" && v.key.startsWith(e.key)); if (g) out.add(g.id); }
  return { concepts: [...out], fallback };
}

export interface ResearchResult {
  runId: string; status: "complete" | "partial";
  retrieval: { papers: number; scored: number; trials: number; annotations: number; bioactivity: number; cohortRecords: number; duplicatesRemoved: number; offTopic: number };
  agents: Record<"literature" | "cohort" | "genomics" | "trial" | "drug", AgentResult | { error: string }>;
  findings: Finding[];
  challenges: Challenge[];
  edges: Edge[];
  brief: ResearchBrief;
  invocations: Invocation[];
  rawCorpusTokens: number; synthesisInputTokens: number;
  ms: number;
}

export interface RunOptions { runId: string; tenant?: string; latencyScale?: number; faults?: Fault[]; cache?: Map<string, AgentResult>; onProgress?: (p: WorkflowProgress) => void; now?: () => number }

export async function research(corpus: Pick<Corpus, "evidence" | "cohort" | "question" | "entities">, opts: RunOptions): Promise<ResearchResult> {
  const t0 = (opts.now ?? Date.now)();
  const progress = opts.onProgress ?? (() => {});
  const rt = new Runtime({ workflow: WORKFLOW_VERSION, runId: opts.runId, tenant: opts.tenant, latencyScale: opts.latencyScale, faults: opts.faults, cache: opts.cache, now: opts.now, onEvent: (e) => progress({ stage: stageOf(e.agent), message: e.message ?? `${e.agent} ${e.type} on ${e.model}`, agent: e }) });
  const E = corpus.entities, Q = corpus.question;
  const concepts = new Set(Q.concepts);
  const variant = E.find((e) => e.type === "variant" && concepts.has(e.id))!, compound = E.find((e) => e.type === "compound" && concepts.has(e.id))!, phenotype = E.find((e) => e.key === "PH-RESP")!, disease = E.find((e) => e.type === "disease" && concepts.has(e.id))!;
  // 1. deterministic retrieval: the raw corpus is what the cheap tier never has to read whole
  const rawCorpusTokens = tokens(corpus.evidence) + tokens(corpus.cohort);
  const R = retrieve(corpus);
  progress({ stage: "retrieve", message: `${R.papers.length} of ${R.scored} concept-matching papers kept (corpus ${rawCorpusTokens.toLocaleString("en-US")} tokens), ${R.trials.length} trials, ${R.cohortRecords.length.toLocaleString("en-US")} cohort records aggregated into ${R.cohortCells.length} cells` });
  // 2. five agents in parallel on their own slices; a failed one leaves the run partial, it does not stop it
  progress({ stage: "agents", message: "literature, cohort, genomics, trial and drug-evidence agents in parallel" });
  const slim = E.map((e) => ({ id: e.id, name: e.name, type: e.type, attrs: e.attrs }));
  const returned = <T extends AgentResult>(p: Promise<T>) => p.then((r) => { progress({ stage: "agents", message: `${r.agent} returned ${r.findings.length} findings`, partial: r.findings }); return r; });
  const settled = await Promise.allSettled([
    returned(rt.invoke(AGENTS.literature, { papers: R.papers, concepts: Q.concepts, disease: disease.id, entities: slim.filter((e) => R.papers.some((p) => p.entities.includes(e.id))).map(({ id, name, type }) => ({ id, name, type })) })),
    returned(rt.invoke(AGENTS.cohort, { cells: R.cohortCells, evidenceId: R.cohortItem?.id ?? "", variant: variant.id, compound: compound.id, phenotype: phenotype.id })),
    returned(rt.invoke(AGENTS.genomics, { annotations: R.annotations, papers: R.papers.filter((p) => p.studyType === "preclinical"), entities: slim.filter((e) => ["gene", "variant", "protein", "pathway", "phenotype"].includes(e.type)), variant: variant.id })),
    returned(rt.invoke(AGENTS.trial, { trials: R.trials, concepts: Q.concepts, entities: slim.filter((e) => R.trials.some((t) => t.entities.includes(e.id))).map(({ id, name, type }) => ({ id, name, type })) })),
    returned(rt.invoke(AGENTS.drug, { bioactivity: R.bioactivity, papers: R.papers.filter((p) => p.studyType === "preclinical"), compound: compound.id, entities: slim.filter((e) => ["compound", "protein", "phenotype", "variant", "gene"].includes(e.type)) })),
  ]);
  const names = ["literature", "cohort", "genomics", "trial", "drug"] as const;
  const agents = Object.fromEntries(names.map((n, i) => [n, settled[i].status === "fulfilled" ? settled[i].value : { error: (settled[i] as PromiseRejectedResult).reason?.message ?? "failed" }])) as ResearchResult["agents"];
  const ok = settled.filter((s): s is PromiseFulfilledResult<AgentResult> => s.status === "fulfilled").map((s) => s.value);
  const findings = ok.flatMap((r) => r.findings);
  const lit = literature({ papers: R.papers, concepts: Q.concepts, disease: disease.id, entities: slim });
  // 3. evidence graph (deterministic), before the critic so the growth is visible as agents return
  progress({ stage: "graph", message: `${buildGraph(findings).length} evidence edges between ${new Set(findings.flatMap((f) => f.entities)).size} entities` });
  // 4. critic (opus) on the findings only
  progress({ stage: "critic", message: "evidence-critic: contradictions, bias, unsupported inference" });
  let challenges: Challenge[] = [], criticFailed = false;
  try { await rt.invoke(AGENTS.critic, { findings, warnings: ok.flatMap((r) => r.warnings) }); challenges = critique({ findings, warnings: [] }).challenges; } catch { criticFailed = true; }
  const edges = buildGraph(findings, challenges);
  // 5. synthesis (opus) gets compact findings + challenges + the entity names it needs, never the corpus
  const counts = { papers: R.papers.length - lit.duplicates, trials: R.trials.length, cohortRecords: R.cohortRecords.length, duplicatesRemoved: lit.duplicates };
  const synthInput: SynthesisInput = { question: Q.text, findings, challenges, entities: slim.filter((e) => findings.some((f) => f.entities.includes(e.id))).map(({ id, type, name }) => ({ id, type, name })), warnings: ok.flatMap((r) => r.warnings), counts };
  progress({ stage: "synthesize", message: `research-synthesizer on ${tokens(synthInput).toLocaleString("en-US")} tokens of structured findings (${Math.round((100 * tokens(synthInput)) / rawCorpusTokens)}% of the corpus)` });
  const syn = await rt.invoke(AGENTS.synthesizer, synthInput);
  const brief = syn.findings[0].data as unknown as ResearchBrief;
  const status = ok.length === 5 && !criticFailed ? "complete" : "partial";
  progress({ stage: "done", message: status === "complete" ? "awaiting researcher review" : criticFailed ? "partial: the critic failed on every tier; claims are ungraded by a critic" : `partial: ${5 - ok.length} agent(s) failed; synthesis used what returned` });
  return { runId: opts.runId, status, retrieval: { papers: R.papers.length, scored: R.scored, trials: R.trials.length, annotations: R.annotations.length, bioactivity: R.bioactivity.length, cohortRecords: R.cohortRecords.length, duplicatesRemoved: lit.duplicates, offTopic: lit.offTopic }, agents, findings, challenges, edges, brief, invocations: rt.invocations, rawCorpusTokens, synthesisInputTokens: tokens(synthInput), ms: (opts.now ?? Date.now)() - t0 };
}

const stageOf = (agent: string): WorkflowProgress["stage"] => agent === "evidence-critic" ? "critic" : agent === "research-synthesizer" ? "synthesize" : "agents";
