"use client";
// Every fact in the scene as tables and a 2D diagram: claims with grades and verdicts, findings, evidence edges, and the
// evidence items behind them. Also the fallback when WebGL is missing, the GPU context is lost, or the screen is small.
import { selectClaim, selectEntity, useApp } from "../store.ts";
import { gradeText, pct, verdictIcon, words } from "./fmt.ts";
import Diagram2D from "./Diagram2D.tsx";

export default function ListView() {
  const findings = useApp((s) => s.findings);
  const brief = useApp((s) => s.brief);
  const edges = useApp((s) => s.edges);
  const byId = useApp((s) => s.byId);
  const evidence = useApp((s) => s.corpus?.evidence.length ?? 0);
  const webgl = useApp((s) => s.webgl);
  const name = (id: string) => byId.get(id)?.name ?? id.slice(0, 8);
  return (
    <main className="listview" aria-label="List view">
      {webgl !== "ok" ? <div className="banner warn" role="status">{webgl === "lost" ? "The GPU context was lost; every fact is in this diagram and these tables until it is restored." : "WebGL is not available here; every fact is in this diagram and these tables."}</div> : null}
      <Diagram2D />
      {brief ? <div className="table-wrap"><table><caption>Claims, grades and the critic's verdict ({brief.claims.length})</caption><thead><tr><th>Verdict</th><th>Grade</th><th>Claim</th><th className="num">Evidence</th></tr></thead>
        <tbody>{brief.claims.map((c) => <tr key={c.id}><td>{verdictIcon[c.verdict]} {c.verdict}</td><td>{gradeText(c.grade)}</td><td style={{ whiteSpace: "normal" }}><button className="link" onClick={() => selectClaim(c.id)}>{c.text}</button></td><td className="num">{c.evidence.length}</td></tr>)}</tbody></table></div> : null}
      <div className="table-wrap"><table><caption>Findings ({findings.length} from {new Set(findings.flatMap((f) => f.evidence)).size} evidence items; corpus {evidence})</caption><thead><tr><th>Confidence</th><th>Type</th><th>Summary</th><th className="num">Evidence</th></tr></thead>
        <tbody>{findings.map((f) => <tr key={f.id}><td className="num">{pct(f.confidence)}</td><td><button className="link" onClick={() => selectClaim(f.id)}>{words(f.type)}</button></td><td style={{ whiteSpace: "normal" }}>{f.summary}</td><td className="num">{f.evidence.length}</td></tr>)}</tbody></table></div>
      <div className="table-wrap"><table><caption>Evidence graph edges ({edges.length})</caption><thead><tr><th>Source</th><th>Relation</th><th>Target</th><th>State</th><th className="num">Confidence</th><th className="num">Items</th></tr></thead>
        <tbody>{edges.map((e, i) => <tr key={i}><td><button className="link" onClick={() => selectEntity(e.source)}>{name(e.source)}</button></td><td>{words(e.relation)}</td><td><button className="link" onClick={() => selectEntity(e.target)}>{name(e.target)}</button></td><td>{verdictIcon[e.state === "supported" ? "supported" : e.state === "weak" ? "weak" : "contradicted"]} {e.state}</td><td className="num">{pct(e.confidence)}</td><td className="num">{new Set(e.evidence).size}</td></tr>)}</tbody></table></div>
    </main>
  );
}
