"use client";
// The literature and cohort workspaces. The selected biological concept carries across them and the pathway view: the lists
// filter to it, the heading names it, and the URL keeps it.
import { useMemo } from "react";
import { selectClaim, selectEntity, selectEvidence, useApp } from "../store.ts";
import { n, pct, words } from "./fmt.ts";

export function ConceptChip() {
  const ent = useApp((s) => (s.selectedEntity ? s.byId.get(s.selectedEntity) : null));
  if (!ent) return <p className="small muted">No concept selected: showing everything. Select an entity in the graph or a chip to focus.</p>;
  return <p className="concept-chip"><span className="sw" /> Concept: <b>{ent.name}</b> <i>{ent.type}</i> <button className="ghost small" onClick={() => selectEntity(null)} aria-label="Clear the selected concept">clear</button></p>;
}

export function LiteratureView() {
  const evidence = useApp((s) => s.corpus?.evidence ?? []);
  const findings = useApp((s) => s.findings);
  const sel = useApp((s) => s.selectedEntity);
  const byId = useApp((s) => s.byId);
  const concepts = useApp((s) => s.corpus?.question.concepts ?? []);
  const cited = useMemo(() => new Set(findings.flatMap((f) => f.evidence)), [findings]);
  const rows = useMemo(() => {
    const key = sel ? [sel] : concepts.length ? concepts : [];
    return evidence.filter((e) => e.type === "paper" && (cited.has(e.id) || key.some((k) => e.entities.includes(k)))).filter((e) => !sel || e.entities.includes(sel) || cited.has(e.id) && e.claims.some((c) => c.subject === sel || c.object === sel)).sort((a, b) => b.year - a.year).slice(0, 60);
  }, [evidence, cited, sel, concepts]);
  return (
    <section className="workspace" aria-label="Literature view">
      <h2>Literature <i>{rows.length} papers{sel ? ` naming ${byId.get(sel)?.name}` : " on the question"}; ✓ = cited by a finding</i></h2>
      <ConceptChip />
      <div className="table-wrap"><table><thead><tr><th></th><th>Year</th><th>Design</th><th className="num">n</th><th>Funding</th><th>Title</th></tr></thead>
        <tbody>{rows.map((e) => <tr key={e.id}><td>{cited.has(e.id) ? "✓" : ""}</td><td>{e.year}</td><td>{e.studyType}</td><td className="num">{e.n ?? "–"}</td><td>{e.funding}</td><td style={{ whiteSpace: "normal" }}><button className="link" onClick={() => selectEvidence(e.id)}>{e.title}</button>{e.metadata.preprintOf ? <span className="muted"> · preprint</span> : null}</td></tr>)}</tbody></table></div>
      {!rows.length ? <p className="empty">No papers match this concept yet.</p> : null}
    </section>
  );
}

function Bars({ rows }: { rows: { label: string; a: number; b: number }[] }) {
  return (
    <div className="bars" role="img" aria-label={rows.map((r) => `${r.label}: ${pct(r.a / Math.max(1, r.a + r.b))} responded`).join("; ")}>
      {rows.map((r) => { const f = r.a / Math.max(1, r.a + r.b); return <div key={r.label} className="bar-row"><span className="bar-l">{r.label}</span><span className="bar-t"><span className="bar-f" style={{ width: `${f * 100}%` }} /></span><span className="bar-v">{pct(f)} <i>of {n(r.a + r.b)}</i></span></div>; })}
    </div>
  );
}

export function CohortView() {
  const findings = useApp((s) => s.findings);
  const sel = useApp((s) => s.selectedEntity);
  const byId = useApp((s) => s.byId);
  const get = (id: string) => findings.find((f) => f.id === id);
  const tx = get("cohort-treatment"), ca = get("cohort-carriers"), ho = get("cohort-homozygous");
  const t = (f: typeof tx, key?: string) => (key ? (f?.data[key] as { table: { a: number; b: number; c: number; d: number }; or: number; ci: [number, number] } | undefined) : (f?.data as unknown as { table: { a: number; b: number; c: number; d: number }; or: number; ci: [number, number] } | undefined));
  const T = t(tx), CT = t(ca, "treated"), CU = t(ca, "untreated"), H = t(ho);
  const focus = sel ? byId.get(sel) : null;
  return (
    <section className="workspace" aria-label="Cohort view">
      <h2>Cohort <i>de-identified registry, statistics computed by code</i></h2>
      <ConceptChip />
      {!tx ? <p className="empty">The cohort agent has not returned. Research the question: it aggregates the registry into 18 cells and computes odds ratios and exact tests; the model never sees a record.</p> : (
        <>
          {focus && !["variant", "compound", "disease", "phenotype", "cohort"].includes(focus.type) ? <p className="small muted">The cohort has no data on {focus.name}; showing the registry for the question's variant and drug.</p> : null}
          <h3>Response to treatment</h3>
          {T ? <Bars rows={[{ label: "treated", a: T.table.a, b: T.table.b }, { label: "untreated", a: T.table.c, b: T.table.d }]} /> : null}
          <p className="small">{tx.summary}</p>
          <h3>Does carrying p.R412Q change the response?</h3>
          {CT && CU ? <Bars rows={[{ label: "treated carriers", a: CT.table.a, b: CT.table.b }, { label: "treated non-carriers", a: CT.table.c, b: CT.table.d }, { label: "untreated carriers", a: CU.table.a, b: CU.table.b }, { label: "untreated non-carriers", a: CU.table.c, b: CU.table.d }]} /> : null}
          <p className="small">{ca?.summary}</p>
          <h3>Homozygous carriers, treated</h3>
          {H ? <Bars rows={[{ label: "homozygous", a: H.table.a, b: H.table.b }, { label: "non-carriers", a: H.table.c, b: H.table.d }]} /> : null}
          <p className="small">{ho?.summary}{ho?.data.method === "fisher_exact" ? <span className="muted"> (escalated: the cheap tier's Wald interval was unreliable on {String(ho.data.n)} records, so the exact test ran on the 2×2 table only)</span> : null}</p>
          <p className="small"><button className="link" onClick={() => selectClaim(tx.id)}>Open the cohort findings as evidence</button> · {words("registry records are age-banded and carry no identifiers")}</p>
        </>
      )}
    </section>
  );
}
