// Data providers. The public sandbox uses StaticProvider (bundled synthetic corpus, workflow in a Web Worker); the Docker stack
// builds the web app with NEXT_PUBLIC_API_URL and uses ApiProvider (the real API runs the workflow, persists it, and streams
// progress over a WebSocket). Both can be told to fail (the "evidence store outage" scenario) so the recovery path is
// demonstrable without breaking anything real.
import type { Corpus, ResearchBrief, ResearchResult, Challenge, WorkflowProgress } from "@helix/domain";
import { briefMarkdown } from "@helix/domain";
import type { Fault } from "@helix/agents";
import { traceparent } from "@helix/telemetry";
import { HelixClient } from "@helix/sdk";
import { ResearchClient } from "./worker/client.ts";

export class FeedError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
export interface Approval { approvedBy: string; at: string; briefMarkdown: string; briefHash: string; mode: "simulated" | "api" }

export interface DataProvider {
  readonly kind: "static" | "api";
  feedDown: boolean;
  loadCorpus(): Promise<Corpus & { projectId?: string | null }>;
  research(question: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void): Promise<ResearchResult & { fallback: string[] }>;
  approve(brief: ResearchBrief, challenges: Challenge[], evidence: Corpus["evidence"], note: string, acceptFlagged: boolean): Promise<Approval>;
}

const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, headers: { traceparent: traceparent(), ...(init?.headers ?? {}) } });
  if (!r.ok) { let msg = `${r.status} ${r.statusText}`; try { const b = await r.json(); msg = b?.error?.message ?? msg; } catch { /* not json */ } throw new FeedError(r.status, msg); }
  return r.json() as Promise<T>;
}
const hex8 = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");

export class StaticProvider implements DataProvider {
  readonly kind = "static" as const;
  feedDown = false;
  worker: ResearchClient | null = null;
  async loadCorpus() {
    if (this.feedDown) { await new Promise((r) => setTimeout(r, 400)); throw new FeedError(503, "evidence store unavailable (simulated outage)"); }
    const sc = await getJson<Corpus>(`${base}/data/scenario.json`);
    this.worker?.terminate();
    this.worker = new ResearchClient({ type: "init", corpus: sc });
    await this.worker.ready;
    return sc;
  }
  async research(question: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    if (!this.worker) throw new Error("corpus not loaded");
    const m = await this.worker.research({ runId: `sandbox-${hex8()}-${hex8()}`, question, faults, latencyScale: 0.6 }, onProgress);
    return { ...m.result, fallback: m.fallback };
  }
  async approve(brief: ResearchBrief, _c: Challenge[], evidence: Corpus["evidence"], note: string) {
    const at = new Date().toISOString();
    const md = briefMarkdown(brief, evidence, "sandbox-researcher", at) + (note ? `\n\nResearcher note: ${note}\n` : "");
    return { approvedBy: "sandbox-researcher", at, briefMarkdown: md, briefHash: await sha(md), mode: "simulated" as const };
  }
}

export class ApiProvider implements DataProvider {
  readonly kind = "api" as const;
  feedDown = false;
  private client: HelixClient;
  private project: string | null = null;
  constructor(url: string, token: string) { this.client = new HelixClient(url, token); }
  async loadCorpus() {
    const s = await this.client.corpus(this.feedDown);
    this.project = s.projectId;
    return { version: "corpus-v1", seed: 0, tenant: s.tenant, question: s.question, entities: s.entities, evidence: s.evidence, cohort: s.cohort, planted: { contradiction: ["", ""], duplicates: 0, injection: "", causalOverreach: "", homozygousNoRescue: [] }, projectId: s.projectId } as Corpus & { projectId: string | null };
  }
  async research(question: string, faults: Fault[], onProgress: (p: WorkflowProgress) => void) {
    if (!this.project) throw new Error("no project");
    const stop = this.client.stream(this.project, (m) => { const x = m as { type: string } & WorkflowProgress; if (x.type === "progress") onProgress({ stage: x.stage, message: x.message, agent: x.agent }); });
    try {
      const r = await this.client.research(this.project, { question, faults });
      const f = await this.client.findings(this.project), g = await this.client.graph(this.project);
      const findings = f.findings.map((x) => ({ id: String((x as { findingKey?: string }).findingKey ?? x.id), type: String(x.type), summary: String(x.summary), confidence: Number(x.confidence), evidence: x.evidence as string[], entities: ((x as { entities?: string[] }).entities ?? []) as string[], data: ((x as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown> }));
      return { runId: r.runId, status: r.status, retrieval: r.retrieval, agents: {}, findings, challenges: r.challenges, edges: g.edges, brief: r.brief, invocations: r.invocations, rawCorpusTokens: r.rawCorpusTokens, synthesisInputTokens: r.synthesisInputTokens, ms: r.ms, fallback: r.questionFallback } as unknown as ResearchResult & { fallback: string[] };
    } finally { stop(); }
  }
  async approve(_b: ResearchBrief, _c: Challenge[], _e: Corpus["evidence"], note: string, acceptFlagged: boolean) {
    if (!this.project) throw new Error("no project");
    const r = await this.client.approve(this.project, { note, acceptContradicted: acceptFlagged });
    return { ...r, mode: "api" as const };
  }
}

export function makeProvider(): DataProvider {
  const api = process.env.NEXT_PUBLIC_API_URL;
  return api ? new ApiProvider(api, process.env.NEXT_PUBLIC_DEMO_TOKEN ?? "larkspur-researcher-demo") : new StaticProvider();
}

/** Retry with exponential backoff; reports each wait so the UI can show it. */
export async function withRetry<T>(fn: () => Promise<T>, onWait: (attempt: number, ms: number, err: Error) => void, max = 6): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); } catch (e) {
      if (attempt >= max) throw e;
      const ms = Math.min(16000, 1000 * 2 ** (attempt - 1));
      onWait(attempt, ms, e as Error);
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}
