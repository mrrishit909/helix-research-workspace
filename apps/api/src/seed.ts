// Loads the synthetic corpus (data/fixtures, made by data/simulators/generate.ts) into Postgres as the owner. Idempotent:
// `make reset` truncates first. Demo tokens are local-only and printed in the README.
import { readFileSync } from "node:fs";
import pg from "pg";
import { uuidFor, type Corpus } from "../../../packages/domain/src/index.ts";
import { sha256 } from "./db.ts";

export const ORGS = [
  { id: uuidFor(9, 1), slug: "larkspur", name: "Larkspur Institute (synthetic)", plan: "enterprise" },
  { id: uuidFor(9, 2), slug: "halvard", name: "Halvard Labs (synthetic)", plan: "operator_pro" },
] as const;
export const TOKENS = [
  { token: "larkspur-researcher-demo", org: "larkspur", role: "operator" },
  { token: "larkspur-viewer-demo", org: "larkspur", role: "viewer" },
  { token: "halvard-researcher-demo", org: "halvard", role: "operator" },
] as const;
export const DEMO_PROJECT = uuidFor(8, 1);

export async function seed(url = process.env.OWNER_DATABASE_URL ?? "postgresql://helix:owner-dev-only@127.0.0.1:55560/helix", reset = false) {
  const sc: Corpus = JSON.parse(readFileSync(new URL("../../../data/fixtures/scenario.json", import.meta.url), "utf8"));
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query("BEGIN");
  if (reset) await c.query("TRUNCATE evidence_edges, synthesis_reports, findings, agent_invocations, evidence_items, cohort_records, biomedical_entities, research_projects, api_tokens, idempotency_keys, audit_log, client_telemetry, organizations CASCADE");
  const have = (await c.query("SELECT count(*)::int AS n FROM evidence_items")).rows[0].n;
  if (have > 0 && !reset) { await c.query("ROLLBACK"); await c.end(); console.log(JSON.stringify({ msg: "already seeded", evidence: have })); return; }
  for (const o of ORGS) await c.query("INSERT INTO organizations (id, slug, name, plan) VALUES ($1,$2,$3,$4)", [o.id, o.slug, o.name, o.plan]);
  for (const t of TOKENS) await c.query("INSERT INTO api_tokens (token_sha256, organization_id, role, label) VALUES ($1,$2,$3,$4)", [sha256(t.token), ORGS.find((o) => o.slug === t.org)!.id, t.role, t.token]);
  const tenant = ORGS[0].id, E = sc.entities;
  await c.query("INSERT INTO research_projects (id, tenant_id, title, question, status, created_by) VALUES ($1,$2,$3,$4,'open','seed')", [DEMO_PROJECT, tenant, "SLC9X4 p.R412Q and veltrazine response (synthetic)", sc.question.text]);
  await c.query(`INSERT INTO biomedical_entities (id, tenant_id, entity_type, canonical_id, name, attributes, layer)
    SELECT u.id, $1, u.t, u.k, u.n, u.a::jsonb, u.l FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[]) AS u(id, t, k, n, a, l)`,
    [tenant, E.map((e) => e.id), E.map((e) => e.type), E.map((e) => e.key), E.map((e) => e.name), E.map((e) => JSON.stringify(e.attrs)), E.map((e) => e.layer)]);
  const V = sc.evidence;
  for (let k = 0; k < V.length; k += 200) {
    const ch = V.slice(k, k + 200);
    await c.query(`INSERT INTO evidence_items (id, tenant_id, project_id, evidence_type, source_uri, citation_text, extracted_claims, metadata)
      SELECT u.id, $1, $2, u.t, u.s, u.c, u.x::jsonb, u.m::jsonb FROM unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]) AS u(id, t, s, c, x, m)`,
      [tenant, DEMO_PROJECT, ch.map((e) => e.id), ch.map((e) => e.type), ch.map((e) => e.sourceUri), ch.map((e) => e.citation), ch.map((e) => JSON.stringify(e.claims)),
        ch.map((e) => JSON.stringify({ ...e.metadata, year: e.year, entities: e.entities, title: e.title ?? null, abstract: e.abstract ?? null, studyType: e.studyType ?? null, n: e.n ?? null, funding: e.funding ?? null }))]);
  }
  for (let k = 0; k < sc.cohort.length; k += 1000) {
    const ch = sc.cohort.slice(k, k + 1000);
    await c.query(`INSERT INTO cohort_records (id, tenant_id, disease, age_band, sex, genotype, treated, responder, followup_months, site)
      SELECT u.id, $1, u.disease, u.age_band, u.sex, u.genotype, u.treated, u.responder, u.followup, u.site FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::bool[], $8::bool[], $9::int[], $10::text[]) AS u(id, disease, age_band, sex, genotype, treated, responder, followup, site)`,
      [tenant, ch.map((r) => r.id), ch.map((r) => r.disease), ch.map((r) => r.ageBand), ch.map((r) => r.sex), ch.map((r) => r.genotype), ch.map((r) => r.treated), ch.map((r) => r.responder), ch.map((r) => r.followupMonths), ch.map((r) => r.site)]);
  }
  await c.query("COMMIT");
  await c.end();
  console.log(JSON.stringify({ msg: "seeded", entities: E.length, evidence: V.length, cohort: sc.cohort.length, project: DEMO_PROJECT }));
}

if (import.meta.url === `file://${process.argv[1]}`) await seed(undefined, process.argv.includes("--reset"));
