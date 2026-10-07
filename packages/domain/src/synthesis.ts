// The expensive end of the workflow: the evidence graph (deterministic), the critic (opus tier) that looks for contradictions,
// bias and unsupported inference among the agents' findings, and the synthesizer (opus tier) that writes a research brief
// with provenance and graded uncertainty from compact findings and challenges only, never from the corpus.
import type { Finding } from "@helix/agents";
import type { Challenge, Claim, Edge, Entity, EvidenceItem, Grade, ResearchBrief } from "./types.ts";

/** Entity graph from findings: each finding that names a relation links its two entities; edges carry evidence ids and a state. */
export function buildGraph(findings: Finding[], challenges: Challenge[] = []): Edge[] {
  const edges = new Map<string, Edge>();
  const bad = new Map(challenges.map((c) => [c.findingId, c.verdict]));
  for (const f of findings) {
    const rel = f.data.relation as string | undefined; if (!rel || f.entities.length < 2) continue;
    const dir = (f.data.direction as Edge["direction"]) ?? "increase";
    const k = `${f.entities[0]}>${f.entities[1]}>${rel}>${dir}`;
    const v = bad.get(f.id);
    const state: Edge["state"] = v === "contradicted" || v === "unsupported" ? "contradicted" : v === "weak" ? "weak" : "supported";
    const have = edges.get(k);
    if (have) { have.evidence.push(...f.evidence); have.confidence = Math.max(have.confidence, f.confidence); if (state === "contradicted" || (state === "weak" && have.state === "supported")) have.state = state; }
    else edges.set(k, { source: f.entities[0], target: f.entities[1], relation: rel, direction: dir, confidence: f.confidence, evidence: [...f.evidence], state });
  }
  return [...edges.values()].sort((a, b) => a.relation.localeCompare(b.relation) || a.source.localeCompare(b.source));
}

// ---------- critic (opus tier): contradictions, bias, unsupported inference; findings in, challenges out ----------
export interface CriticInput { findings: Finding[]; warnings: string[] }
const weight = (st: unknown, n: unknown) => (st === "rct" ? 3 : st === "preclinical" ? 2 : st === "observational" ? 1 : 0) + Math.min(2, Math.log10(Math.max(1, Number(n ?? 1))) / 1.5);
export function critique(input: CriticInput): { challenges: Challenge[]; confidence: number; findings: Finding[] } {
  const F = input.findings, challenges: Challenge[] = [];
  const lit = F.filter((f) => ["association", "no_association", "causal_claim", "mechanism", "cohort_association"].includes(f.type) && f.data.relation);
  const pair = (f: Finding) => f.entities.slice(0, 2).join();
  const design = (f: Finding) => (f.data.studyType as string | undefined) ?? (f.type === "cohort_association" ? "observational" : "unknown");
  // 1. contradictions: same relation between the same two entities, opposite direction; the better-designed, larger study wins.
  //    If the weaker study's effect sits inside the stronger one's interval it is "weak" (compatible, not confirmed), else "contradicted".
  for (const f of lit) {
    const same = lit.filter((g) => g.id !== f.id && g.data.relation === f.data.relation && pair(g) === pair(f));
    const opp = same.filter((g) => (g.data.direction === "none") !== (f.data.direction === "none"));
    if (!opp.length) continue;
    const mine = weight(design(f), f.data.n), theirs = Math.max(...opp.map((g) => weight(design(g), g.data.n)));
    if (theirs > mine) {
      const strongest = opp.sort((a, b) => weight(design(b), b.data.n) - weight(design(a), a.data.n))[0];
      const ci = strongest.data.ci as [number, number] | null, eff = Number(f.data.effect);
      const inside = !!ci && Number.isFinite(eff) && eff >= ci[0] && eff <= ci[1];
      challenges.push({ findingId: f.id, verdict: inside ? "weak" : "contradicted", reason: `a ${design(strongest)} with n = ${strongest.data.n} finds ${strongest.data.direction === "none" ? "no effect" : strongest.data.direction} for the same relation${ci ? ` (95% CI ${ci[0]}-${ci[1]})` : ""}; this ${design(f)} (n = ${f.data.n ?? "?"}${f.data.funding === "industry" ? ", industry-funded" : ""}${Number.isFinite(eff) ? `, effect ${eff}` : ""}) ${inside ? "is compatible with that interval but cannot confirm an effect" : "cannot outweigh it"}`, missingEvidence: ["rct"], request: "a randomized comparison stratified by genotype, or an individual-participant meta-analysis", contradictedBy: opp.map((g) => g.id) });
    }
  }
  // 2. unsupported inference: a causal claim from a case series or an observational design
  for (const f of lit.filter((f) => f.type === "causal_claim" && f.data.studyType !== "rct")) challenges.push({ findingId: f.id, verdict: "unsupported", reason: `"causes" is asserted from a ${f.data.studyType}${f.data.n ? ` of ${f.data.n}` : ""}: association, if any, is not causation`, missingEvidence: ["rct", "mendelian_randomization"], request: "a genotype-stratified randomized trial or a Mendelian-randomization analysis before any causal wording", contradictedBy: [] });
  // 3. bias: a cluster of small positive observational studies that is mostly industry-funded is weak as a body of evidence
  const pos = lit.filter((f) => f.type === "association" && f.data.studyType === "observational" && f.data.direction !== "none");
  const industry = pos.filter((f) => f.data.funding === "industry").length;
  if (pos.length >= 3 && industry / pos.length >= 0.5) for (const f of pos) if (!challenges.some((c) => c.findingId === f.id)) challenges.push({ findingId: f.id, verdict: "weak", reason: `one of ${pos.length} small positive observational studies, ${industry} of them industry-funded; consistent direction, but shared sponsor and design limit what they can show`, missingEvidence: ["rct"], request: "an independent replication or a trial", contradictedBy: [] });
  // 4. extrapolation: a benefit claimed for carriers while the subgroup and mechanism evidence say homozygotes are not helped
  const homNo = F.find((f) => f.data.relation === "restores_in_homozygous" && f.data.direction === "none");
  const homCohort = F.find((f) => f.id === "cohort-homozygous");
  if (homNo && homCohort) for (const f of pos) { const c = challenges.find((c) => c.findingId === f.id); if (c) c.reason += "; homozygous carriers were not restored in cell models and show no extra benefit in the registry subgroup"; }
  const bad = challenges.filter((c) => c.verdict !== "supported");
  const findings: Finding[] = bad.map((c) => ({ id: `challenge-${c.findingId}`, type: c.verdict === "contradicted" ? "contradicted_claim" : c.verdict === "unsupported" ? "unsupported_claim" : "weak_claim", summary: `${c.findingId}: ${c.reason}. Request: ${c.request}`, confidence: 0.9, evidence: F.find((f) => f.id === c.findingId)?.evidence ?? [], entities: [], data: { findingId: c.findingId, verdict: c.verdict, missing: c.missingEvidence, contradictedBy: c.contradictedBy } }));
  return { challenges, confidence: +(1 - bad.length / Math.max(1, lit.length)).toFixed(2), findings };
}

// ---------- synthesizer (opus tier): a research brief with provenance and graded uncertainty ----------
export interface SynthesisInput { question: string; findings: Finding[]; challenges: Challenge[]; entities: Pick<Entity, "id" | "type" | "name">[]; warnings: string[]; counts: { papers: number; trials: number; cohortRecords: number; duplicatesRemoved: number } }
export const DISCLAIMER = "Research-only synthesis of synthetic evidence. Not a diagnosis, not treatment advice, not for clinical decisions. Every statement cites the evidence items it rests on; the grades describe the evidence, not a recommendation.";
const GRADE_ORDER: Grade[] = ["very_low", "low", "moderate", "high"];
const worst = (xs: Grade[]) => xs.sort((a, b) => GRADE_ORDER.indexOf(a) - GRADE_ORDER.indexOf(b))[0] ?? "very_low";
const verdictOf = (fs: Finding[], ch: Challenge[]): Claim["verdict"] => { const vs = fs.map((f) => ch.find((c) => c.findingId === f.id)?.verdict ?? "supported"); return vs.includes("unsupported") ? "unsupported" : vs.includes("contradicted") ? "contradicted" : vs.includes("weak") ? "weak" : "supported"; };

export function synthesize(input: SynthesisInput): { brief: ResearchBrief; confidence: number; assumptions: string[] } {
  const F = input.findings, CH = input.challenges, E = input.entities;
  const nm = (id: string) => E.find((e) => e.id === id)?.name ?? "unknown";
  const by = (pred: (f: Finding) => boolean) => F.filter(pred);
  const claims: Claim[] = [];
  const claim = (kind: string, text: string, fs: Finding[], basis: string[], grade: Grade) => {
    const used = fs.filter(Boolean); if (!used.length) return; // section 16: no claim without evidence
    const ev = [...new Set(used.flatMap((f) => f.evidence))]; if (!ev.length) return;
    const verdict = verdictOf(used, CH);
    const g: Grade = verdict === "unsupported" ? "very_low" : verdict === "contradicted" ? "low" : verdict === "weak" ? worst([grade, "low"]) : grade;
    claims.push({ id: `claim-${claims.length + 1}`, kind, text, evidence: ev, basis, findingIds: used.map((f) => f.id), grade: g, verdict });
  };
  const variantAnn = by((f) => f.type === "variant_annotation"), reduces = by((f) => f.data.relation === "reduces" && f.data.direction === "decrease");
  const restores = by((f) => f.data.relation === "restores"), homNo = by((f) => f.data.relation === "restores_in_homozygous");
  const potency = by((f) => f.type === "potency"), mech = by((f) => f.id === "drug-mechanism");
  const obs = by((f) => f.type === "association" && f.data.studyType === "observational"), rct = by((f) => f.type === "no_association" && f.data.studyType === "rct");
  const rctBenefit = by((f) => f.type === "association" && f.data.studyType === "rct");
  const cohortC = by((f) => f.id === "cohort-carriers"), cohortH = by((f) => f.id === "cohort-homozygous"), cohortT = by((f) => f.id === "cohort-treatment");
  const causal = by((f) => f.type === "causal_claim"), tr = by((f) => f.type === "trial_record");
  const variant = variantAnn[0] ? nm(variantAnn[0].entities[0]) : "the variant";
  const ors = obs.map((f) => Number(f.data.effect)).filter((x) => x > 0);
  const pooled = ors.length ? +Math.exp(ors.reduce((s, x) => s + Math.log(x), 0) / ors.length).toFixed(2) : null;
  claim("mechanism", `${variant} is a ${variantAnn[0]?.data.consequence ?? "missense"} change in ${variantAnn[0]?.data.domain ?? "the transporter"} that reduces transporter activity to about ${reduces[0] ? Math.round(Number(reduces[0].data.effect) * 100) : "?"}% of wild type.`, [...variantAnn, ...reduces], ["annotation", "preclinical"], "moderate");
  claim("pharmacology", `${mech[0] ? nm(mech[0].entities[0]) : "The compound"} is a potentiator: it restores flux in heterozygous models (${potency.find((p) => p.data.genotype === "HET")?.data.medianNm ?? "?"} nM) but not in homozygous ones (${potency.find((p) => p.data.genotype === "HOM")?.data.medianNm ?? "?"} nM, ${homNo[0] ? Math.round(Number(homNo[0].data.effect) * 100) : "?"}% of wild type at the highest concentration).`, [...mech, ...potency, ...restores, ...homNo], ["bioactivity", "preclinical"], "moderate");
  claim("association", `${obs.length} observational studies report that carriers respond more often to treatment (pooled OR ${pooled ?? "?"}, n = ${obs.reduce((s, f) => s + Number(f.data.n ?? 0), 0)}); ${obs.filter((f) => f.data.funding === "industry").length} are industry-funded and none randomized by genotype.`, obs, ["observational"], "low");
  claim("trial_evidence", `The genotype-stratified substudy of a phase 3 trial (n = ${rct[0]?.data.n ?? "?"}) found no interaction between carrier status and response (interaction OR ${rct[0]?.data.effect ?? "?"}, 95% CI ${rct[0]?.data.ci ? (rct[0].data.ci as number[]).join("-") : "?"}), while the drug improved response overall (OR ${rctBenefit[0]?.data.effect ?? "?"}).`, [...rct, ...rctBenefit], ["rct"], "high");
  claim("cohort", `In the registry (n = ${cohortC[0]?.data.n ?? "?"}, de-identified), treated carriers responded more often than treated non-carriers (OR ${(cohortC[0]?.data.treated as { or: number } | undefined)?.or ?? "?"}), but homozygous carriers showed no extra benefit (${cohortH[0]?.data.method === "fisher_exact" ? `Fisher exact p = ${cohortH[0].data.fisherP}` : "wide interval"}, n = ${cohortH[0]?.data.n ?? "?"}).`, [...cohortT, ...cohortC, ...cohortH], ["cohort"], "moderate");
  claim("progression", `A case series proposes that ${variant} causes faster progression.`, causal, ["rct", "mendelian_randomization"], "very_low");
  const pending = tr.filter((t) => t.data.result === null);
  claim("trials", `${tr.length} registered trials name the question: ${tr.map((t) => `${t.data.registryId} (phase ${t.data.phase}, ${t.data.status}${t.data.stratified ? ", genotype-stratified" : ""})`).join("; ")}.`, tr, ["trial"], "high");
  const contradictions = claims.filter((c) => c.verdict === "contradicted" || c.verdict === "weak").map((c) => ({ claimId: c.id, against: [...new Set(c.findingIds.flatMap((id) => CH.find((x) => x.findingId === id)?.contradictedBy ?? []))], text: CH.find((x) => c.findingIds.includes(x.findingId) && (x.verdict === "contradicted" || x.verdict === "weak"))?.reason ?? "" }));
  const why: Record<Grade, string> = { high: "randomized or registered primary evidence, consistent", moderate: "experimental or large observational evidence, not randomized by genotype", low: "small observational studies, shared sponsor, or contradicted by stronger evidence", very_low: "case series or inference not supported by the design" };
  const uncertainty = claims.map((c) => ({ claimId: c.id, grade: c.grade, why: `${why[c.grade]}${c.verdict !== "supported" ? `; critic: ${c.verdict}` : ""}` }));
  const ents = new Set(F.flatMap((f) => f.entities));
  const n = { high: claims.filter((c) => c.grade === "high").length, contradicted: contradictions.length };
  const summary = [
    `${claims.length} claims from ${F.length} findings across ${input.counts.papers} retrieved papers, ${input.counts.trials} trials and ${input.counts.cohortRecords.toLocaleString("en-US")} registry records; ${n.high} graded high, ${n.contradicted} contradicted by stronger evidence.`,
    `What holds: the variant damages the transporter and the drug restores heterozygous but not homozygous models; the drug helps overall; the randomized substudy does not show that carriers benefit more.`,
    `What does not: the carrier-advantage association rests on small, mostly industry-funded observational studies and is contradicted by the genotype-stratified trial; the causal progression claim rests on three cases.`,
  ];
  const openQuestions = [
    pending.length ? `${pending.map((t) => t.data.registryId).join(", ")} (recruiting, genotype-stratified) would settle the interaction question if it reports by genotype.` : "A genotype-stratified randomized comparison has not been registered.",
    "Whether homozygous carriers need a different agent: cell models and the registry subgroup both point that way, without a trial.",
    "An independent, non-industry replication of the observational association.",
  ];
  const confidence = +(claims.length ? claims.reduce((s, c) => s + (GRADE_ORDER.indexOf(c.grade) + 1) / 4, 0) / claims.length : 0).toFixed(2);
  return {
    brief: { title: `${variant} and response to ${mech[0] ? nm(mech[0].entities[0]) : "treatment"}: what the evidence supports`, question: input.question, disclaimer: DISCLAIMER, confidence, summary, claims, contradictions, uncertainty, openQuestions, provenance: claims.map((c) => ({ claimId: c.id, evidence: c.evidence })), impact: { papers: input.counts.papers, trials: input.counts.trials, cohortRecords: input.counts.cohortRecords, entities: ents.size, duplicatesRemoved: input.counts.duplicatesRemoved } },
    confidence, assumptions: ["grades follow the study design behind each claim and are lowered by the critic's verdict", "pooled OR is the geometric mean of the reported odds ratios, not a meta-analysis", ...input.warnings.map((w) => `carried warning: ${w}`)],
  };
}

/** The brief as a text document (what "export" produces): disclaimer and provenance are part of it, always. */
export function briefMarkdown(b: ResearchBrief, evidence: Pick<EvidenceItem, "id" | "citation" | "sourceUri">[], approvedBy: string, at: string) {
  const cite = (id: string) => { const e = evidence.find((x) => x.id === id); return e ? `[${id.slice(0, 8)}] ${e.citation} ${e.sourceUri}` : `[${id.slice(0, 8)}]`; };
  const lines = [`# ${b.title}`, "", `> ${b.disclaimer}`, "", `Question: ${b.question}`, "", `Confidence in the body of evidence: ${b.confidence} · reviewed by ${approvedBy} at ${at}`, "", "## Summary", ...b.summary.map((s) => `- ${s}`), "", "## Claims, grades and the critic's verdict"];
  for (const c of b.claims) lines.push(`${c.id} (${c.grade.replace("_", " ")}, **${c.verdict}**): ${c.text} ${c.evidence.map((e) => `[${e.slice(0, 8)}]`).join(" ")}`);
  if (b.contradictions.length) { lines.push("", "## Contradictions"); for (const c of b.contradictions) lines.push(`- ${c.claimId}: ${c.text}`); }
  lines.push("", "## Uncertainty"); for (const u of b.uncertainty) lines.push(`- ${u.claimId}: ${u.grade.replace("_", " ")} — ${u.why}`);
  lines.push("", "## Open questions", ...b.openQuestions.map((q) => `- ${q}`), "", "## Provenance");
  const all = [...new Set(b.provenance.flatMap((p) => p.evidence))];
  for (const id of all) lines.push(`- ${cite(id)}`);
  lines.push("", `_${b.disclaimer}_`, "", "_Synthetic corpus generated by HELIX; no real gene, drug, patient or study is involved._");
  return lines.join("\n");
}

/** When each edge first has evidence, and when a critic verdict starts to apply: the year the contradicting study appeared
 *  (or the first year, when the claim was never supportable). Lets the UI replay how evidence accumulated and flipped a claim. */
export interface EdgeTime { first: number; flip: number | null }
export function edgeYears(edges: Edge[], findings: Finding[], challenges: Challenge[], yearOf: (evidenceId: string) => number | undefined): EdgeTime[] {
  const fById = new Map(findings.map((f) => [f.id, f]));
  const yr = (ids: string[]) => ids.map(yearOf).filter((y): y is number => y !== undefined);
  return edges.map((e) => {
    const first = Math.min(...yr(e.evidence), 9999);
    if (e.state === "supported") return { first, flip: null };
    const mine = findings.filter((f) => f.data.relation === e.relation && f.entities[0] === e.source && f.entities[1] === e.target);
    const by = challenges.filter((c) => mine.some((f) => f.id === c.findingId) && c.verdict !== "supported");
    const against = by.flatMap((c) => c.contradictedBy.flatMap((id) => yr(fById.get(id)?.evidence ?? [])));
    return { first, flip: against.length ? Math.max(...against) : first };
  });
}
