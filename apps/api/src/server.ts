// HELIX API (one Fastify process standing in for the blueprint's gateway, retrieval, workflow/orchestrator, agent and identity
// services). The multi-agent research workflow runs in-process through packages/domain + packages/agents and persists findings,
// evidence edges, synthesis reports and Appendix C agent_invocations per tenant.
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import swagger from "@fastify/swagger";
import { randomBytes } from "node:crypto";
import { AGENT_RESULT_SCHEMA, summarize, type Fault, type Invocation } from "../../../packages/agents/src/index.ts";
import { briefMarkdown, conceptsFor, critique, research, uuidFor, type Challenge, type CohortRecord, type Corpus, type Entity, type EvidenceItem, type ResearchBrief, type WorkflowProgress } from "../../../packages/domain/src/index.ts";
import { audit, canonical, pool, sha256, withTenant } from "./db.ts";

interface Auth { org: string; slug: string; role: "viewer" | "operator" | "admin"; label: string }
declare module "fastify" { interface FastifyRequest { auth?: Auth; traceId: string; t0: bigint } }

class ApiError extends Error {
  status: number; code: string; details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) { super(message); this.status = status; this.code = code; this.details = details; }
}

const Err = { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, traceId: { type: "string" }, details: {} }, required: ["code", "message"] } }, required: ["error"] };
const Any = { type: "object", additionalProperties: true };
const Page = (item: object) => ({ type: "object", required: ["items"], properties: { items: { type: "array", items: item }, nextCursor: { type: ["string", "null"] } } });
const Project = { type: "object", required: ["id", "title", "question", "status"], properties: { id: { type: "string", format: "uuid" }, title: { type: "string" }, question: { type: "string" }, status: { type: "string", enum: ["open", "running", "reviewed", "approved"] }, createdAt: { type: ["string", "null"] }, lastRunId: { type: ["string", "null"] }, brief: { type: ["object", "null"], additionalProperties: true }, review: { type: ["array", "null"], items: Any }, approval: { type: ["object", "null"], additionalProperties: true } } };
const idemHeader = { type: "object", properties: { "idempotency-key": { type: "string", minLength: 8, maxLength: 128 } }, required: ["idempotency-key"] };
const sec = [{ bearer: [] }];
const uuidish = (s: string) => /^[0-9a-f-]{8,36}$/.test(s);

/** Simple token bucket per credential (or IP for anonymous calls). Headers follow the IETF RateLimit draft names. */
function limiter(capacity: number, perSec: number) {
  const b = new Map<string, { tokens: number; at: number }>();
  return (key: string) => {
    const now = Date.now(), s = b.get(key) ?? { tokens: capacity, at: now };
    s.tokens = Math.min(capacity, s.tokens + ((now - s.at) / 1000) * perSec); s.at = now;
    const ok = s.tokens >= 1;
    if (ok) s.tokens -= 1;
    b.set(key, s);
    return { ok, remaining: Math.floor(s.tokens), resetS: Math.ceil((capacity - s.tokens) / perSec) };
  };
}

const rowToProject = (x: Record<string, unknown>) => ({ id: x.id, title: x.title, question: x.question, status: x.status, createdAt: x.created_at ? new Date(x.created_at as string).toISOString() : null, lastRunId: x.last_run_id ?? null, brief: x.brief ?? null, review: x.review ?? null, approval: x.approval ?? null });
const rowToEntity = (x: Record<string, unknown>): Entity => ({ id: x.id as string, type: x.entity_type as Entity["type"], key: x.canonical_id as string, name: x.name as string, attrs: (x.attributes ?? {}) as Entity["attrs"], layer: Number(x.layer) as Entity["layer"] });
const rowToEvidence = (x: Record<string, unknown>): EvidenceItem => { const m = (x.metadata ?? {}) as Record<string, unknown>; const { year, entities, title, abstract, studyType, n, funding, ...rest } = m; return { id: x.id as string, type: x.evidence_type as EvidenceItem["type"], sourceUri: x.source_uri as string, citation: x.citation_text as string, year: Number(year), entities: (entities ?? []) as string[], claims: (x.extracted_claims ?? []) as EvidenceItem["claims"], metadata: rest as EvidenceItem["metadata"], ...(title ? { title: title as string } : {}), ...(abstract ? { abstract: abstract as string } : {}), ...(studyType ? { studyType: studyType as EvidenceItem["studyType"] } : {}), ...(n != null ? { n: Number(n) } : {}), ...(funding ? { funding: funding as EvidenceItem["funding"] } : {}) }; };
const rowToCohort = (x: Record<string, unknown>): CohortRecord => ({ id: x.id as string, disease: x.disease as string, ageBand: x.age_band as CohortRecord["ageBand"], sex: x.sex as CohortRecord["sex"], genotype: x.genotype as CohortRecord["genotype"], treated: !!x.treated, responder: !!x.responder, followupMonths: Number(x.followup_months), site: x.site as string });

export async function build(opts: { rateLimit?: number; logger?: boolean; latencyScale?: number } = {}) {
  const app = Fastify({ logger: opts.logger ?? true, genReqId: () => randomBytes(8).toString("hex"), bodyLimit: 4 * 1024 * 1024 });
  const limit = limiter(opts.rateLimit ?? 120, (opts.rateLimit ?? 120) / 60);
  const metrics = new Map<string, { n: number; errors: number; lat: number[] }>();
  const streams = new Map<string, Set<(m: unknown) => void>>(); // project id -> websocket senders
  let wsClients = 0;

  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "HELIX API", version: "1.0.0", description: "Research-only precision-medicine evidence API on a synthetic corpus. Nothing here diagnoses or recommends treatment. Mutations need an Idempotency-Key header. Errors are {error:{code,message,traceId}}. Lists are paginated with ?limit and ?cursor (nextCursor). Model calls are simulated (deterministic analyzers charged tokens at a price table); the routing, escalation and telemetry are real." },
      components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } }, schemas: { AgentResult: AGENT_RESULT_SCHEMA as unknown as object } }, servers: [{ url: "http://localhost:8560" }] },
  });
  await app.register(websocket);

  // ---- cross-cutting: trace context, auth, rate limit, CORS, security headers, metrics ----
  app.addHook("onRequest", async (req, reply) => {
    req.t0 = process.hrtime.bigint();
    const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-0[01]$/.exec(String(req.headers.traceparent ?? ""));
    req.traceId = m ? m[1] : randomBytes(16).toString("hex");
    reply.header("traceparent", `00-${req.traceId}-${randomBytes(8).toString("hex")}-01`);
    reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "no-store");
    const origin = String(req.headers.origin ?? "");
    const allowed = (process.env.CORS_ORIGINS ?? "http://localhost:8561,http://127.0.0.1:8561,http://localhost:3000").split(",");
    if (allowed.includes(origin)) reply.header("access-control-allow-origin", origin).header("vary", "origin").header("access-control-allow-headers", "authorization,content-type,idempotency-key,traceparent").header("access-control-expose-headers", "traceparent,ratelimit-limit,ratelimit-remaining,ratelimit-reset");
    if (req.method === "OPTIONS") return reply.code(204).send();
    const h = String(req.headers.authorization ?? "");
    if (h.startsWith("Bearer ")) {
      const r = await pool.query("SELECT t.role, t.label, o.id, o.slug FROM api_tokens t JOIN organizations o ON o.id = t.organization_id WHERE t.token_sha256 = $1", [sha256(h.slice(7))]);
      if (!r.rows[0]) throw new ApiError(401, "unauthenticated", "unknown token");
      req.auth = { org: r.rows[0].id, slug: r.rows[0].slug, role: r.rows[0].role, label: r.rows[0].label };
    }
    const rl = limit(req.auth?.label ?? req.ip);
    reply.header("ratelimit-limit", opts.rateLimit ?? 120).header("ratelimit-remaining", rl.remaining).header("ratelimit-reset", rl.resetS);
    if (!rl.ok) { reply.header("retry-after", rl.resetS); throw new ApiError(429, "rate_limited", "too many requests"); }
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = `${req.method} ${req.routeOptions.url ?? "unmatched"}`;
    const m = metrics.get(route) ?? { n: 0, errors: 0, lat: [] };
    m.n++; if (reply.statusCode >= 500) m.errors++;
    m.lat.push(Number(process.hrtime.bigint() - req.t0) / 1e6); if (m.lat.length > 2000) m.lat.shift();
    metrics.set(route, m);
    req.log.info({ traceId: req.traceId, route, status: reply.statusCode, tenant: req.auth?.slug }, "request");
  });
  app.setErrorHandler((e: Error & { statusCode?: number; validation?: unknown }, req, reply) => {
    if (e instanceof ApiError) return reply.code(e.status).send({ error: { code: e.code, message: e.message, traceId: req.traceId, details: e.details } });
    if (e.validation) return reply.code(400).send({ error: { code: "invalid_request", message: e.message, traceId: req.traceId } });
    req.log.error({ err: e, traceId: req.traceId }, "unhandled");
    return reply.code(e.statusCode && e.statusCode < 500 ? e.statusCode : 500).send({ error: { code: "internal", message: e.statusCode && e.statusCode < 500 ? e.message : "internal error", traceId: req.traceId } });
  });

  const need = (req: FastifyRequest, role?: "operator"): Auth => {
    if (!req.auth) throw new ApiError(401, "unauthenticated", "Bearer token required");
    if (role && req.auth.role === "viewer") throw new ApiError(403, "forbidden", "viewer tokens cannot change anything");
    return req.auth;
  };
  /** Idempotency: same key + same body replays the stored response; same key + different body is a conflict. */
  async function idempotent(req: FastifyRequest, reply: FastifyReply, run: () => Promise<{ status: number; body: unknown }>) {
    const a = need(req, "operator");
    const key = String(req.headers["idempotency-key"]);
    const hash = sha256(JSON.stringify(req.body ?? null));
    const prior = await withTenant(a.org, (c) => c.query("SELECT request_sha256, status, response FROM idempotency_keys WHERE key = $1", [key]));
    if (prior.rows[0]) {
      if (prior.rows[0].request_sha256 !== hash) throw new ApiError(409, "idempotency_conflict", "this Idempotency-Key was used with a different request");
      return reply.code(prior.rows[0].status).header("idempotent-replayed", "true").send(prior.rows[0].response);
    }
    const out = await run();
    await withTenant(a.org, (c) => c.query("INSERT INTO idempotency_keys (tenant_id, key, method, path, request_sha256, status, response) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [a.org, key, req.method, req.url, hash, out.status, out.body]));
    return reply.code(out.status).send(out.body);
  }
  const getProject = async (org: string, id: string) => {
    if (!uuidish(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(org, (c) => c.query("SELECT * FROM research_projects WHERE id::text LIKE $1 || '%' LIMIT 2", [id]));
    if (r.rows.length !== 1) throw new ApiError(404, "not_found", `no project ${id}`); // another tenant's rows are invisible, so they 404 too
    return r.rows[0] as Record<string, unknown>;
  };
  const loadCorpus = async (org: string) => withTenant(org, async (c) => ({
    entities: (await c.query("SELECT * FROM biomedical_entities ORDER BY entity_type, canonical_id")).rows.map(rowToEntity),
    evidence: (await c.query("SELECT * FROM evidence_items ORDER BY (metadata->>'year')::int, id")).rows.map(rowToEvidence),
    cohort: (await c.query("SELECT * FROM cohort_records ORDER BY id")).rows.map(rowToCohort),
  }));
  const publish = (project: string, m: unknown) => { for (const s of streams.get(project) ?? []) s(m); };

  // ---- routes ----
  app.get("/healthz", { schema: { hide: true } }, async () => { await pool.query("SELECT 1"); return { ok: true }; });
  app.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
  app.get("/metrics", { schema: { hide: true } }, async (_, reply) => {
    const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
    const lines = ["# TYPE helix_requests_total counter", "# TYPE helix_request_errors_total counter", "# TYPE helix_request_latency_ms summary"];
    for (const [r, m] of metrics) { const l = `route="${r}"`; lines.push(`helix_requests_total{${l}} ${m.n}`, `helix_request_errors_total{${l}} ${m.errors}`); for (const p of [0.5, 0.95, 0.99]) lines.push(`helix_request_latency_ms{${l},quantile="${p}"} ${q(m.lat, p).toFixed(2)}`); }
    lines.push(`helix_db_pool_total ${pool.totalCount}`, `helix_db_pool_idle ${pool.idleCount}`, `helix_ws_subscriptions ${wsClients}`);
    return reply.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
  });

  app.get("/v1/corpus", { schema: { tags: ["evidence"], security: sec, summary: "The tenant's entities, evidence items and de-identified cohort, in the shape the web app loads", querystring: { type: "object", properties: { simulate: { type: "string", enum: ["outage"] } } }, response: { 200: Any, 401: Err, 503: Err } } }, async (req) => {
    const a = need(req);
    if ((req.query as { simulate?: string }).simulate === "outage" || process.env.FAIL_CORPUS === "1") throw new ApiError(503, "corpus_unavailable", "evidence store unavailable (simulated outage)");
    const d = await loadCorpus(a.org);
    const p = await withTenant(a.org, (c) => c.query("SELECT id, question FROM research_projects ORDER BY created_at DESC LIMIT 1"));
    const q = p.rows[0]?.question ?? "";
    const { concepts } = conceptsFor(q, { entities: d.entities, question: { text: q, concepts: [] } });
    return { version: "corpus-v1", tenant: { slug: a.slug, name: a.slug }, question: { text: q, concepts }, entities: d.entities, evidence: d.evidence, cohort: d.cohort, projectId: p.rows[0]?.id ?? null };
  });

  app.post("/v1/projects", { schema: { tags: ["projects"], security: sec, headers: idemHeader, body: { type: "object", required: ["title", "question"], properties: { title: { type: "string", minLength: 3, maxLength: 200 }, question: { type: "string", minLength: 8, maxLength: 500 } } }, response: { 201: Project, 400: Err, 401: Err, 403: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const b = req.body as { title: string; question: string };
      const id = uuidFor(8, Number.parseInt(sha256(a.org + String(req.headers["idempotency-key"])).slice(0, 7), 16));
      const r = await withTenant(a.org, async (c) => { const x = await c.query("INSERT INTO research_projects (id, tenant_id, title, question, status, created_by) VALUES ($1,$2,$3,$4,'open',$5) RETURNING *", [id, a.org, b.title, b.question, a.label]); await audit(c, a.org, a.label, "project.open", id, { title: b.title }, req.traceId); return x.rows[0]; });
      return { status: 201, body: rowToProject(r) };
    }));

  app.get("/v1/projects", { schema: { tags: ["projects"], security: sec, querystring: { type: "object", properties: { status: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200, default: 50 }, cursor: { type: "string" } } }, response: { 200: Page(Project), 401: Err } } }, async (req) => {
    const a = need(req);
    const q = req.query as { status?: string; limit: number; cursor?: string };
    const after = q.cursor ? Buffer.from(q.cursor, "base64url").toString() : "9999-12-31T00:00:00Z";
    const r = await withTenant(a.org, (c) => c.query("SELECT * FROM research_projects WHERE created_at < $1 AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT $3", [after, q.status ?? null, q.limit + 1]));
    const items = r.rows.slice(0, q.limit).map(rowToProject);
    return { items, nextCursor: r.rows.length > q.limit ? Buffer.from(items.at(-1)!.createdAt as string).toString("base64url") : null };
  });
  app.get("/v1/projects/:id", { schema: { tags: ["projects"], security: sec, params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: Project, 401: Err, 404: Err } } }, async (req) => rowToProject(await getProject(need(req).org, (req.params as { id: string }).id)));

  app.get("/v1/projects/:id/graph", { schema: { tags: ["projects"], security: sec, summary: "Entities and evidence edges of the project, with the critic's state on each edge", params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", properties: { entities: { type: "array", items: Any }, edges: { type: "array", items: Any } } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const p = await getProject(a.org, (req.params as { id: string }).id);
    return withTenant(a.org, async (c) => {
      const edges = (await c.query("SELECT * FROM evidence_edges WHERE project_id = $1 ORDER BY relation_type, source_entity_id", [p.id])).rows.map((x) => ({ source: x.source_entity_id, target: x.target_entity_id, relation: x.relation_type, direction: x.direction, state: x.state, confidence: Number(x.confidence), evidence: x.evidence_item_ids }));
      const ids = [...new Set(edges.flatMap((e) => [e.source, e.target]))];
      const entities = ids.length ? (await c.query("SELECT * FROM biomedical_entities WHERE id = ANY($1::uuid[])", [ids])).rows.map(rowToEntity) : [];
      return { entities, edges };
    });
  });
  app.get("/v1/projects/:id/findings", { schema: { tags: ["projects"], security: sec, summary: "Findings of the last run with the evidence items behind them (a claim's source evidence)", params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", properties: { findings: { type: "array", items: Any }, evidence: { type: "array", items: Any } } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const p = await getProject(a.org, (req.params as { id: string }).id);
    return withTenant(a.org, async (c) => {
      const findings = (await c.query("SELECT * FROM findings WHERE project_id = $1 AND run_id = $2 ORDER BY created_at, id", [p.id, p.last_run_id])).rows.map((x) => ({ id: x.id, agent: x.agent_name, type: x.finding_type, confidence: Number(x.confidence), summary: x.summary, evidence: x.evidence_item_ids, ...(x.structured_output as object) }));
      const ids = [...new Set(findings.flatMap((f) => f.evidence as string[]))];
      const evidence = ids.length ? (await c.query("SELECT * FROM evidence_items WHERE id = ANY($1::uuid[]) ORDER BY (metadata->>'year')::int, id", [ids])).rows.map(rowToEvidence) : [];
      return { findings, evidence };
    });
  });
  app.get("/v1/evidence/:id", { schema: { tags: ["evidence"], security: sec, summary: "One evidence item: citation, source URI and the structured claims extracted from it", params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: Any, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const id = (req.params as { id: string }).id;
    if (!uuidish(id)) throw new ApiError(400, "invalid_request", "bad id");
    const r = await withTenant(a.org, (c) => c.query("SELECT * FROM evidence_items WHERE id::text LIKE $1 || '%' LIMIT 2", [id]));
    if (r.rows.length !== 1) throw new ApiError(404, "not_found", `no evidence item ${id}`);
    return rowToEvidence(r.rows[0]);
  });

  app.post("/v1/projects/:id/research", { schema: { tags: ["workflow"], security: sec, summary: "Run the multi-agent research workflow (retrieve -> 5 agents in parallel -> graph -> critic -> synthesis); persists findings, edges, the report and agent_invocations", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, body: { type: "object", properties: { question: { type: "string", minLength: 8, maxLength: 500 }, faults: { type: "array", maxItems: 8, items: { type: "object", required: ["code", "remaining"], properties: { code: { type: "string", enum: ["rate_limited", "provider_error", "timeout"] }, model: { type: "string", enum: ["haiku", "sonnet", "opus"] }, agent: { type: "string" }, remaining: { type: "integer", minimum: 1, maximum: 100 } } } } } }, response: { 201: { type: "object", additionalProperties: true, properties: { runId: { type: "string" }, status: { type: "string" }, findings: { type: "integer" }, claims: { type: "integer" }, challenged: { type: "integer" }, costUsd: { type: "number" }, escalations: Any, brief: Any, challenges: { type: "array", items: Any }, invocations: { type: "array", items: Any } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const p = await getProject(a.org, (req.params as { id: string }).id);
      const b = (req.body ?? {}) as { question?: string; faults?: Fault[] };
      const question = b.question ?? (p.question as string);
      const data = await loadCorpus(a.org);
      const { concepts, fallback } = conceptsFor(question, { entities: data.entities, question: { text: question, concepts: [] } });
      const runId = uuidFor(6, Number.parseInt(sha256(String(req.headers["idempotency-key"]) + a.org).slice(0, 7), 16));
      await withTenant(a.org, (c) => c.query("UPDATE research_projects SET status = 'running', last_run_id = $2, question = $3, updated_at = now() WHERE id = $1", [p.id, runId, question]));
      publish(p.id as string, { type: "status", status: "running", runId });
      const corpus: Pick<Corpus, "evidence" | "cohort" | "question" | "entities"> = { ...data, question: { text: question, concepts } };
      const res = await research(corpus, { runId, tenant: a.org, latencyScale: opts.latencyScale ?? 0.05, faults: b.faults ?? [], onProgress: (pr: WorkflowProgress) => publish(p.id as string, { type: "progress", ...pr, partial: undefined, findings: pr.partial?.length }) });
      await withTenant(a.org, async (c) => {
        for (const f of res.findings) await c.query("INSERT INTO findings (id, tenant_id, project_id, run_id, agent_name, finding_type, confidence, summary, evidence_item_ids, structured_output) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [uuidFor(5, Number.parseInt(sha256(runId + f.id).slice(0, 7), 16)), a.org, p.id, runId, agentFor(f), f.type, f.confidence, f.summary, f.evidence, { entities: f.entities, data: f.data, findingKey: f.id }]);
        for (const e of res.edges) await c.query("INSERT INTO evidence_edges (project_id, tenant_id, source_entity_id, target_entity_id, relation_type, direction, state, evidence_item_ids, confidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (project_id, source_entity_id, target_entity_id, relation_type, direction) DO UPDATE SET state = EXCLUDED.state, confidence = EXCLUDED.confidence, evidence_item_ids = EXCLUDED.evidence_item_ids",
          [p.id, a.org, e.source, e.target, e.relation, e.direction, e.state, [...new Set(e.evidence)], e.confidence]);
        for (const i of res.invocations) await c.query("INSERT INTO agent_invocations (id, tenant_id, workflow_name, workflow_run_id, agent_name, model_alias, effort, prompt_version, started_at, completed_at, input_tokens, output_tokens, estimated_cost_usd, latency_ms, retry_count, status, error_code, result_hash, escalated_from) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)",
          [uuidFor(4, Number.parseInt(sha256(i.id).slice(0, 7), 16)), a.org, i.workflow_name, runId, i.agent_name, i.model_alias, i.effort, i.prompt_version, i.started_at, i.completed_at, i.input_tokens, i.output_tokens, i.estimated_cost_usd, i.latency_ms, i.retry_count, i.status, i.error_code, i.result_hash, i.escalated_from]);
        const ver = (await c.query("SELECT coalesce(max(version), 0) + 1 AS v FROM synthesis_reports WHERE project_id = $1", [p.id])).rows[0].v;
        await c.query("INSERT INTO synthesis_reports (id, tenant_id, project_id, version, structured_report) VALUES ($1,$2,$3,$4,$5)", [uuidFor(3, Number.parseInt(sha256(runId).slice(0, 7), 16)), a.org, p.id, ver, res.brief]);
        await c.query("UPDATE research_projects SET status = 'running', brief = $2, review = $3, updated_at = now() WHERE id = $1", [p.id, res.brief, JSON.stringify(res.challenges)]);
        await audit(c, a.org, a.label, "project.research", p.id as string, { runId, status: res.status, findings: res.findings.length, costUsd: summarize(res.invocations).totalCostUsd, briefHash: sha256(canonical(res.brief)), conceptsFallback: fallback }, req.traceId);
      });
      const s = summarize(res.invocations);
      publish(p.id as string, { type: "status", status: "done", runId, workflow: res.status });
      return { status: 201, body: { runId, status: res.status, findings: res.findings.length, claims: res.brief.claims.length, challenged: res.brief.claims.filter((c) => c.verdict !== "supported").length, costUsd: s.totalCostUsd, escalations: s.escalations, rawCorpusTokens: res.rawCorpusTokens, synthesisInputTokens: res.synthesisInputTokens, retrieval: res.retrieval, questionFallback: fallback, brief: res.brief, challenges: res.challenges, invocations: res.invocations, ms: res.ms } };
    }));

  app.post("/v1/projects/:id/critique", { schema: { tags: ["workflow"], security: sec, summary: "Re-run the critic over the stored findings (a step that can be repeated)", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, response: { 201: { type: "object", properties: { challenges: { type: "array", items: Any }, challenged: { type: "integer" } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const p = await getProject(a.org, (req.params as { id: string }).id);
      if (!p.brief) throw new ApiError(409, "not_researched", "run the research workflow first");
      const fs = await withTenant(a.org, (c) => c.query("SELECT * FROM findings WHERE project_id = $1 AND run_id = $2 ORDER BY created_at, id", [p.id, p.last_run_id]));
      const findings = fs.rows.map((x) => ({ id: (x.structured_output as { findingKey: string }).findingKey, type: x.finding_type as string, summary: x.summary as string, confidence: Number(x.confidence), evidence: x.evidence_item_ids as string[], entities: (x.structured_output as { entities: string[] }).entities, data: (x.structured_output as { data: Record<string, unknown> }).data }));
      const r = critique({ findings, warnings: [] });
      await withTenant(a.org, async (c) => { await c.query("UPDATE research_projects SET status = 'reviewed', review = $2, updated_at = now() WHERE id = $1", [p.id, JSON.stringify(r.challenges)]); await audit(c, a.org, a.label, "project.critique", p.id as string, { challenged: r.challenges.length }, req.traceId); });
      return { status: 201, body: { challenges: r.challenges, challenged: r.challenges.length } };
    }));

  app.post("/v1/projects/:id/approve", { schema: { tags: ["workflow"], security: sec, summary: "Researcher review gate: records who reviewed and returns the citation-backed brief (markdown, with disclaimer and provenance)", headers: idemHeader, params: { type: "object", properties: { id: { type: "string" } } }, body: { type: "object", properties: { note: { type: "string", maxLength: 500 }, acceptContradicted: { type: "boolean" } } }, response: { 201: { type: "object", properties: { status: { type: "string" }, approvedBy: { type: "string" }, at: { type: "string" }, briefMarkdown: { type: "string" }, briefHash: { type: "string" } } }, 400: Err, 401: Err, 403: Err, 404: Err, 409: Err } } }, async (req, reply) =>
    idempotent(req, reply, async () => {
      const a = need(req, "operator");
      const p = await getProject(a.org, (req.params as { id: string }).id);
      const brief = p.brief as ResearchBrief | null, review = (p.review ?? []) as Challenge[];
      const b = (req.body ?? {}) as { note?: string; acceptContradicted?: boolean };
      if (!brief) throw new ApiError(409, "not_researched", "run the research workflow first");
      const bad = brief.claims.filter((c) => c.verdict === "contradicted" || c.verdict === "unsupported");
      if (bad.length && !b.acceptContradicted) throw new ApiError(409, "contradicted_claims", "the critic marked claims contradicted or unsupported; approve with acceptContradicted=true to proceed with them flagged", { claims: bad.map((c) => c.id) });
      const ev = await withTenant(a.org, async (c) => (await c.query("SELECT * FROM evidence_items WHERE id = ANY($1::uuid[])", [[...new Set(brief.provenance.flatMap((x) => x.evidence))]])).rows.map(rowToEvidence));
      const at = new Date().toISOString();
      const md = briefMarkdown(brief, ev, a.label, at) + (b.note ? `\n\nResearcher note: ${b.note}\n` : "");
      const approval = { approvedBy: a.label, at, note: b.note ?? null, briefHash: sha256(md), acceptedFlagged: bad.map((c) => c.id), criticChallenges: review.length };
      await withTenant(a.org, async (c) => { await c.query("UPDATE research_projects SET status = 'approved', approval = $2, updated_at = now() WHERE id = $1", [p.id, approval]); await c.query("UPDATE synthesis_reports SET approved_by = $2 WHERE project_id = $1 AND version = (SELECT max(version) FROM synthesis_reports WHERE project_id = $1)", [p.id, a.label]); await audit(c, a.org, a.label, "project.approve", p.id as string, approval, req.traceId); });
      return { status: 201, body: { status: "approved", approvedBy: a.label, at, briefMarkdown: md, briefHash: approval.briefHash } };
    }));

  app.get("/v1/projects/:id/agent-map", { schema: { tags: ["workflow"], security: sec, summary: "Which agents ran for the last run, on which model, why they escalated, and what it cost", params: { type: "object", properties: { id: { type: "string" } } }, response: { 200: { type: "object", properties: { runId: { type: ["string", "null"] }, invocations: { type: "array", items: Any }, summary: Any } }, 401: Err, 404: Err } } }, async (req) => {
    const a = need(req); const p = await getProject(a.org, (req.params as { id: string }).id);
    const rows = p.last_run_id ? await withTenant(a.org, (c) => c.query("SELECT * FROM agent_invocations WHERE workflow_run_id = $1 ORDER BY started_at, id", [p.last_run_id])) : { rows: [] };
    const inv = rows.rows.map(rowToInvocation);
    return { runId: p.last_run_id ?? null, invocations: inv, summary: summarize(inv) };
  });
  app.get("/v1/costs", { schema: { tags: ["workflow"], security: sec, summary: "Appendix C dashboards across the tenant's runs: cost per run, tokens by agent/model, escalation rate, retry waste, cache", response: { 200: Any, 401: Err } } }, async (req) => {
    const a = need(req);
    const rows = await withTenant(a.org, (c) => c.query("SELECT * FROM agent_invocations ORDER BY started_at, id"));
    return summarize(rows.rows.map(rowToInvocation));
  });

  app.get("/v1/audit", { schema: { tags: ["admin"], security: sec, response: { 200: { type: "object", properties: { items: { type: "array", items: Any }, chainValid: { type: "boolean" } } }, 401: Err } } }, async (req) => {
    const a = need(req);
    const r = await withTenant(a.org, (c) => c.query("SELECT tenant_id, actor, action, target, detail, prev_hash, hash, at FROM audit_log ORDER BY id"));
    let prev = "genesis", ok = true;
    for (const x of r.rows) { if (x.prev_hash !== prev || sha256(prev + canonical({ tenant: x.tenant_id, actor: x.actor, action: x.action, target: x.target, detail: x.detail })) !== x.hash) ok = false; prev = x.hash; }
    return { items: r.rows.map((x) => ({ actor: x.actor, action: x.action, target: x.target, at: x.at })), chainValid: ok };
  });

  app.post("/v1/telemetry", { schema: { hide: true } }, async (req, reply) => {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== "object") throw new ApiError(400, "invalid_request", "telemetry sample must be an object");
    await pool.query("INSERT INTO client_telemetry (sample) VALUES ($1)", [body]);
    return reply.code(204).send();
  });

  // live workflow progress for one project: the server pushes stage/agent events while a run is in flight
  app.get("/v1/projects/:id/stream", { websocket: true, schema: { hide: true } }, (socket, req) => {
    const id = (req.params as { id: string }).id;
    wsClients++;
    const send = (m: unknown) => { try { socket.send(JSON.stringify(m)); } catch { /* closed */ } };
    const set = streams.get(id) ?? new Set(); set.add(send); streams.set(id, set);
    send({ type: "hello", project: id });
    socket.on("close", () => { set.delete(send); wsClients--; });
  });
  return app;
}

const rowToInvocation = (x: Record<string, unknown>): Invocation => ({ id: x.id as string, tenant_id: x.tenant_id as string, workflow_name: x.workflow_name as string, workflow_run_id: x.workflow_run_id as string, agent_name: x.agent_name as string, model_alias: x.model_alias as Invocation["model_alias"], effort: x.effort as Invocation["effort"], prompt_version: x.prompt_version as string, started_at: new Date(x.started_at as string).toISOString(), completed_at: new Date(x.completed_at as string).toISOString(), input_tokens: Number(x.input_tokens), output_tokens: Number(x.output_tokens), estimated_cost_usd: Number(x.estimated_cost_usd), latency_ms: Number(x.latency_ms), retry_count: Number(x.retry_count), status: x.status as Invocation["status"], error_code: (x.error_code as string) ?? null, result_hash: (x.result_hash as string) ?? null, escalated_from: (x.escalated_from as Invocation["escalated_from"]) ?? null });
/** Which application agent produced a finding (for the persisted agent_name column). */
const agentFor = (f: { id: string; type: string }) => f.id.startsWith("challenge") ? "evidence-critic" : f.id.startsWith("cohort") ? "cohort-agent" : f.id.startsWith("gen-") ? "genomics-agent" : f.id.startsWith("drug-") ? "drug-evidence-agent" : f.id.startsWith("trial-") ? "trial-agent" : f.id.startsWith("lit-") ? "literature-agent" : "research-synthesizer";
