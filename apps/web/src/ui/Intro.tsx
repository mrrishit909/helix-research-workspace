"use client";
// The public story, four chapters long, scrolled over the molecular scene: helix, gene, protein, pathway. Numbers are counted
// from the loaded corpus and the cost baseline that ships with it.
import { useEffect, useRef, useState } from "react";
import { get, runResearch, send, useApp } from "../store.ts";
import { introScroll } from "../scene/Scene.tsx";
import { n, usd } from "./fmt.ts";

type Base = { totalCostUsd: number; rawCorpusTokens: number; synthesisInputTokens: number; findings: number; claims: number; challenged: number; papers: number; duplicatesRemoved: number; cohortRecords: number };

export default function Intro() {
  const ref = useRef<HTMLDivElement>(null);
  const corpus = useApp((s) => s.corpus);
  const ready = useApp((s) => s.load.status === "ready");
  const view = useApp((s) => s.view);
  const [base, setBase] = useState<Base | null>(null);
  useEffect(() => { fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/data/cost-baseline.json`).then((r) => r.json()).then(setBase).catch(() => {}); }, []);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const onScroll = () => {
      const secs = [...el.querySelectorAll<HTMLElement>("[data-chapter]")];
      const mid = el.scrollTop + el.clientHeight * 0.5;
      let f = 0;
      secs.forEach((s, i) => { const top = s.offsetTop, h = s.offsetHeight; if (mid >= top) f = Math.min(3, i + Math.min(1, (mid - top) / h)); });
      introScroll.f = Math.max(0, f - 0.5);
      const chapter = Math.min(3, Math.round(introScroll.f));
      if (get().view !== `intro${chapter}`) send({ type: "CHAPTER", n: chapter });
    };
    el.addEventListener("scroll", onScroll, { passive: true }); onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  const ev = corpus?.evidence ?? [];
  const papers = ev.filter((e) => e.type === "paper").length, trials = ev.filter((e) => e.type === "trial").length;
  const go = (k: number) => ref.current?.querySelectorAll<HTMLElement>("[data-chapter]")[k]?.scrollIntoView({ behavior: get().reduced ? "auto" : "smooth" });
  return (
    <div className="intro" ref={ref} aria-label="Introduction" hidden={!view.startsWith("intro")}>
      <section data-chapter="0" className="chapter">
        <p className="kicker">HELIX · precision-medicine research workspace</p>
        <h1>Every claim should be able to show its source.</h1>
        <p>{ready ? n(ev.length) : "519"} evidence items (papers, trials, annotations, assays) and {ready ? n(corpus?.cohort.length ?? 0) : "3,000"} de-identified registry records on one invented disease. Seven agents work a research question; none of them can say anything the evidence does not carry. Scroll.</p>
        <p className="badge-line"><span className="badge">SYNTHETIC DATA</span><span className="badge ro">RESEARCH ONLY</span> No diagnosis, no treatment advice. The disease, gene, drug, papers and patients are invented; no model is called.</p>
        <button className="ghost" onClick={() => go(1)}>Start</button>
      </section>
      <section data-chapter="1" className="chapter">
        <h2>From the genome: one variant in one gene.</h2>
        <p>SLC9X4 p.R412Q is a missense change in exon 10 of 14, in the ninth transmembrane helix. Of {ready ? n(papers) : "—"} papers, {base ? n(base.papers) : "58"} mention this disease or variant, and {base ? n(base.duplicatesRemoved) : "26"} of those are a preprint of a paper already counted. A cheap agent removes them first.</p>
      </section>
      <section data-chapter="2" className="chapter">
        <h2>To the protein, and what it does to the drug.</h2>
        <p>The variant sits in the transporter's ninth helix and cuts its activity to about 40% of wild type. Veltrazine restores heterozygous models but not homozygous ones. A genomics agent and a drug-evidence agent say so, each with the assay or paper behind it.</p>
        <ul className="facts">
          <li><b>haiku</b> literature and trials</li>
          <li><b>sonnet</b> cohort statistics, genomics, drug evidence</li>
          <li><b>opus</b> the critic and the synthesizer, on {base ? n(base.synthesisInputTokens) : "7,170"} tokens of findings, not {base ? n(base.rawCorpusTokens) : "206,585"} of corpus</li>
        </ul>
      </section>
      <section data-chapter="3" className="chapter">
        <h2>A pathway of claims, and a critic that looks for the contradiction.</h2>
        <p>Eight small studies say carriers respond better. One randomized substudy of 640 patients says they do not. The graph grows as agents return; when the critic applies the trial, the association edge turns red. {base ? n(base.claims) : "7"} claims, {base ? n(base.challenged) : "3"} flagged, {base ? usd(base.totalCostUsd) : "$0.62"} a run at list prices.</p>
        <div className="cta">
          <button className="primary" onClick={() => send({ type: "ENTER" })}>Open the workspace</button>
          <button className="ghost" onClick={() => { send({ type: "ENTER" }); runResearch(); }}>Research the question now</button>
        </div>
      </section>
    </div>
  );
}
