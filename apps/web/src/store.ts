// Application state (the source of truth). The scene reads from here; nothing in the scene writes business state except
// through these actions.
import { useSyncExternalStore } from "react";
import { buildGraph, edgeYears, type Challenge, type Corpus, type Edge, type EdgeTime, type Entity, type EvidenceItem, type ResearchBrief, type ResearchResult, type WorkflowProgress } from "@helix/domain";
import type { Fault, Finding, Invocation, RuntimeEvent } from "@helix/agents";
import { next, type JourneyEvent, type View, type Workspace } from "./journey.ts";
import { makeProvider, withRetry, type Approval, type DataProvider } from "./provider.ts";

export interface AgentState { name: string; model: "haiku" | "sonnet" | "opus"; status: "idle" | "running" | "retrying" | "escalated" | "done" | "failed" | "cache"; attempt: number; message?: string; invocation?: Invocation; escalatedFrom?: "haiku" | "sonnet" | "opus" }
export type Stage = WorkflowProgress["stage"] | "idle";

export interface AppState {
  view: View;
  corpus: Corpus | null;
  byId: Map<string, Entity>;
  evidenceById: Map<string, EvidenceItem>;
  load: { status: "idle" | "loading" | "ready" | "error"; message?: string; workerMs?: number };
  feed: { status: "ok" | "down" | "retrying" | "recovered"; attempt: number; waitMs: number; lastGood: number | null; message?: string };
  question: string;
  stage: Stage;
  stageLog: { stage: Stage; message: string; at: number }[];
  agents: Record<string, AgentState>;
  result: ResearchResult | null;
  findings: Finding[];                   // grows as agents return
  edges: Edge[];
  edgeTimes: EdgeTime[];                 // parallel to edges: first evidence year, and the year a critic verdict starts to apply
  challenges: Challenge[];
  brief: ResearchBrief | null;
  invocations: Invocation[];
  runs: Invocation[][];                  // every run this session, for the cost dashboard
  approval: Approval | null;
  runError: string | null;
  fallback: string[];                    // concept types the question did not name (the demo's were used)
  years: { min: number; max: number };
  year: number;                          // evidence-timeline cursor: edges whose first evidence is <= year are shown
  playing: boolean;
  speed: number;                         // years per second
  workspace: Workspace;                  // pathway | literature | cohort: the selected concept survives switching
  layer: number | null;                  // camera layer (null = overview)
  selectedClaim: string | null;          // a brief claim id or a finding id
  selectedEvidence: string | null;
  selectedEntity: string | null;         // the selected biological concept
  panel: "agents" | "costs" | null;
  listView: boolean;
  reduced: boolean;
  motionPaused: boolean;
  hud: boolean;
  palette: boolean;
  approveOpen: boolean;
  help: boolean;
  stress: boolean;
  faults: Fault[];
  webgl: "ok" | "lost" | "unsupported";
  announce: string;
}

export const DEFAULT_QUESTION = "Does the SLC9X4 p.R412Q variant change the response to veltrazine in Hartwell syndrome?";
const initial: AppState = {
  view: "intro0", corpus: null, byId: new Map(), evidenceById: new Map(), load: { status: "idle" }, feed: { status: "ok", attempt: 0, waitMs: 0, lastGood: null }, question: DEFAULT_QUESTION,
  stage: "idle", stageLog: [], agents: {}, result: null, findings: [], edges: [], edgeTimes: [], challenges: [], brief: null, invocations: [], runs: [], approval: null, runError: null, fallback: [],
  years: { min: 2010, max: 2026 }, year: 2026, playing: false, speed: 2.5, workspace: "pathway", layer: null, selectedClaim: null, selectedEvidence: null, selectedEntity: null, panel: null,
  listView: false, reduced: false, motionPaused: false, hud: false, palette: false, approveOpen: false, help: false, stress: false, faults: [], webgl: "ok", announce: "",
};

let state: AppState = initial;
const subs = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const s of subs) s();
}
export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state), () => sel(initial));
}
export const provider: DataProvider = makeProvider();
export function send(e: JourneyEvent) { set((s) => ({ view: next(s.view, e) })); }
export const say = (announce: string) => set({ announce });

/** The evidence-timeline clock as rendered (advanced per frame while playing); the store's year follows it a few times a second. */
export const clock = { t: 0, lastSync: 0 };
export function jump(year: number) {
  const y = state.years;
  clock.t = Math.max(y.min, Math.min(y.max, year));
  set({ year: Math.round(clock.t) });
}

export const AGENT_ORDER = ["literature-agent", "trial-agent", "cohort-agent", "genomics-agent", "drug-evidence-agent", "evidence-critic", "research-synthesizer"] as const;
const DEFAULT_MODEL: Record<string, AgentState["model"]> = { "literature-agent": "haiku", "trial-agent": "haiku", "cohort-agent": "sonnet", "genomics-agent": "sonnet", "drug-evidence-agent": "sonnet", "evidence-critic": "opus", "research-synthesizer": "opus" };
const idleAgents = () => Object.fromEntries(AGENT_ORDER.map((n) => [n, { name: n, model: DEFAULT_MODEL[n], status: "idle", attempt: 0 } as AgentState]));

/** The agent that produced a finding, from its id (the same rule the API persists). */
export const agentOf = (f: { id: string }) => f.id.startsWith("challenge") ? "evidence-critic" : f.id.startsWith("cohort") ? "cohort-agent" : f.id.startsWith("gen-") ? "genomics-agent" : f.id.startsWith("drug-") ? "drug-evidence-agent" : f.id.startsWith("trial-") ? "trial-agent" : f.id.startsWith("lit-") ? "literature-agent" : "research-synthesizer";

function recompute(findings: Finding[], challenges: Challenge[], evidenceById: Map<string, EvidenceItem>) {
  const edges = buildGraph(findings, challenges);
  return { edges, edgeTimes: edgeYears(edges, findings, challenges, (id) => evidenceById.get(id)?.year) };
}

/** Load (or reload) the corpus through the provider, retrying with backoff when the evidence store is down. */
export async function loadCorpus() {
  const first = state.corpus === null;
  set({ load: { status: "loading" } });
  try {
    const sc = await withRetry(() => provider.loadCorpus(), (attempt, ms, err) => {
      set((s) => ({ feed: { ...s.feed, status: "retrying", attempt, waitMs: ms, message: err.message } }));
      say(`Evidence store unavailable. Retrying in ${Math.round(ms / 1000)} seconds.`);
    }, first ? 6 : 8);
    const ys = sc.evidence.map((e) => e.year), recovered = state.feed.status === "retrying" || state.feed.status === "down";
    const years = { min: Math.min(...ys), max: Math.max(...ys) };
    set({ corpus: sc, byId: new Map(sc.entities.map((e) => [e.id, e])), evidenceById: new Map(sc.evidence.map((e) => [e.id, e])), years, load: { status: "ready" }, feed: { status: recovered ? "recovered" : "ok", attempt: 0, waitMs: 0, lastGood: Date.now() }, agents: state.result ? state.agents : idleAgents(), question: state.question || sc.question.text || DEFAULT_QUESTION });
    if (!clock.t) jump(years.max);
    if (recovered) say(`Evidence store recovered: ${sc.evidence.length.toLocaleString("en-US")} evidence items refreshed.`);
  } catch (e) {
    set((s) => ({ load: { status: s.corpus ? "ready" : "error", message: (e as Error).message }, feed: { ...s.feed, status: "down", message: (e as Error).message } }));
    say("Evidence store is down. Showing the last good corpus.");
  }
}

function onAgent(e: RuntimeEvent) {
  set((s) => {
    const a = { ...(s.agents[e.agent] ?? { name: e.agent, model: e.model, status: "idle", attempt: 0 }) } as AgentState;
    a.model = e.model; a.attempt = e.attempt; a.message = e.message;
    if (e.type === "start") a.status = "running";
    if (e.type === "retry") a.status = "retrying";
    if (e.type === "escalate") { a.status = "escalated"; a.escalatedFrom = s.agents[e.agent]?.model; a.model = e.model; }
    if (e.type === "done") { a.status = "done"; a.invocation = e.invocation; }
    if (e.type === "failed") { a.status = "failed"; a.invocation = e.invocation; }
    if (e.type === "cache") { a.status = "cache"; a.invocation = e.invocation; }
    return { agents: { ...s.agents, [e.agent]: a } };
  });
}

export async function runResearch(question?: string) {
  if (!state.corpus || state.stage !== "idle" && state.stage !== "done") return;
  const q = (question ?? state.question).trim();
  if (q.length < 8) { say("Enter a research question of at least eight characters."); return; }
  send({ type: "RUN" });
  set({ question: q, stage: "retrieve", stageLog: [], agents: idleAgents(), result: null, findings: [], edges: [], edgeTimes: [], challenges: [], brief: null, invocations: [], approval: null, runError: null, fallback: [], selectedClaim: null, selectedEvidence: null, playing: false, year: state.years.max });
  clock.t = state.years.max;
  say("Research started: retrieval, then five agents in parallel.");
  try {
    const r = await provider.research(q, state.faults, (p) => {
      set((s) => {
        const patch: Partial<AppState> = { stage: p.stage, stageLog: p.agent ? s.stageLog : [...s.stageLog, { stage: p.stage, message: p.message, at: Date.now() }] };
        if (p.partial?.length) { const findings = [...s.findings, ...p.partial]; Object.assign(patch, { findings }, recompute(findings, [], s.evidenceById)); }
        return patch;
      });
      if (p.agent) onAgent(p.agent);
    });
    set((s) => ({ result: r, findings: r.findings, challenges: r.challenges, brief: r.brief, invocations: r.invocations, runs: [...s.runs, r.invocations], fallback: r.fallback, stage: "done", ...recompute(r.findings, r.challenges, s.evidenceById) }));
    send({ type: "DONE" });
    jump(state.years.max);
    const bad = r.brief.claims.filter((c) => c.verdict !== "supported").length;
    say(`Research ${r.status}: ${r.findings.length} findings, ${r.brief.claims.length} claims, ${bad} flagged by the critic.${r.fallback.length ? ` The question did not name a ${r.fallback.join(", ")}; the demo's was used.` : ""}`);
  } catch (e) {
    set({ runError: (e as Error).message, stage: "idle" });
    send({ type: "RESET" });
    say(`Research failed: ${(e as Error).message}`);
  }
}

/** Select a brief claim (or a finding id) and show its source evidence. */
export function selectClaim(id: string | null) {
  if (!id) { set({ selectedClaim: null, selectedEvidence: null }); return; }
  const claim = state.brief?.claims.find((c) => c.id === id || c.id.startsWith(id));
  const f = claim ? null : state.findings.find((x) => x.id === id || x.id.startsWith(id));
  if (!claim && !f) return;
  // a claim usually spans layers (variant -> drug -> response), so selecting one highlights its concepts without changing the camera layer
  set({ selectedClaim: claim?.id ?? f!.id, selectedEvidence: null, playing: false });
  say(claim ? `${claim.kind.replace(/_/g, " ")}, ${claim.grade.replace("_", " ")} grade, ${claim.verdict}: ${claim.text}` : `${f!.type.replace(/_/g, " ")}, confidence ${Math.round(f!.confidence * 100)} percent: ${f!.summary}`);
}
export function selectEvidence(id: string | null) { set({ selectedEvidence: id }); }
export function selectEntity(id: string | null) {
  if (!id) { set({ selectedEntity: null }); return; }
  const e = state.byId.get(id) ?? [...state.byId.values()].find((x) => x.id.startsWith(id));
  if (!e) return;
  set({ selectedEntity: e.id, layer: e.layer + 1 });
  say(`Selected ${e.name}, ${e.type}.`);
}
export function setWorkspace(w: Workspace) { set({ workspace: w, listView: false, panel: null }); say(`${w[0].toUpperCase()}${w.slice(1)} view${state.selectedEntity ? `, keeping ${state.byId.get(state.selectedEntity)?.name}` : ""}.`); }

export async function approve(note: string, acceptFlagged: boolean) {
  if (!state.brief) return;
  const flagged = state.brief.claims.filter((c) => c.verdict === "contradicted" || c.verdict === "unsupported");
  if (flagged.length && !acceptFlagged) throw new Error(`${flagged.length} claim${flagged.length > 1 ? "s are" : " is"} contradicted or unsupported; acknowledge to approve with ${flagged.length > 1 ? "them" : "it"} flagged`);
  const a = await provider.approve(state.brief, state.challenges, state.corpus!.evidence, note, acceptFlagged);
  set({ approval: a, approveOpen: false });
  send({ type: "APPROVE" });
  say(`Brief reviewed by ${a.approvedBy}. Citation-backed export ready, ${a.briefMarkdown.split("\n").length} lines.`);
}

export function setFault(kind: "rate-limit-storm" | "critic-outage" | "opus-timeout" | null) {
  if (kind === "rate-limit-storm") set({ faults: [{ code: "rate_limited", model: "haiku", remaining: 2 }, { code: "rate_limited", model: "sonnet", remaining: 3 }] });
  else if (kind === "critic-outage") set({ faults: [{ code: "provider_error", agent: "evidence-critic", remaining: 20 }] });
  else if (kind === "opus-timeout") set({ faults: [{ code: "timeout", model: "opus", remaining: 1 }] });
  else set({ faults: [] });
}
export function setStress(on: boolean) { set({ stress: on }); }
