-- HELIX domain tables (blueprint 04 section 7) plus findings, the cohort registry and Appendix C agent telemetry, with tenant_id,
-- audit timestamps and row-level security on everything that belongs to one organization.
CREATE TABLE research_projects (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','running','reviewed','approved')),  -- (+)
  brief JSONB,                     -- (+) the synthesizer's structured report
  review JSONB,                    -- (+) critic challenges
  approval JSONB,                  -- (+) who reviewed, when, exported brief hash
  last_run_id UUID,                -- (+)
  created_by TEXT,
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX projects_tenant_created ON research_projects (tenant_id, created_at DESC);

CREATE TABLE biomedical_entities (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  entity_type TEXT NOT NULL,
  canonical_id TEXT NOT NULL,
  name TEXT NOT NULL,
  attributes JSONB,
  layer INT,                       -- (+) rendering layer 0..3
  UNIQUE(tenant_id, entity_type, canonical_id)
);

CREATE TABLE evidence_items (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  project_id UUID REFERENCES research_projects(id),
  evidence_type TEXT NOT NULL,
  source_uri TEXT NOT NULL,
  citation_text TEXT NOT NULL,
  extracted_claims JSONB,
  metadata JSONB,                  -- carries year, entities, study design; the corpus item as a whole
  ingested_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX evidence_tenant_type ON evidence_items (tenant_id, evidence_type);

CREATE TABLE cohort_records (       -- (+) de-identified registry rows: age bands only, no identifiers
  id TEXT NOT NULL,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  disease TEXT NOT NULL, age_band TEXT NOT NULL, sex TEXT NOT NULL, genotype TEXT NOT NULL,
  treated BOOLEAN NOT NULL, responder BOOLEAN NOT NULL, followup_months INT NOT NULL, site TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE findings (              -- (+) what each agent returned, validated against the contract before it lands here
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),
  project_id UUID REFERENCES research_projects(id),
  run_id UUID,
  agent_name TEXT NOT NULL,
  finding_type TEXT NOT NULL,
  confidence DOUBLE PRECISION,
  summary TEXT NOT NULL,
  evidence_item_ids UUID[] NOT NULL,
  structured_output JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX findings_project ON findings (project_id);

CREATE TABLE evidence_edges (
  project_id UUID REFERENCES research_projects(id),
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  source_entity_id UUID REFERENCES biomedical_entities(id),
  target_entity_id UUID REFERENCES biomedical_entities(id),
  relation_type TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'increase',              -- (+)
  state TEXT NOT NULL DEFAULT 'supported',                 -- (+) supported | contradicted | weak
  evidence_item_ids UUID[] NOT NULL,                       -- (+) one edge, many items
  confidence DOUBLE PRECISION,
  PRIMARY KEY(project_id, source_entity_id, target_entity_id, relation_type, direction)
);

CREATE TABLE synthesis_reports (
  id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES organizations(id),   -- (+)
  project_id UUID REFERENCES research_projects(id),
  version INT NOT NULL,
  structured_report JSONB NOT NULL,
  approved_by TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (project_id, version)
);

-- Appendix C, as written
CREATE TABLE agent_invocations (
  id UUID PRIMARY KEY,
  tenant_id UUID,
  workflow_name TEXT NOT NULL,
  workflow_run_id UUID NOT NULL,
  agent_name TEXT NOT NULL,
  model_alias TEXT NOT NULL,
  effort TEXT,
  prompt_version TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  input_tokens BIGINT,
  output_tokens BIGINT,
  estimated_cost_usd NUMERIC,
  latency_ms BIGINT,
  retry_count INT DEFAULT 0,
  status TEXT,
  error_code TEXT,
  result_hash TEXT,
  escalated_from TEXT
);
CREATE INDEX idx_agent_invocations_run ON agent_invocations(workflow_run_id, started_at);
CREATE INDEX idx_agent_invocations_cost ON agent_invocations(agent_name, model_alias, started_at);

CREATE TABLE client_telemetry (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), sample JSONB NOT NULL);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'helix_app') THEN CREATE ROLE helix_app LOGIN PASSWORD 'app-dev-only'; END IF;
END $$;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO helix_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO helix_app;
REVOKE UPDATE, DELETE ON audit_log FROM helix_app;
REVOKE UPDATE, DELETE ON agent_invocations FROM helix_app;
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['research_projects','biomedical_entities','evidence_items','cohort_records','findings','evidence_edges','synthesis_reports','agent_invocations','audit_log','idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant'', true), '''')::uuid)', t);
  END LOOP;
END $$;
