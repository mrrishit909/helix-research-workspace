export type EntityType = "disease" | "gene" | "variant" | "protein" | "pathway" | "compound" | "phenotype" | "trial" | "cohort";
/** layer: 0 genome (disease, gene, variant), 1 molecular (protein, pathway), 2 clinical (compound, phenotype), 3 sources (trial, cohort) */
export interface Entity { id: string; type: EntityType; key: string; name: string; attrs: Record<string, string | number | boolean>; layer: 0 | 1 | 2 | 3 }

export type StudyType = "rct" | "observational" | "case_series" | "preclinical" | "review";
export type Direction = "increase" | "decrease" | "none";
/** A structured statement a source makes: subject --relation--> object, with its direction and effect size. */
export interface ExtractedClaim { subject: string; relation: string; object: string; direction: Direction; effect?: number; ci?: [number, number]; p?: number; n?: number }

export type EvidenceType = "paper" | "trial" | "annotation" | "bioactivity" | "cohort";
export interface EvidenceItem {
  id: string;
  type: EvidenceType;
  sourceUri: string;
  citation: string;        // human-readable citation text
  year: number;
  entities: string[];      // entity ids the item mentions
  claims: ExtractedClaim[];
  metadata: Record<string, string | number | boolean | null>;
  /** papers only */
  title?: string;
  abstract?: string;
  studyType?: StudyType;
  n?: number;
  funding?: "public" | "industry" | "none";
}

/** One de-identified registry record: age bands and no identifiers, by construction. */
export interface CohortRecord { id: string; disease: string; ageBand: "18-39" | "40-59" | "60+"; sex: "F" | "M"; genotype: "WT" | "HET" | "HOM"; treated: boolean; responder: boolean; followupMonths: number; site: string }

export interface Corpus {
  version: string;
  seed: number;
  tenant: { slug: string; name: string };
  question: { text: string; concepts: string[] };   // concepts = entity ids the question names
  entities: Entity[];
  evidence: EvidenceItem[];
  cohort: CohortRecord[];
  /** what the generator planted, for tests and the recording; the agents never read it */
  planted: { contradiction: [string, string]; duplicates: number; injection: string; causalOverreach: string; homozygousNoRescue: string[] };
}

export interface Edge { source: string; target: string; relation: string; direction: Direction; confidence: number; evidence: string[]; state: "supported" | "contradicted" | "weak" }

export type Grade = "high" | "moderate" | "low" | "very_low";
export interface Claim { id: string; kind: string; text: string; evidence: string[]; basis: string[]; findingIds: string[]; grade: Grade; verdict: "supported" | "contradicted" | "weak" | "unsupported" }

export interface Challenge { findingId: string; verdict: "supported" | "contradicted" | "weak" | "unsupported"; reason: string; missingEvidence: string[]; request: string; contradictedBy: string[] }

export interface ResearchBrief {
  title: string;
  question: string;
  disclaimer: string;
  confidence: number;
  summary: string[];
  claims: Claim[];
  contradictions: { claimId: string; against: string[]; text: string }[];
  uncertainty: { claimId: string; grade: Grade; why: string }[];
  openQuestions: string[];
  provenance: { claimId: string; evidence: string[] }[];
  impact: { papers: number; trials: number; cohortRecords: number; entities: number; duplicatesRemoved: number };
}
