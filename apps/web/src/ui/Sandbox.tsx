"use client";
// The workspace chrome: top bar with failure lab and the research-only notice, the question bar, workflow stage bar, claims
// and findings panel (left), inspector with source evidence (right), and the evidence timeline (bottom).
import { Fragment, useMemo, useState } from "react";
import { DISCLAIMER } from "@helix/domain";
import { AGENT_ORDER, DEFAULT_QUESTION, agentOf, get, jump, loadCorpus, provider, runResearch, selectClaim, selectEntity, selectEvidence, send, set, setFault, setStress, setWorkspace, useApp } from "../store.ts";
import { LAYERS, WORKSPACES } from "../journey.ts";
import { AGENT_LABEL, gradeIcon, gradeText, n, pct, tier, usd, verdictIcon, words } from "./fmt.ts";

export function TopBar() {
  const feed = useApp((s) => s.feed);
  const stage = useApp((s) => s.stage);
  const panel = useApp((s) => s.panel);
  const listView = useApp((s) => s.listView);
  const reduced = useApp((s) => s.reduced);
  const paused = useApp((s) => s.motionPaused);
  const hud = useApp((s) => s.hud);
  const stress = useApp((s) => s.stress);
  const [menu, setMenu] = useState(false);
  const busy = stage !== "idle" && stage !== "done";
  const feedText = { ok: "evidence store ok", down: "evidence store down", retrying: `retrying in ${Math.round(feed.waitMs / 1000)} s`, recovered: "evidence store recovered" }[feed.status];
  return (
    <header className="topbar">
      <span className="brand"><b>HELIX</b> <small>{provider.kind === "api" ? "API mode" : "sandbox"}</small></span>
      <span className="pill ro-pill" title={DISCLAIMER}>research only · no diagnosis or treatment</span>
      <span className={`pill feed-${feed.status}`} role="status">{feedText}</span>
      <nav aria-label="Views">
        <button aria-pressed={panel === "agents"} onClick={() => set({ panel: panel === "agents" ? null : "agents" })}>Agent map</button>
        <button aria-pressed={panel === "costs"} onClick={() => set({ panel: panel === "costs" ? null : "costs" })}>Costs</button>
        <button aria-pressed={listView} onClick={() => set({ listView: !listView, panel: null })}>2D / list view</button>
        <button aria-pressed={reduced} onClick={() => set({ reduced: !reduced })}>Reduced motion</button>
        <button aria-pressed={paused} onClick={() => set({ motionPaused: !paused, playing: false })}>{paused ? "Resume motion" : "Pause motion"}</button>
        <button aria-pressed={hud} onClick={() => set({ hud: !hud })}>Telemetry</button>
        <span className="menu">
          <button aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>Failure lab ▾</button>
          {menu ? (
            <div className="menu-pop" role="menu">
              <button role="menuitem" onClick={() => { setMenu(false); provider.feedDown = true; loadCorpus(); }}>Cut the evidence store</button>
              <button role="menuitem" onClick={() => { setMenu(false); provider.feedDown = false; loadCorpus(); }}>Restore the evidence store</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("rate-limit-storm"); }}>Arm a 429 storm on haiku and sonnet</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("critic-outage"); }}>Arm a critic provider outage</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault("opus-timeout"); }}>Arm one opus timeout</button>
              <button role="menuitem" onClick={() => { setMenu(false); setFault(null); }}>Disarm faults</button>
              <button role="menuitem" onClick={() => { setMenu(false); setStress(!stress); }}>{stress ? "Stress test off" : "Stress test: 50,000-node graph"}</button>
            </div>
          ) : null}
        </span>
        <button onClick={() => set({ help: true })} aria-label="Keyboard help">?</button>
      </nav>
      <span className="sr-only">{busy ? "Research in progress" : ""}</span>
    </header>
  );
}

export function QuestionBar() {
  const q = useApp((s) => s.question);
  const stage = useApp((s) => s.stage);
  const fallback = useApp((s) => s.fallback);
  const ws = useApp((s) => s.workspace);
  const panel = useApp((s) => s.panel);
  const listView = useApp((s) => s.listView);
  const faults = useApp((s) => s.faults);
  const busy = stage !== "idle" && stage !== "done";
  const fdesc = faults.map((f) => `${f.code}${f.model ? ` on ${f.model}` : ""}${f.agent ? ` for ${f.agent}` : ""}`);
  return (
    <form className="qbar" aria-label="Research question" onSubmit={(e) => { e.preventDefault(); runResearch(); }}>
      <span role="group" aria-label="Workspace" className="seg">{WORKSPACES.map((w) => <button type="button" key={w} aria-pressed={ws === w && !panel && !listView} onClick={() => setWorkspace(w)}>{w[0].toUpperCase() + w.slice(1)}</button>)}</span>
      <label className="sr-only" htmlFor="question">Research question</label>
      <input id="question" value={q} maxLength={300} onChange={(e) => set({ question: e.target.value })} placeholder="Ask a research question…" disabled={busy} />
      <button className="primary" type="submit" disabled={busy || q.trim().length < 8}>{busy ? "Researching…" : stage === "done" ? "Research again" : "Research"}</button>
      {q !== DEFAULT_QUESTION && !busy ? <button type="button" className="ghost" onClick={() => set({ question: DEFAULT_QUESTION })}>Reset to the demo question</button> : null}
      {faults.length ? <span className="pill warn-pill" title={fdesc.join(", ")}>fault armed: {fdesc[0]}{fdesc.length > 1 ? ` +${fdesc.length - 1}` : ""}</span> : null}
      {fallback.length && stage === "done" ? <span className="small muted">The question did not name a {fallback.join(", ")}: the demo's was used.</span> : null}
    </form>
  );
}

export function Banner() {
  const feed = useApp((s) => s.feed);
  const webgl = useApp((s) => s.webgl);
  const runError = useApp((s) => s.runError);
  if (runError) return <div className="banner warn" role="alert">Research failed: {runError}. <button onClick={() => runResearch()}>Retry</button></div>;
  if (feed.status === "retrying") return <div className="banner warn" role="alert">Evidence store unavailable ({feed.message}). Retry {feed.attempt} in {Math.round(feed.waitMs / 1000)} s. The last good corpus stays usable.</div>;
  if (feed.status === "down") return <div className="banner warn" role="alert">Evidence store is down. Showing the last good corpus. <button onClick={() => loadCorpus()}>Retry now</button></div>;
  if (feed.status === "recovered") return <div className="banner ok" role="status">Evidence store recovered. <button onClick={() => set((s) => ({ feed: { ...s.feed, status: "ok" } }))}>Dismiss</button></div>;
  if (webgl === "lost") return <div className="banner warn" role="alert">The GPU context was lost; the 2D diagram and tables carry every fact until it is restored.</div>;
  return null;
}

export function StageBar() {
  const stage = useApp((s) => s.stage);
  const log = useApp((s) => s.stageLog);
  const agents = useApp((s) => s.agents);
  const result = useApp((s) => s.result);
  const stages = ["retrieve", "agents", "graph", "critic", "synthesize", "done"] as const;
  const at = stages.indexOf(stage as (typeof stages)[number]);
  if (stage === "idle") return null;
  const last = log.at(-1);
  const running = AGENT_ORDER.filter((a) => ["running", "retrying", "escalated"].includes(agents[a]?.status));
  return (
    <div className="stagebar" role="status" aria-live="polite" aria-label="Workflow progress">
      <ol>{stages.map((s, i) => <li key={s} className={i < at ? "past" : i === at ? "now" : ""}>{s}</li>)}</ol>
      <p className="small">{stage === "done" && result ? `${result.status} in ${(result.ms / 1000).toFixed(1)} s · ${result.findings.length} findings · ${usd(result.invocations.reduce((a, i) => a + i.estimated_cost_usd, 0))}` : running.length ? running.map((a) => `${AGENT_LABEL[a]} (${tier[agents[a].model]}${agents[a].status === "retrying" ? ", retry" : agents[a].status === "escalated" ? ", escalated" : ""})`).join(" · ") : last?.message ?? ""}</p>
    </div>
  );
}

export function ClaimsPanel() {
  const brief = useApp((s) => s.brief);
  const findings = useApp((s) => s.findings);
  const sel = useApp((s) => s.selectedClaim);
  const stage = useApp((s) => s.stage);
  const corpus = useApp((s) => s.corpus);
  const [filter, setFilter] = useState<string>("all");
  const agents = ["all", "literature", "trial", "cohort", "genomics", "drug evidence"];
  const groups = useMemo(() => { const g: Record<string, typeof findings> = {}; for (const f of findings) (g[AGENT_LABEL[agentOf(f)] ?? "other"] ??= []).push(f); return g; }, [findings]);
  const items = corpus?.evidence.length ?? 0;
  return (
    <aside className="panel left" aria-label="Claims and findings">
      <h2>Claims <i>{brief ? `${brief.claims.length} with grades` : stage === "idle" ? `${n(items)} evidence items waiting` : "agents are working"}</i></h2>
      {brief ? <ol className="claimlist">{brief.claims.map((c) => (
        <li key={c.id}><button className={`cj-row ${sel === c.id ? "active" : ""} v-${c.verdict}`} aria-current={sel === c.id} onClick={() => selectClaim(c.id)}>
          <span className="who"><span className="verdict" title={c.verdict}>{verdictIcon[c.verdict]}</span> {words(c.kind)} <i>· {gradeText(c.grade)} <span aria-hidden="true">{gradeIcon[c.grade]}</span></i></span>
          <span className="meta">{c.verdict} · {c.evidence.length} evidence items</span>
        </button></li>))}</ol> : <p className="empty">{stage === "idle" ? "Enter a research question and press Research. A cheap agent retrieves and deduplicates papers, another structures trials; cohort, genomics and drug-evidence agents work their own slices in parallel; the strongest model only reads their findings." : "Findings appear as each agent returns; claims are written once the critic has looked at them."}</p>}
      <h2>Findings <i>{findings.length ? `${findings.length} from ${new Set(findings.flatMap((f) => f.evidence)).size} evidence items` : ""}</i></h2>
      <div className="chips" role="group" aria-label="Filter by agent">{agents.map((k) => <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{k}</button>)}</div>
      <ul className="cj-list">
        {Object.entries(groups).filter(([k]) => filter === "all" || k === filter).flatMap(([k, fs]) => fs.filter((f) => f.type !== "context").map((f) => (
          <li key={f.id}><button className={`cj-row ${sel === f.id ? "active" : ""}`} aria-current={sel === f.id} onClick={() => selectClaim(f.id)}>
            <span className="who"><span className={`risk conf-${f.confidence >= 0.8 ? "high" : f.confidence >= 0.6 ? "medium" : "low"}`}>{pct(f.confidence)}</span> {words(f.type)} <i>· {k}</i></span>
            <span className="meta">{f.evidence.length} evidence</span>
          </button></li>)))}
      </ul>
    </aside>
  );
}

function EvidenceDetail({ id }: { id: string }) {
  const e = useApp((s) => s.evidenceById.get(id));
  const byId = useApp((s) => s.byId);
  const brief = useApp((s) => s.brief);
  if (!e) return null;
  const usedBy = brief?.claims.filter((c) => c.evidence.includes(id)) ?? [];
  return (
    <section aria-label="Source evidence">
      <p className="risk big">{e.type}{e.studyType ? ` · ${words(e.studyType)}` : ""} · {e.year}</p>
      <p><b>{e.title ?? e.citation}</b></p>
      <dl className="kv">
        <dt>Citation</dt><dd>{e.citation}</dd>
        <dt>Source</dt><dd><a href={e.sourceUri} target="_blank" rel="noreferrer">{e.sourceUri}</a> <span className="muted">(synthetic address)</span></dd>
        {e.n ? <><dt>Sample</dt><dd>n = {n(e.n)}</dd></> : null}
        {e.funding ? <><dt>Funding</dt><dd>{e.funding}</dd></> : null}
        {e.metadata.preprintOf ? <><dt>Duplicate</dt><dd>preprint of a published paper; the literature agent counts one</dd></> : null}
      </dl>
      {e.abstract ? <><h3>Abstract (untrusted text, shown as data)</h3><p className="small abstract">{e.abstract}</p></> : null}
      <h3>Claims extracted ({e.claims.length})</h3>
      <ul className="mini">{e.claims.map((c, i) => <li key={i}><button onClick={() => selectEntity(c.subject)}>{byId.get(c.subject)?.name} <b>{words(c.relation)}</b> {byId.get(c.object)?.name}: {c.direction === "none" ? "no effect" : c.direction}{c.effect !== undefined ? ` (${c.effect}${c.ci ? `, CI ${c.ci[0]}–${c.ci[1]}` : ""})` : ""}</button></li>)}</ul>
      {usedBy.length ? <><h3>Cited by</h3><ul className="mini">{usedBy.map((c) => <li key={c.id}><button onClick={() => selectClaim(c.id)}>{c.id} · {words(c.kind)} · {c.verdict}</button></li>)}</ul></> : null}
    </section>
  );
}

function SourceList({ ids, title }: { ids: string[]; title: string }) {
  const evidenceById = useApp((s) => s.evidenceById);
  const selected = useApp((s) => s.selectedEvidence);
  const items = ids.map((i) => evidenceById.get(i)).filter((e): e is NonNullable<typeof e> => !!e).sort((a, b) => a.year - b.year);
  return (
    <>
      <h3>{title} ({items.length})</h3>
      <ul className="mini sources">{items.map((e) => <li key={e.id}><button aria-current={selected === e.id} onClick={() => selectEvidence(e.id)}>{e.year} · {e.type === "paper" ? words(e.studyType ?? "paper") : e.type}{e.n ? ` · n ${n(e.n)}` : ""}{e.funding === "industry" ? " · industry" : ""} — {(e.title ?? e.citation).slice(0, 70)}</button></li>)}</ul>
    </>
  );
}

function ClaimDetail({ id }: { id: string }) {
  const brief = useApp((s) => s.brief);
  const findings = useApp((s) => s.findings);
  const challenges = useApp((s) => s.challenges);
  const agents = useApp((s) => s.agents);
  const byId = useApp((s) => s.byId);
  const claim = brief?.claims.find((c) => c.id === id);
  const f = claim ? null : findings.find((x) => x.id === id);
  if (!claim && !f) return null;
  const fs = claim ? claim.findingIds.map((i) => findings.find((x) => x.id === i)).filter((x): x is NonNullable<typeof x> => !!x) : [f!];
  const ch = challenges.filter((c) => fs.some((x) => x.id === c.findingId) && c.verdict !== "supported");
  const againstIds = [...new Set(ch.flatMap((c) => c.contradictedBy))];
  const againstEv = againstIds.flatMap((i) => findings.find((x) => x.id === i)?.evidence ?? []);
  const ev = claim ? claim.evidence : f!.evidence;
  const agent = f ? agentOf(f) : null, inv = agent ? agents[agent]?.invocation : null;
  const ents = [...new Set(fs.flatMap((x) => x.entities))];
  return (
    <section aria-label={claim ? "Claim" : "Finding"}>
      {claim ? <>
        <p className="risk big"><span className={`verdict v-${claim.verdict}`}>{verdictIcon[claim.verdict]}</span> {words(claim.kind)} · {claim.verdict} · grade {gradeText(claim.grade)} {gradeIcon[claim.grade]}</p>
        <p>{claim.text}</p>
        <p className="small muted">Every claim carries at least one evidence item. This one rests on {claim.evidence.length}, produced by {fs.length} finding{fs.length > 1 ? "s" : ""}.</p>
      </> : <>
        <p className="risk big">{words(f!.type)} · confidence {pct(f!.confidence)}</p>
        <p>{f!.summary}</p>
        <dl className="kv"><dt>Agent</dt><dd>{agent} on <b>{agents[agent!]?.model}</b>{agents[agent!]?.escalatedFrom ? ` (escalated from ${agents[agent!].escalatedFrom})` : ""}</dd>
          {inv ? <><dt>Call</dt><dd>{n(inv.input_tokens)} in / {n(inv.output_tokens)} out tokens · {usd(inv.estimated_cost_usd)} · {inv.latency_ms} ms</dd></> : null}</dl>
      </>}
      {ch.length ? <div className="challenge" role="note"><b>Critic:</b> {ch[0].verdict} — {ch[0].reason}.{ch.length > 1 ? ` The same applies to ${ch.length - 1} other finding${ch.length > 2 ? "s" : ""} behind this claim.` : ""} <b>Requested:</b> {ch[0].request}.</div> : null}
      {againstEv.length ? <SourceList ids={againstEv} title="Contradicting evidence" /> : null}
      <SourceList ids={ev} title="Source evidence" />
      <dl className="kv"><dt>Concepts</dt><dd>{ents.slice(0, 8).map((e) => <button key={e} className="link" onClick={() => selectEntity(e)}>{byId.get(e)?.name ?? e.slice(0, 8)}</button>)}</dd></dl>
      {claim ? <details><summary>Findings behind this claim ({fs.length})</summary><ul className="mini">{fs.map((x) => <li key={x.id}><button onClick={() => selectClaim(x.id)}>{pct(x.confidence)} {words(x.type)}</button></li>)}</ul></details> : null}
      {f && Object.keys(f.data).length ? <details><summary>Structured output</summary><pre className="small">{JSON.stringify(f.data, null, 1)}</pre></details> : null}
    </section>
  );
}

function EntityCard({ id }: { id: string }) {
  const e = useApp((s) => s.byId.get(id));
  const all = useApp((s) => s.findings);
  const evidence = useApp((s) => s.corpus?.evidence ?? []);
  if (!e) return null;
  const findings = all.filter((f) => f.entities.includes(id));
  const mentions = evidence.filter((x) => x.entities.includes(id)).length;
  return (
    <section aria-label="Concept">
      <p className="risk big">{e.name}</p>
      <dl className="kv"><dt>Type</dt><dd>{e.type} · layer {LAYERS[e.layer + 1].toLowerCase()}</dd>{Object.entries(e.attrs).map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{String(v)}</dd></Fragment>)}<dt>Evidence</dt><dd>{n(mentions)} items mention it</dd></dl>
      <h3>Findings naming it ({findings.length})</h3>
      <ul className="mini">{findings.filter((f) => f.type !== "context").map((f) => <li key={f.id}><button onClick={() => selectClaim(f.id)}>{pct(f.confidence)} {words(f.type)}</button></li>)}</ul>
    </section>
  );
}

function BriefPanel() {
  const brief = useApp((s) => s.brief);
  const result = useApp((s) => s.result);
  const approval = useApp((s) => s.approval);
  const view = useApp((s) => s.view);
  if (!brief) return null;
  const bad = brief.claims.filter((c) => c.verdict !== "supported").length;
  return (
    <section aria-label="Research brief">
      <h2>{brief.title}</h2>
      <p className="disclaimer" role="note">{brief.disclaimer}</p>
      <p className="small muted">Confidence in the body of evidence {pct(brief.confidence)} · {result?.status === "partial" ? "partial run: an agent failed; this used what returned" : `${brief.claims.length} claims, ${bad} flagged`}</p>
      {brief.summary.map((s, i) => <p key={i}>{s}</p>)}
      <h3>Uncertainty by claim</h3>
      <ul className="mini">{brief.uncertainty.map((u) => <li key={u.claimId}><button onClick={() => selectClaim(u.claimId)}>{u.claimId} · {gradeText(u.grade)} <span aria-hidden="true">{gradeIcon[u.grade]}</span> — {u.why}</button></li>)}</ul>
      {brief.contradictions.length ? <><h3>Contradictions</h3><ul className="mini">{brief.contradictions.map((c) => <li key={c.claimId}><button onClick={() => selectClaim(c.claimId)}>{c.claimId}: {c.text.slice(0, 180)}</button></li>)}</ul></> : null}
      <h3>Open questions</h3>
      <ul className="rem">{brief.openQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
      <div className="row">
        {approval ? <p className="ok-text" role="status">Reviewed by {approval.approvedBy} at {approval.at.slice(0, 19).replace("T", " ")} UTC ({approval.mode}). <a download="research-brief.md" href={`data:text/markdown;charset=utf-8,${encodeURIComponent(approval.briefMarkdown)}`}>Download the citation-backed brief</a></p>
          : <button className="primary" onClick={() => set({ approveOpen: true })} disabled={view === "researching"}>Review and export{bad ? ` (${bad} flagged)` : ""}</button>}
      </div>
    </section>
  );
}

export function Inspector() {
  const ev = useApp((s) => s.selectedEvidence);
  const claim = useApp((s) => s.selectedClaim);
  const ent = useApp((s) => s.selectedEntity);
  const layer = useApp((s) => s.layer);
  return (
    <aside className="panel right" aria-label="Inspector">
      <div className="chips" role="group" aria-label="Camera layer">{LAYERS.map((l, i) => <button key={l} className="chip" aria-pressed={(layer ?? 0) === i} onClick={() => set({ layer: i === 0 ? null : i })}>{l}</button>)}</div>
      {ev ? <><button className="ghost small" onClick={() => selectEvidence(null)}>← {claim ? "back to the claim" : "back"}</button><EvidenceDetail id={ev} /></>
        : claim ? <><button className="ghost small" onClick={() => selectClaim(null)}>← brief</button><ClaimDetail id={claim} /></>
        : ent ? <><button className="ghost small" onClick={() => selectEntity(null)}>← back</button><EntityCard id={ent} /></>
        : <><BriefPanel /><EmptyInspector /></>}
    </aside>
  );
}
function EmptyInspector() {
  const brief = useApp((s) => s.brief);
  if (brief) return null;
  return <p className="empty">Select a claim to open its source evidence, or a concept in the graph. After a run, the research brief with its uncertainty and contradictions appears here. Nothing in this workspace diagnoses or recommends treatment.</p>;
}

export function Timeline() {
  const y = useApp((s) => s.years);
  const year = useApp((s) => s.year);
  const playing = useApp((s) => s.playing);
  const speed = useApp((s) => s.speed);
  const edges = useApp((s) => s.edges);
  const times = useApp((s) => s.edgeTimes);
  const corpus = useApp((s) => s.corpus);
  const reduced = useApp((s) => s.reduced);
  const span = Math.max(1, y.max - y.min);
  const x = (t: number) => ((t - y.min) / span) * 1000;
  const hist = useMemo(() => { const h = new Array(y.max - y.min + 1).fill(0); for (const e of corpus?.evidence ?? []) h[Math.max(0, Math.min(h.length - 1, e.year - y.min))]++; const m = Math.max(1, ...h); return h.map((v) => v / m); }, [corpus, y.min, y.max]);
  if (!y.max) return null;
  const flips = times.filter((t) => t.flip !== null && t.flip > t.first).map((t) => t.flip as number);
  const lit = times.filter((t) => year >= t.first).length;
  return (
    <div className="timeline" aria-label="Evidence timeline">
      <div className="transport">
        <button onClick={() => set({ playing: !playing, motionPaused: false })} disabled={reduced || !edges.length}>{playing ? "Pause" : "Play"}</button>
        <label className="small">Speed <select aria-label="Speed" value={speed} onChange={(e) => set({ speed: +e.target.value })}>{[1, 2.5, 5].map((v) => <option key={v} value={v}>{v} yr/s</option>)}</select></label>
        <button onClick={() => jump(y.min)}>First evidence</button>
        <button onClick={() => jump(y.max)}>Latest</button>
        <span className="small muted">{edges.length ? `${lit} of ${edges.length} relations have evidence by ${Math.round(year)}${flips.length ? `; the critic's verdict applies from ${Math.min(...flips)}` : ""}` : reduced ? "the timeline is a scrubber under reduced motion" : "research the question to replay how the evidence accumulated"}</span>
        <span className="clock">{Math.round(year)}</span>
      </div>
      <div className="track">
        <svg viewBox="0 0 1000 36" preserveAspectRatio="none" aria-hidden="true">
          {hist.map((v, i) => <rect key={i} className="hist" x={(i * 1000) / hist.length} y={36 - v * 34} width={1000 / hist.length - 2} height={v * 34} />)}
          {times.map((t, i) => <line key={i} className={`tick ${year >= t.first ? "lit" : ""}`} x1={x(t.first)} x2={x(t.first)} y1={2} y2={36} />)}
          {flips.map((f, i) => <line key={`f${i}`} className="flip" x1={x(f)} x2={x(f)} y1={0} y2={36} />)}
          <line className="cursor" x1={x(year)} x2={x(year)} y1={0} y2={36} />
        </svg>
        <input type="range" aria-label="Evidence year" min={y.min} max={y.max} step={1} value={Math.round(year)} onChange={(e) => { set({ playing: false }); jump(+e.target.value); }} />
        <div className="hours">{Array.from({ length: 5 }, (_, i) => y.min + Math.round((i * span) / 4)).map((v, i) => <span key={v} style={{ left: `${(i / 4) * 100}%` }}>{v}</span>)}</div>
      </div>
    </div>
  );
}
