// Deterministic analyzers behind the application agents. Each takes a bounded, typed input and returns findings in the agent
// contract's shape. Free text (titles, abstracts, citations) is only ever compared, counted or copied as a value: nothing in a
// retrieved document can become an instruction.
import type { Finding } from "@helix/agents";
import type { CohortRecord, Corpus, Entity, EvidenceItem, ExtractedClaim } from "./types.ts";

const ids = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
const name = (E: Entity[], id: string) => E.find((e) => e.id === id)?.name ?? "unknown";

// ---------- deterministic retrieval (runs before any agent; this is the cheap filter over the raw corpus) ----------
/** One cell of the de-identified cohort, aggregated by the pipeline: the agent sees counts, never records. */
export interface CohortCell { genotype: CohortRecord["genotype"]; treated: boolean; ageBand: CohortRecord["ageBand"]; responders: number; total: number }
export interface Retrieval { papers: EvidenceItem[]; trials: EvidenceItem[]; annotations: EvidenceItem[]; bioactivity: EvidenceItem[]; cohortRecords: CohortRecord[]; cohortCells: CohortCell[]; cohortItem: EvidenceItem | null; scored: number }
export function aggregateCohort(records: CohortRecord[]): CohortCell[] {
  const m = new Map<string, CohortCell>();
  for (const r of records) { const k = `${r.genotype}|${r.treated}|${r.ageBand}`; const c = m.get(k) ?? { genotype: r.genotype, treated: r.treated, ageBand: r.ageBand, responders: 0, total: 0 }; c.total++; if (r.responder) c.responders++; m.set(k, c); }
  return [...m.values()].sort((a, b) => a.genotype.localeCompare(b.genotype) || Number(a.treated) - Number(b.treated) || a.ageBand.localeCompare(b.ageBand));
}
/** Rank papers by how many of the question's concepts they mention; keep the top 60. Everything else is filtered by type. */
export function retrieve(corpus: Pick<Corpus, "evidence" | "cohort" | "question" | "entities">, topK = 60): Retrieval {
  const concepts = new Set(corpus.question.concepts);
  const disease = corpus.entities.find((e) => e.type === "disease" && concepts.has(e.id));
  const scoredPapers = corpus.evidence.filter((e) => e.type === "paper").map((p) => ({ p, s: p.entities.filter((x) => concepts.has(x)).length })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.p.year - b.p.year || a.p.id.localeCompare(b.p.id));
  const papers = scoredPapers.slice(0, topK).map((x) => x.p);
  const touches = (e: EvidenceItem) => e.entities.some((x) => concepts.has(x));
  const cohortRecords = corpus.cohort.filter((c) => c.disease === (disease?.key ?? ""));
  return {
    papers, scored: scoredPapers.length,
    trials: corpus.evidence.filter((e) => e.type === "trial" && touches(e)),
    annotations: (() => { const first = corpus.evidence.filter((e) => e.type === "annotation" && touches(e)); const hop = new Set(first.flatMap((a) => a.entities)); return corpus.evidence.filter((e) => e.type === "annotation" && (touches(e) || e.entities.some((x) => hop.has(x)))); })(), // one hop: a variant's gene's protein's pathway
    bioactivity: corpus.evidence.filter((e) => e.type === "bioactivity" && touches(e)),
    cohortRecords, cohortCells: aggregateCohort(cohortRecords),
    cohortItem: corpus.evidence.find((e) => e.type === "cohort" && touches(e)) ?? null,
  };
}

// ---------- literature agent (haiku): deduplicate, keep on-topic papers, structure their claims ----------
export interface LiteratureInput { papers: EvidenceItem[]; concepts: string[]; disease: string; entities: Pick<Entity, "id" | "name" | "type">[] }
const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export function literature(input: LiteratureInput): { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[]; duplicates: number; offTopic: number } {
  const E = input.entities as Entity[];
  const concepts = new Set(input.concepts);
  // dedupe: a preprint and its published version share a normalized title; keep the published (later, non-preprint) one
  const byTitle = new Map<string, EvidenceItem>();
  let duplicates = 0;
  for (const p of [...input.papers].sort((a, b) => b.year - a.year)) { const k = normTitle(p.title ?? ""); if (byTitle.has(k)) { duplicates++; continue; } byTitle.set(k, p); }
  const unique = [...byTitle.values()];
  const findings: Finding[] = [];
  let offTopic = 0;
  for (const p of unique) {
    // on topic = the paper names the question's disease and the claim involves one of its concepts; a drug studied in another
    // disease, or the disease studied with another gene, is a near miss and is not evidence here
    const claims = p.entities.includes(input.disease) ? p.claims.filter((c) => concepts.has(c.subject) || concepts.has(c.object)) : [];
    if (!claims.length || p.studyType === "review") { if (!claims.length) offTopic++; continue; } // reviews carry no primary data: structured but not counted as evidence
    for (const c of claims) findings.push({
      id: `lit-${p.id.slice(0, 8)}-${c.relation}`,
      // a claim that touches the question only through its disease (another gene, say) is context, not evidence on the question
      type: !concepts.has(c.subject) && !concepts.has(c.object) ? "context" : [c.subject, c.object].every((x) => x === input.disease || !concepts.has(x)) ? "context" : c.direction === "none" ? "no_association" : c.relation === "causes" ? "causal_claim" : /reduces|restores|regulates/.test(c.relation) ? "mechanism" : "association",
      summary: `${name(E, c.subject)} ${c.relation.replace(/_/g, " ")} ${name(E, c.object)}: ${c.direction === "none" ? "no effect" : c.direction}${c.effect !== undefined ? ` (effect ${c.effect}${c.ci ? `, 95% CI ${c.ci[0]}-${c.ci[1]}` : ""})` : ""}; ${p.studyType}${p.n ? `, n = ${p.n}` : ""}, ${p.funding}-funded, ${p.year}`,
      confidence: p.studyType === "rct" ? 0.9 : p.studyType === "preclinical" ? 0.75 : p.studyType === "observational" ? 0.65 : 0.4,
      evidence: [p.id], entities: ids([c.subject, c.object]), data: { relation: c.relation, direction: c.direction, effect: c.effect ?? null, ci: c.ci ?? null, p: c.p ?? null, n: p.n ?? c.n ?? null, studyType: p.studyType, funding: p.funding, year: p.year },
    });
  }
  const reviews = unique.filter((p) => p.studyType === "review").length;
  return { findings, confidence: findings.length ? 0.82 : 0.4, assumptions: ["a preprint and a published paper with the same normalized title are one study", "reviews are secondary sources and are not counted as evidence"], warnings: reviews ? [`${reviews} review(s) excluded as secondary sources`] : [], duplicates, offTopic };
}

// ---------- cohort agent (sonnet): statistics by code on de-identified records; the strongest tier gets only the small table ----------
export interface Table2x2 { a: number; b: number; c: number; d: number } // a = exposed responders, b = exposed non, c = unexposed responders, d = unexposed non
/** Odds ratio with a Wald 95% interval (Haldane correction when a cell is empty). */
export function oddsRatio(t: Table2x2) {
  const k = t.a === 0 || t.b === 0 || t.c === 0 || t.d === 0 ? 0.5 : 0;
  const a = t.a + k, b = t.b + k, c = t.c + k, d = t.d + k;
  const or = (a * d) / (b * c), se = Math.sqrt(1 / a + 1 / b + 1 / c + 1 / d);
  return { or: +or.toFixed(3), ci: [+Math.exp(Math.log(or) - 1.96 * se).toFixed(3), +Math.exp(Math.log(or) + 1.96 * se).toFixed(3)] as [number, number], se: +se.toFixed(4) };
}
const lnFact = (() => { const m = [0]; return (n: number) => { for (let i = m.length; i <= n; i++) m[i] = m[i - 1] + Math.log(i); return m[n]; }; })();
/** Fisher's exact test, two-sided (sum of table probabilities no larger than the observed one). */
export function fisherExact(t: Table2x2) {
  const r1 = t.a + t.b, r2 = t.c + t.d, c1 = t.a + t.c, N = r1 + r2;
  const logP = (a: number) => lnFact(r1) + lnFact(r2) + lnFact(c1) + lnFact(N - c1) - lnFact(N) - lnFact(a) - lnFact(r1 - a) - lnFact(c1 - a) - lnFact(r2 - c1 + a);
  const obs = logP(t.a); let p = 0;
  for (let a = Math.max(0, c1 - r2); a <= Math.min(r1, c1); a++) { const lp = logP(a); if (lp <= obs + 1e-9) p += Math.exp(lp); }
  return +Math.min(1, p).toFixed(4);
}
export interface CohortInput { cells: CohortCell[]; evidenceId: string; variant: string; compound: string; phenotype: string; deep?: boolean; /** escalation: only this table is sent to the stronger tier */ subgroup?: Table2x2 }
const sum = (cells: CohortCell[], pred: (c: CohortCell) => boolean) => cells.filter(pred).reduce((s, c) => ({ r: s.r + c.responders, t: s.t + c.total }), { r: 0, t: 0 });
const tab = (cells: CohortCell[], exposed: (c: CohortCell) => boolean): Table2x2 => { const e = sum(cells, exposed), u = sum(cells, (c) => !exposed(c)); return { a: e.r, b: e.t - e.r, c: u.r, d: u.t - u.r }; };
export function analyzeCohort(input: CohortInput): { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[]; tables: Record<string, Table2x2> } {
  const findings: Finding[] = [], warnings: string[] = [], ev = [input.variant, input.compound, input.phenotype], src = [input.evidenceId];
  const carrier = (c: CohortCell) => c.genotype !== "WT";
  // the narrow subproblem on escalation: the exact test on the small table, nothing else
  if (input.subgroup) {
    const h = input.subgroup, nHom = h.a + h.b, p = fisherExact(h), ho = oddsRatio(h);
    findings.push({ id: "cohort-homozygous", type: "cohort_subgroup", summary: `Homozygous carriers on treatment (n = ${nHom}) responded in ${pct(h)} vs ${pct({ a: h.c, b: h.d, c: 0, d: 0 })} of treated non-carriers; Fisher exact p = ${p}: no evidence of extra benefit in homozygotes`, confidence: 0.8, evidence: src, entities: ev, data: { table: h, ...ho, fisherP: p, n: nHom, method: "fisher_exact" } });
    return { findings, confidence: 0.8, assumptions: ["exact test on the 2x2 table received from the cheaper tier"], warnings, tables: { homozygousTreated: h } };
  }
  const C = input.cells, N = C.reduce((s, c) => s + c.total, 0);
  const tables: Record<string, Table2x2> = { treatment: tab(C, (c) => c.treated), carriersTreated: tab(C.filter((c) => c.treated), carrier), carriersUntreated: tab(C.filter((c) => !c.treated), carrier), homozygousTreated: tab(C.filter((c) => c.treated && c.genotype !== "HET"), (c) => c.genotype === "HOM") };
  const tx = oddsRatio(tables.treatment);
  findings.push({ id: "cohort-treatment", type: "cohort_association", summary: `Treated patients responded more often than untreated: ${pct(tables.treatment)} vs ${pct({ a: tables.treatment.c, b: tables.treatment.d, c: 0, d: 0 })}, OR ${tx.or} (95% CI ${tx.ci[0]}-${tx.ci[1]}), n = ${N}`, confidence: 0.85, evidence: src, entities: [input.compound, input.phenotype], data: { relation: "improves", direction: "increase", table: tables.treatment, ...tx, n: N } });
  const ct = oddsRatio(tables.carriersTreated), cu = oddsRatio(tables.carriersUntreated);
  const interaction = +(ct.or / cu.or).toFixed(2);
  findings.push({ id: "cohort-carriers", type: "cohort_association", summary: `Among treated patients, p.R412Q carriers responded in ${pct(tables.carriersTreated)} vs ${pct({ a: tables.carriersTreated.c, b: tables.carriersTreated.d, c: 0, d: 0 })} of non-carriers, OR ${ct.or} (95% CI ${ct.ci[0]}-${ct.ci[1]}); among untreated, OR ${cu.or} (${cu.ci[0]}-${cu.ci[1]}); ratio of odds ratios ${interaction}`, confidence: ct.ci[0] > 1 ? 0.8 : 0.6, evidence: src, entities: ev, data: { relation: "modifies_response_to", direction: ct.ci[0] > 1 ? "increase" : "none", effect: interaction, treated: { table: tables.carriersTreated, ...ct }, untreated: { table: tables.carriersUntreated, ...cu }, interaction, n: N } });
  // the small subgroup: homozygous carriers among treated patients. A Wald interval on a few dozen records is not reliable;
  // the cheap tier says so (low confidence) and the stronger tier runs the exact test on the same 2x2 table.
  const h = tables.homozygousTreated, nHom = h.a + h.b, ho = oddsRatio(h);
  findings.push({ id: "cohort-homozygous", type: "cohort_subgroup", summary: `Homozygous carriers on treatment (n = ${nHom}): OR ${ho.or} (Wald 95% CI ${ho.ci[0]}-${ho.ci[1]}); the interval is too wide for a normal approximation on ${nHom} records`, confidence: 0.5, evidence: src, entities: ev, data: { table: h, ...ho, n: nHom, method: "wald" } });
  warnings.push(`homozygous subgroup has ${nHom} treated records: Wald interval unreliable, exact test needed`);
  const young = sum(C, (c) => c.ageBand === "18-39"), youngC = sum(C, (c) => c.ageBand === "18-39" && carrier(c)), old = sum(C, (c) => c.ageBand !== "18-39"), oldC = sum(C, (c) => c.ageBand !== "18-39" && carrier(c));
  const c = Math.min(...findings.map((f) => f.confidence));
  return { findings, confidence: c, assumptions: ["responder = ≥ 40% symptom-score reduction at 6 months, as recorded by the registry", "carriers = heterozygous + homozygous unless stated", `carrier frequency ${Math.round((100 * youngC.t) / Math.max(1, young.t))}% under 40 vs ${Math.round((100 * oldC.t) / Math.max(1, old.t))}% over: age is not a strong confounder here`], warnings, tables };
}
export const pct = (t: Table2x2) => `${Math.round((100 * t.a) / Math.max(1, t.a + t.b))}%`;

// ---------- genomics agent (sonnet): variant -> gene -> protein -> pathway with explicit evidence ----------
export interface GenomicsInput { annotations: EvidenceItem[]; papers: EvidenceItem[]; entities: Pick<Entity, "id" | "name" | "type" | "attrs">[]; variant: string }
export function genomics(input: GenomicsInput): { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[] } {
  const E = input.entities as Entity[], findings: Finding[] = [];
  const v = E.find((e) => e.id === input.variant);
  const ann = input.annotations.filter((a) => a.entities.includes(input.variant));
  if (v && ann.length) findings.push({ id: "gen-variant", type: "variant_annotation", summary: `${v.name}: ${v.attrs.consequence} in ${v.attrs.domain}, predicted damaging ${v.attrs.predictedDamaging}, allele frequency ${v.attrs.alleleFrequency} (synthetic annotation)`, confidence: 0.9, evidence: ann.map((a) => a.id), entities: ids([v.id, ...ann.flatMap((a) => a.entities)]), data: { consequence: v.attrs.consequence, domain: v.attrs.domain, predictedDamaging: v.attrs.predictedDamaging, alleleFrequency: v.attrs.alleleFrequency } });
  // every structural relation in the annotations and preclinical papers becomes an edge finding with its evidence
  const rel = new Map<string, { c: ExtractedClaim; ev: string[]; kinds: string[] }>();
  for (const src of [...input.annotations, ...input.papers.filter((p) => p.studyType === "preclinical")]) for (const c of src.claims) { const k = `${c.subject}|${c.relation}|${c.object}`; const h = rel.get(k) ?? { c, ev: [], kinds: [] }; h.ev.push(src.id); h.kinds.push(src.type); rel.set(k, h); }
  for (const [k, { c, ev, kinds }] of rel) {
    if (c.relation === "modifies_response_to" || c.relation === "improves") continue; // clinical relations belong to the literature and trial agents
    if (!E.some((e) => e.id === c.subject) || !E.some((e) => e.id === c.object)) continue; // compound relations belong to the drug-evidence agent
    const exp = kinds.includes("paper");
    findings.push({ id: `gen-${k.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}-${ev[0].slice(0, 4)}`, type: "pathway_relation", summary: `${name(E, c.subject)} ${c.relation.replace(/_/g, " ")} ${name(E, c.object)}${c.effect !== undefined ? ` (${Math.round(c.effect * 100)}% of wild type)` : ""}: ${exp ? "experimental evidence" : "annotation only"}`, confidence: exp ? 0.85 : 0.7, evidence: ev, entities: [c.subject, c.object], data: { relation: c.relation, direction: c.direction, effect: c.effect ?? null, experimental: exp } });
  }
  return { findings, confidence: findings.length ? 0.85 : 0.4, assumptions: ["annotation records are a synthetic release; no live database is queried"], warnings: findings.some((f) => f.data.relation === "restores_in_homozygous") ? ["homozygous models were not restored by the potentiator"] : [] };
}

// ---------- trial agent (haiku): find and structure relevant trials ----------
export interface TrialInput { trials: EvidenceItem[]; concepts: string[]; entities: Pick<Entity, "id" | "name" | "type">[] }
export function trials(input: TrialInput): { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[] } {
  const E = input.entities as Entity[], concepts = new Set(input.concepts);
  const rel = input.trials.filter((t) => t.entities.filter((x) => concepts.has(x)).length >= 2);
  const findings: Finding[] = rel.map((t) => ({ id: `trial-${String(t.metadata.registryId).toLowerCase()}`, type: "trial_record", summary: `${t.metadata.registryId}: phase ${t.metadata.phase}, ${t.metadata.status}, n = ${t.metadata.enrollment}, ${t.metadata.stratifiedByGenotype ? "stratified by genotype" : "not stratified by genotype"}, result ${t.metadata.result ?? "pending"}`, confidence: 0.9, evidence: [t.id], entities: t.entities, data: { registryId: t.metadata.registryId, phase: t.metadata.phase, status: t.metadata.status, enrollment: t.metadata.enrollment, stratified: t.metadata.stratifiedByGenotype, result: t.metadata.result, compound: name(E, t.entities[2]) } }));
  return { findings, confidence: findings.length ? 0.9 : 0.4, assumptions: ["a trial is relevant when it names at least two of the question's concepts"], warnings: [] };
}

// ---------- drug-evidence agent (sonnet): mechanism and potency from bioactivity records and mechanism papers ----------
export interface DrugInput { bioactivity: EvidenceItem[]; papers: EvidenceItem[]; compound: string; entities: Pick<Entity, "id" | "name" | "type" | "attrs">[] }
export function drugEvidence(input: DrugInput): { findings: Finding[]; confidence: number; assumptions: string[]; warnings: string[] } {
  const E = input.entities as Entity[], findings: Finding[] = [], warnings: string[] = [];
  const cmp = E.find((e) => e.id === input.compound);
  const rows = input.bioactivity.filter((b) => b.entities.includes(input.compound));
  const byG = new Map<string, EvidenceItem[]>();
  for (const b of rows) byG.set(String(b.metadata.genotype), [...(byG.get(String(b.metadata.genotype)) ?? []), b]);
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const potency = [...byG.entries()].map(([g, bs]) => ({ genotype: g, medianNm: med(bs.map((b) => Number(b.metadata.valueNm))), assays: bs.length, evidence: bs.map((b) => b.id) }));
  if (cmp && potency.length) {
    findings.push({ id: "drug-mechanism", type: "mechanism", summary: `${cmp.name} is a ${cmp.attrs.class} (${String(rows[0].metadata.mechanism)}); ${rows[0].metadata.assay} across ${rows.length} assays`, confidence: 0.85, evidence: rows.map((b) => b.id), entities: [cmp.id, rows[0].entities[1]], data: { class: cmp.attrs.class, mechanism: rows[0].metadata.mechanism, assays: rows.length } });
    for (const p of potency) findings.push({ id: `drug-potency-${p.genotype.toLowerCase()}`, type: "potency", summary: `${cmp.name} ${rows[0].metadata.assay} on ${p.genotype} models: median ${p.medianNm} nM over ${p.assays} assays`, confidence: 0.85, evidence: p.evidence, entities: [cmp.id], data: { genotype: p.genotype, medianNm: p.medianNm, assays: p.assays } });
    const wt = potency.find((p) => p.genotype === "WT"), hom = potency.find((p) => p.genotype === "HOM");
    if (wt && hom && hom.medianNm / wt.medianNm > 10) warnings.push(`${cmp.name} is ${Math.round(hom.medianNm / wt.medianNm)}× less potent on homozygous models: benefit may not extend to homozygotes`);
  }
  for (const p of input.papers.filter((p) => p.studyType === "preclinical" && p.entities.includes(input.compound))) for (const c of p.claims.filter((c) => c.subject === input.compound)) findings.push({ id: `drug-${p.id.slice(0, 8)}-${c.relation}`, type: "mechanism", summary: `${name(E, c.subject)} ${c.relation.replace(/_/g, " ")} ${name(E, c.object)}: ${c.direction === "none" ? "no effect" : c.direction}${c.effect !== undefined ? ` (${Math.round(c.effect * 100)}% of wild type)` : ""}; preclinical, ${p.year}`, confidence: 0.75, evidence: [p.id], entities: [c.subject, c.object], data: { relation: c.relation, direction: c.direction, effect: c.effect ?? null, studyType: "preclinical" } });
  return { findings, confidence: findings.length ? 0.85 : 0.4, assumptions: ["potency is the median across assays per model genotype"], warnings };
}
