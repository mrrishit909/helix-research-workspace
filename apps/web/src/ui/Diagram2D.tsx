"use client";
// The 2D diagram: the same evidence graph as the scene (entities on four layers, edges coloured by the critic's verdict at the
// timeline's year), as SVG. Used when WebGL is unavailable, on small screens, in the list view and under reduced motion.
import { useMemo } from "react";
import { selectEntity, useApp } from "../store.ts";
import { LAYERS } from "../journey.ts";

const STATE = { supported: "#5ef2c2", weak: "#ffb454", contradicted: "#ff6b5a" } as const;

export function HelixGlyph() {
  const pts = Array.from({ length: 28 }, (_, i) => { const y = 6 + i * 4.2, x = 40 + 22 * Math.sin(i * 0.55); return { y, x, x2: 80 - (x - 40) + 0 }; });
  return (
    <svg viewBox="0 0 120 124" role="img" aria-label="DNA double helix (static diagram)" className="helix-glyph">
      {pts.map((p, i) => <line key={i} x1={p.x} x2={120 - p.x} y1={p.y} y2={p.y} stroke={i >= 12 && i <= 19 ? (i === 16 ? "#ff6b5a" : "#5ef2c2") : "#2a3a52"} strokeWidth={i === 16 ? 2.5 : 1} />)}
      <polyline fill="none" stroke="#7fb2ff" strokeWidth={1.8} points={pts.map((p) => `${p.x},${p.y}`).join(" ")} />
      <polyline fill="none" stroke="#8da2c0" strokeWidth={1.8} points={pts.map((p) => `${120 - p.x},${p.y}`).join(" ")} />
    </svg>
  );
}

export default function Diagram2D() {
  const corpus = useApp((s) => s.corpus);
  const edges = useApp((s) => s.edges);
  const times = useApp((s) => s.edgeTimes);
  const year = useApp((s) => s.year);
  const sel = useApp((s) => s.selectedEntity);
  const byId = useApp((s) => s.byId);
  const ents = useMemo(() => {
    const ids = new Set(edges.flatMap((e) => [e.source, e.target]));
    if (!ids.size) for (const id of corpus?.question.concepts ?? []) ids.add(id);
    const rows: string[][] = [[], [], [], []];
    for (const id of ids) { const e = byId.get(id); if (e) rows[e.layer].push(id); }
    return rows;
  }, [edges, corpus, byId]);
  const P = new Map<string, [number, number]>();
  ents.forEach((row, li) => row.forEach((id, i) => P.set(id, [60 + ((i + 0.5) / row.length) * 880, 40 + li * 62])));
  return (
    <section className="diagram2d" aria-label="Evidence graph diagram">
      <div className="d2-head"><HelixGlyph /><p className="small muted">Evidence graph at {year}. Teal edges are supported, amber weak, red contradicted by stronger evidence. Select an entity to keep it as you switch between literature, cohort and pathway views.</p></div>
      <svg viewBox="0 0 1000 270" role="img" aria-label="Evidence graph by layer">
        {LAYERS.slice(1).map((l, i) => <g key={l}><line x1={20} x2={980} y1={40 + i * 62 + 22} y2={40 + i * 62 + 22} stroke="#13213a" /><text x={22} y={40 + i * 62 - 12} fontSize={11} fill="#9aa6b8" fontFamily="monospace">{l.toLowerCase()}</text></g>)}
        {edges.map((e, i) => { const A = P.get(e.source), B = P.get(e.target), t = times[i]; if (!A || !B || !t || year < t.first) return null; const st = t.flip !== null && year >= t.flip ? e.state : "supported"; return <line key={i} x1={A[0]} y1={A[1]} x2={B[0]} y2={B[1]} stroke={STATE[st]} strokeWidth={st === "supported" ? 1.5 : 2.5} strokeDasharray={st === "weak" ? "5 4" : ""} opacity={0.85}><title>{`${byId.get(e.source)?.name} ${e.relation.replace(/_/g, " ")} ${byId.get(e.target)?.name}: ${st}`}</title></line>; })}
        {[...P.entries()].map(([id, [x, y]]) => <g key={id} role="button" tabIndex={0} aria-label={`Select ${byId.get(id)?.name}`} onClick={() => selectEntity(id)} onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); selectEntity(id); } }} style={{ cursor: "pointer" }}>
          <circle cx={x} cy={y} r={id === sel ? 9 : 6} fill={id === sel ? "#fff" : "#0d1320"} stroke={id === sel ? "#5ef2c2" : "#7fb2ff"} strokeWidth={2} />
          <text x={x} y={y + 20} fontSize={9.5} textAnchor="middle" fill="#cfd7e3">{(byId.get(id)?.name ?? "").replace(" (synthetic)", "").slice(0, 22)}</text>
        </g>)}
      </svg>
    </section>
  );
}
