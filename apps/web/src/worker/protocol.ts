// Messages between the page and the research worker. The worker runs the same `research()` workflow as the API, on the bundled
// synthetic corpus, with simulated provider latency scaled so each agent is visible for a moment.
import type { Corpus, ResearchResult, WorkflowProgress } from "@helix/domain";
import type { Fault } from "@helix/agents";

export type ToWorker =
  | { type: "init"; corpus: Corpus }
  | { type: "research"; id: number; runId: string; question: string; faults: Fault[]; latencyScale: number };

export type FromWorker =
  | { type: "ready"; n: number; ms: number }
  | { type: "progress"; id: number; progress: WorkflowProgress }
  | { type: "research"; id: number; result: ResearchResult; fallback: string[] }
  | { type: "error"; id: number; message: string };
