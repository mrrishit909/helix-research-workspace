// Typed client for the HELIX API (shapes match docs/openapi.json). Adds the bearer token, a W3C traceparent per call, an
// Idempotency-Key on every mutation, follows nextCursor pagination, and turns error bodies into ApiError.
import type { Challenge, CohortRecord, Edge, Entity, EvidenceItem, ResearchBrief } from "@helix/domain";
import type { CostSummary, Fault, Invocation } from "@helix/agents";

export class ApiError extends Error {
  status: number; code: string; traceId?: string;
  constructor(status: number, code: string, message: string, traceId?: string) { super(message); this.status = status; this.code = code; this.traceId = traceId; }
}
export interface Project { id: string; title: string; question: string; status: "open" | "running" | "reviewed" | "approved"; createdAt: string | null; lastRunId: string | null; brief: ResearchBrief | null; review: Challenge[] | null; approval: { approvedBy: string; at: string; briefHash: string } | null }
export interface ResearchResponse { runId: string; status: "complete" | "partial"; findings: number; claims: number; challenged: number; costUsd: number; escalations: CostSummary["escalations"]; rawCorpusTokens: number; synthesisInputTokens: number; retrieval: Record<string, number>; questionFallback: string[]; brief: ResearchBrief; challenges: Challenge[]; invocations: Invocation[]; ms: number }

const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

export class HelixClient {
  private base: string; private token?: string;
  constructor(base: string, token?: string) { this.base = base.replace(/\/$/, ""); this.token = token; }

  private async req<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const headers: Record<string, string> = { traceparent: `00-${hex(16)}-${hex(8)}-01` };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? crypto.randomUUID();
    const r = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(r.status, j?.error?.code ?? "http_error", j?.error?.message ?? r.statusText, j?.error?.traceId);
    return j as T;
  }
  corpus(simulateOutage = false) { return this.req<{ entities: Entity[]; evidence: EvidenceItem[]; cohort: CohortRecord[]; question: { text: string; concepts: string[] }; tenant: { slug: string; name: string }; projectId: string | null }>("GET", `/v1/corpus${simulateOutage ? "?simulate=outage" : ""}`); }
  projects(q: { status?: string; limit?: number; cursor?: string } = {}) { return this.req<{ items: Project[]; nextCursor: string | null }>("GET", `/v1/projects?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]))}`); }
  async *allProjects() { let cursor: string | undefined; do { const p = await this.projects({ limit: 200, cursor }); yield* p.items; cursor = p.nextCursor ?? undefined; } while (cursor); }
  project(id: string) { return this.req<Project>("GET", `/v1/projects/${id}`); }
  open(title: string, question: string, idempotencyKey?: string) { return this.req<Project>("POST", "/v1/projects", { title, question }, idempotencyKey); }
  graph(id: string) { return this.req<{ entities: Entity[]; edges: Edge[] }>("GET", `/v1/projects/${id}/graph`); }
  findings(id: string) { return this.req<{ findings: Record<string, unknown>[]; evidence: EvidenceItem[] }>("GET", `/v1/projects/${id}/findings`); }
  evidence(id: string) { return this.req<EvidenceItem>("GET", `/v1/evidence/${id}`); }
  research(id: string, body: { question?: string; faults?: Fault[] } = {}, idempotencyKey?: string) { return this.req<ResearchResponse>("POST", `/v1/projects/${id}/research`, body, idempotencyKey); }
  critique(id: string, idempotencyKey?: string) { return this.req<{ challenges: Challenge[]; challenged: number }>("POST", `/v1/projects/${id}/critique`, {}, idempotencyKey); }
  approve(id: string, body: { note?: string; acceptContradicted?: boolean } = {}, idempotencyKey?: string) { return this.req<{ status: string; approvedBy: string; at: string; briefMarkdown: string; briefHash: string }>("POST", `/v1/projects/${id}/approve`, body, idempotencyKey); }
  agentMap(id: string) { return this.req<{ runId: string | null; invocations: Invocation[]; summary: CostSummary }>("GET", `/v1/projects/${id}/agent-map`); }
  costs() { return this.req<CostSummary>("GET", "/v1/costs"); }
  /** Live workflow progress for a project. */
  stream(id: string, onMessage: (m: unknown) => void) { const ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/v1/projects/${id}/stream`); ws.onmessage = (e) => onMessage(JSON.parse(String(e.data))); return () => ws.close(); }
}
