// API contract, authorization matrix, tenant isolation, idempotency, rate limits, the workflow through the API with
// persisted Appendix C telemetry, chaos faults, the researcher-review gate, and the WebSocket progress stream. Every 2xx/4xx
// body is validated against the OpenAPI document the server publishes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Ajv } from "ajv";
import pg from "pg";
import WebSocket from "ws";
import { migrate } from "../src/migrate.ts";
import { DEMO_PROJECT, seed } from "../src/seed.ts";
import { build } from "../src/server.ts";
import { pool } from "../src/db.ts";

type App = Awaited<ReturnType<typeof build>>;
let app: App;
let spec: { paths: Record<string, Record<string, { responses: Record<string, { content?: { "application/json"?: { schema: object } } }> }>> };
const ajv = new Ajv({ strict: false, allErrors: true });
ajv.addFormat("uuid", /^[0-9a-f-]{36}$/).addFormat("date-time", (s: string) => !Number.isNaN(Date.parse(s)));
const OP = { authorization: "Bearer larkspur-researcher-demo" }, VIEW = { authorization: "Bearer larkspur-viewer-demo" }, OTHER = { authorization: "Bearer halvard-researcher-demo" };
const PRJ = DEMO_PROJECT;

async function call(method: "GET" | "POST", url: string, headers: Record<string, string> = {}, body?: unknown, route?: string) {
  const r = await app.inject({ method, url, headers: body ? { "content-type": "application/json", ...headers } : headers, payload: body ? JSON.stringify(body) : undefined });
  const path = route ?? url.split("?")[0];
  const schema = spec.paths[path]?.[method.toLowerCase()]?.responses?.[String(r.statusCode)]?.content?.["application/json"]?.schema;
  if (schema && r.headers["content-type"]?.toString().includes("json")) {
    const ok = ajv.validate(schema, r.json());
    if (!ok) throw new Error(`${method} ${url} ${r.statusCode} does not match its OpenAPI schema: ${ajv.errorsText()}`);
  }
  return r;
}
const RUN = (id: string, key: string, h = OP, body?: unknown) => call("POST", `/v1/projects/${id}/research`, { ...h, "idempotency-key": key }, body ?? {}, "/v1/projects/{id}/research");

beforeAll(async () => {
  await migrate();
  await seed(undefined, true);
  app = await build({ logger: false, rateLimit: 60, latencyScale: 0 });
  await app.ready();
  spec = app.swagger() as unknown as typeof spec;
}, 120_000);
afterAll(async () => { await app.close(); await pool.end(); });

describe("OpenAPI document", () => {
  it("is 3.1, covers the blueprint's contract and publishes the agent contract schema", () => {
    const s = app.swagger() as { openapi: string; paths: Record<string, unknown>; components: { schemas: Record<string, unknown> } };
    expect(s.openapi).toBe("3.1.0");
    for (const p of ["/v1/projects", "/v1/corpus", "/v1/projects/{id}", "/v1/projects/{id}/graph", "/v1/projects/{id}/findings", "/v1/evidence/{id}", "/v1/projects/{id}/research", "/v1/projects/{id}/critique", "/v1/projects/{id}/approve", "/v1/projects/{id}/agent-map", "/v1/costs"]) expect(Object.keys(s.paths)).toContain(p);
    expect(s.components.schemas.AgentResult).toBeTruthy();
  });
});

describe("authorization matrix and tenant isolation", () => {
  it("needs a token; unknown tokens are rejected; viewers read but cannot change", async () => {
    expect((await call("GET", "/v1/projects")).statusCode).toBe(401);
    expect((await call("GET", "/v1/projects", { authorization: "Bearer nope" })).statusCode).toBe(401);
    const r = await call("GET", "/v1/projects", VIEW);
    expect(r.json().items).toHaveLength(1);
    expect(r.json().items[0].id).toBe(PRJ);
    expect((await RUN(PRJ, "viewer-run-0001", VIEW)).statusCode).toBe(403);
  });
  it("another tenant cannot see, run or guess Larkspur's project, evidence or costs", async () => {
    expect((await call("GET", "/v1/projects", OTHER)).json().items).toHaveLength(0);
    expect((await call("GET", `/v1/projects/${PRJ}`, OTHER, undefined, "/v1/projects/{id}")).statusCode).toBe(404);
    expect((await call("GET", `/v1/projects/${PRJ.slice(0, 8)}`, OTHER, undefined, "/v1/projects/{id}")).statusCode).toBe(404);
    expect((await RUN(PRJ, "tenant-escape-1", OTHER)).statusCode).toBe(404);
    const c = (await call("GET", "/v1/corpus", OTHER)).json();
    expect(c.evidence).toHaveLength(0); expect(c.cohort).toHaveLength(0);
    expect((await call("GET", "/v1/costs", OTHER)).json().invocations).toBe(0);
  });
  it("row-level security holds for a WHERE-less query and a cross-tenant insert, with an empty app.tenant", async () => {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgresql://helix_app:app-dev-only@127.0.0.1:55560/helix" });
    await c.connect();
    expect((await c.query("SELECT count(*)::int n FROM evidence_items")).rows[0].n).toBe(0);
    expect((await c.query("SELECT count(*)::int n FROM cohort_records")).rows[0].n).toBe(0);
    const halvard = (await c.query("SELECT id FROM organizations WHERE slug = 'halvard'")).rows[0].id;
    await c.query("BEGIN"); await c.query("SELECT set_config('app.tenant', $1, true)", [halvard]);
    expect((await c.query("SELECT count(*)::int n FROM agent_invocations")).rows[0].n).toBe(0);
    await expect(c.query("INSERT INTO research_projects (id, tenant_id, title, question) SELECT gen_random_uuid(), id, 'x', 'y' FROM organizations WHERE slug = 'larkspur'")).rejects.toThrow(/row-level security/);
    await c.query("ROLLBACK"); await c.end();
  });
  it("the cohort table holds no identifiers: age bands, coded genotype, site; nothing else", async () => {
    const r = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'cohort_records' ORDER BY column_name");
    expect(r.rows.map((x) => x.column_name)).toEqual(["age_band", "disease", "followup_months", "genotype", "id", "responder", "sex", "site", "tenant_id", "treated"]);
  });
});

describe("the workflow through the API", () => {
  it("researches the seeded project: routes by tier, escalates once, persists findings, edges, the report and Appendix C rows", async () => {
    const r = await RUN(PRJ, "run-key-0001");
    expect(r.statusCode).toBe(201);
    const b = r.json();
    expect(b).toMatchObject({ status: "complete", findings: 45, claims: 7, challenged: 3 });
    expect(b.costUsd).toBeLessThan(1);
    expect(b.escalations).toEqual({ haikuToSonnet: 0, sonnetToOpus: 1, rate: 0.143 });
    expect(b.synthesisInputTokens).toBeLessThan(b.rawCorpusTokens * 0.05);
    const p = (await call("GET", `/v1/projects/${PRJ}`, OP, undefined, "/v1/projects/{id}")).json();
    expect(p).toMatchObject({ status: "running", lastRunId: b.runId });
    expect(p.brief.claims).toHaveLength(7);
    const g = (await call("GET", `/v1/projects/${PRJ}/graph`, OP, undefined, "/v1/projects/{id}/graph")).json();
    expect(g.edges.length).toBe(23); expect(g.entities.length).toBeGreaterThan(15);
    expect(g.edges.filter((e: { state: string }) => e.state !== "supported").map((e: { relation: string; state: string }) => `${e.relation}:${e.state}`).sort()).toEqual(["causes:contradicted", "modifies_response_to:contradicted"]);
    const f = (await call("GET", `/v1/projects/${PRJ}/findings`, OP, undefined, "/v1/projects/{id}/findings")).json();
    expect(f.findings).toHaveLength(45); expect(f.evidence.length).toBeGreaterThan(30);
    const m = (await call("GET", `/v1/projects/${PRJ}/agent-map`, OP, undefined, "/v1/projects/{id}/agent-map")).json();
    expect(m.runId).toBe(b.runId);
    expect(m.invocations.map((i: { agent_name: string; model_alias: string }) => `${i.agent_name}@${i.model_alias}`)).toEqual(["literature-agent@haiku", "cohort-agent@sonnet", "genomics-agent@sonnet", "trial-agent@haiku", "drug-evidence-agent@sonnet", "cohort-agent@opus", "evidence-critic@opus", "research-synthesizer@opus"]);
    expect(m.summary.totalCostUsd).toBeCloseTo(b.costUsd, 5);
    const costs = (await call("GET", "/v1/costs", OP)).json();
    expect(costs.runs).toBe(1); expect(costs.byModel.opus.calls).toBe(3);
    expect((await call("GET", `/v1/projects/${PRJ}/agent-map`, VIEW, undefined, "/v1/projects/{id}/agent-map")).json().invocations).toHaveLength(8);
    expect((await call("GET", `/v1/projects/${PRJ}/agent-map`, OTHER, undefined, "/v1/projects/{id}/agent-map")).statusCode).toBe(404);
  });
  it("every claim's evidence ids resolve to stored evidence items with a citation and a source URI", async () => {
    const p = (await call("GET", `/v1/projects/${PRJ}`, OP, undefined, "/v1/projects/{id}")).json();
    const claim = p.brief.claims.find((c: { kind: string }) => c.kind === "trial_evidence");
    const e = (await call("GET", `/v1/evidence/${claim.evidence[0]}`, OP, undefined, "/v1/evidence/{id}")).json();
    expect(e.citation).toMatch(/VELA-2|Genotype-stratified/); expect(e.sourceUri).toMatch(/^https:\/\//); expect(e.studyType).toBe("rct");
    expect((await call("GET", `/v1/evidence/${claim.evidence[0]}`, OTHER, undefined, "/v1/evidence/{id}")).statusCode).toBe(404);
  });
  it("requires an Idempotency-Key, replays the same request, rejects a reused key with a different body", async () => {
    expect((await call("POST", `/v1/projects/${PRJ}/research`, OP, {}, "/v1/projects/{id}/research")).statusCode).toBe(400);
    const again = await RUN(PRJ, "run-key-0001");
    expect(again.statusCode).toBe(201); expect(again.headers["idempotent-replayed"]).toBe("true");
    expect((await RUN(PRJ, "run-key-0001", OP, { faults: [{ code: "timeout", remaining: 1 }] })).statusCode).toBe(409);
    expect((await call("GET", "/v1/costs", OP)).json().runs).toBe(1);
  });
  it("chaos through the API: a provider outage on one agent gives a partial run that still synthesizes", async () => {
    const r = await RUN(PRJ, "run-key-chaos-1", OP, { faults: [{ code: "provider_error", agent: "genomics-agent", remaining: 50 }] });
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe("partial");
    expect(r.json().findings).toBeLessThan(45);
    const m = (await call("GET", `/v1/projects/${PRJ}/agent-map`, OP, undefined, "/v1/projects/{id}/agent-map")).json();
    expect(m.invocations.filter((i: { agent_name: string; status: string }) => i.agent_name === "genomics-agent").every((i: { status: string }) => i.status === "failed")).toBe(true);
    expect(m.summary.retries.byError.provider_error).toBeGreaterThanOrEqual(2);
    expect((await RUN(PRJ, "run-key-0002")).json().status).toBe("complete");
  });
  it("a free-text question changes the concepts; a question naming nothing falls back to the demo concepts and says so", async () => {
    const r = await RUN(PRJ, "run-key-q-0001", OP, { question: "What does the evidence say about this compound in general?" });
    expect(r.statusCode).toBe(201);
    expect(r.json().questionFallback).toEqual(["disease", "variant", "compound"]);
    expect((await RUN(PRJ, "run-key-q-0002", OP, { question: "short" })).statusCode).toBe(400);
    expect((await RUN(PRJ, "run-key-0003", OP, { question: "Does the SLC9X4 p.R412Q variant change the response to veltrazine in Hartwell syndrome?" })).json().questionFallback).toEqual([]);
  });
  it("the critic can be re-run; approval is gated on contradicted claims; the brief is exported with disclaimer and provenance, and audited", async () => {
    const ch = await call("POST", `/v1/projects/${PRJ}/critique`, { ...OP, "idempotency-key": "critique-0001" }, {}, "/v1/projects/{id}/critique");
    expect(ch.statusCode).toBe(201);
    expect(ch.json().challenges.filter((c: { verdict: string }) => c.verdict === "contradicted")).toHaveLength(8);
    const blocked = await call("POST", `/v1/projects/${PRJ}/approve`, { ...OP, "idempotency-key": "approve-0001" }, {}, "/v1/projects/{id}/approve");
    expect(blocked.statusCode).toBe(409); expect(blocked.json().error.code).toBe("contradicted_claims");
    expect((await call("POST", `/v1/projects/${PRJ}/approve`, { ...VIEW, "idempotency-key": "approve-0002" }, { acceptContradicted: true }, "/v1/projects/{id}/approve")).statusCode).toBe(403);
    const ok = await call("POST", `/v1/projects/${PRJ}/approve`, { ...OP, "idempotency-key": "approve-0003" }, { acceptContradicted: true, note: "association flagged; await SYN-VELA-3" }, "/v1/projects/{id}/approve");
    expect(ok.statusCode).toBe(201);
    const md = ok.json().briefMarkdown as string;
    expect(md).toContain("Research-only synthesis of synthetic evidence. Not a diagnosis");
    expect(md).toContain("## Provenance"); expect(md).toContain("**contradicted**"); expect(md).toContain("https://doi.example/");
    expect((await call("GET", `/v1/projects/${PRJ}`, OP, undefined, "/v1/projects/{id}")).json().status).toBe("approved");
    const audit = (await call("GET", "/v1/audit", OP)).json();
    expect(audit.chainValid).toBe(true);
    expect(audit.items.map((i: { action: string }) => i.action)).toEqual(expect.arrayContaining(["project.research", "project.critique", "project.approve"]));
    expect((await call("GET", "/v1/audit", OTHER)).json().items).toHaveLength(0);
    const rep = await pool.query("SELECT count(*)::int n FROM synthesis_reports r JOIN organizations o ON o.id = r.tenant_id").catch(() => null);
    void rep;
  });
  it("opens projects idempotently; a malformed project is refused; pagination returns a cursor", async () => {
    const r = await call("POST", "/v1/projects", { ...OP, "idempotency-key": "open-0001" }, { title: "Second synthetic question", question: "Does cordamab help in Hartwell syndrome?" });
    expect(r.statusCode).toBe(201); expect(r.json().status).toBe("open");
    expect((await call("POST", "/v1/projects", { ...OP, "idempotency-key": "open-0002" }, { title: "x", question: "y" })).statusCode).toBe(400);
    expect((await call("GET", "/v1/projects?limit=1", OP, undefined, "/v1/projects")).json().nextCursor).toBeTruthy();
  });
  it("simulated outage of the evidence store is a structured 503; trace ids propagate; 429 carries RateLimit headers", async () => {
    const o = await call("GET", "/v1/corpus?simulate=outage", { ...OP, traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01" }, undefined, "/v1/corpus");
    expect(o.statusCode).toBe(503); expect(o.json().error).toMatchObject({ code: "corpus_unavailable", traceId: "0123456789abcdef0123456789abcdef" });
    expect(o.headers.traceparent).toMatch(/^00-0123456789abcdef0123456789abcdef-/);
    let last = 200, limited = false;
    for (let i = 0; i < 80 && !limited; i++) { const r = await app.inject({ method: "GET", url: "/healthz", headers: { authorization: "Bearer halvard-researcher-demo" } }); last = r.statusCode; if (last === 429) { limited = true; expect(r.headers["retry-after"]).toBeTruthy(); expect(r.headers["ratelimit-remaining"]).toBe("0"); } }
    expect(limited).toBe(true);
  });
  it("streams workflow progress over the WebSocket while a run is in flight", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address() as { port: number };
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/v1/projects/${PRJ}/stream`);
    const msgs: { type: string; stage?: string }[] = [];
    ws.on("message", (m) => msgs.push(JSON.parse(String(m))));
    await new Promise<void>((ok) => { ws.on("open", () => ok()); });
    await expect.poll(() => msgs.length).toBeGreaterThan(0);
    await RUN(PRJ, "run-key-ws-0001");
    await new Promise((r) => setTimeout(r, 100));
    ws.close();
    expect(msgs[0]).toEqual({ type: "hello", project: PRJ });
    expect(msgs.filter((m) => m.type === "progress").map((m) => m.stage)).toEqual(expect.arrayContaining(["retrieve", "agents", "graph", "critic", "synthesize", "done"]));
    expect(msgs.at(-1)).toMatchObject({ type: "status", status: "done" });
  });
});
