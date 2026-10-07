// Runs the multi-agent workflow off the main thread so the scene keeps rendering while agents work.
import { conceptsFor, research, type Corpus } from "@helix/domain";
import type { FromWorker, ToWorker } from "./protocol.ts";

let corpus: Corpus | null = null;
const cache = new Map();
const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === "init") { const t0 = performance.now(); corpus = m.corpus; post({ type: "ready", n: corpus.evidence.length, ms: performance.now() - t0 }); return; }
  if (m.type === "research") {
    if (!corpus) return post({ type: "error", id: m.id, message: "no corpus loaded" });
    try {
      const { concepts, fallback } = conceptsFor(m.question, corpus);
      const result = await research({ ...corpus, question: { text: m.question, concepts } }, { runId: m.runId, latencyScale: m.latencyScale, faults: m.faults, cache, onProgress: (progress) => post({ type: "progress", id: m.id, progress }) });
      post({ type: "research", id: m.id, result, fallback });
    } catch (e) { post({ type: "error", id: m.id, message: (e as Error).message }); }
  }
};
