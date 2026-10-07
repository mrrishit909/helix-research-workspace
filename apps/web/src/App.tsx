"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "@helix/motion";
import { DEFAULT_QUESTION, get, jump, loadCorpus, runResearch, selectClaim, selectEntity, send, set, setWorkspace, useApp } from "./store.ts";
import { readLink, writeLink } from "./url.ts";
import { isIntro } from "./journey.ts";
import { telemetry } from "./runtime.ts";
import Intro from "./ui/Intro.tsx";
import { Banner, ClaimsPanel, Inspector, QuestionBar, StageBar, Timeline, TopBar } from "./ui/Sandbox.tsx";
import { ApproveDialog, Help, Palette } from "./ui/Dialogs.tsx";
import ListView from "./ui/ListView.tsx";
import { CohortView, LiteratureView } from "./ui/Workspaces.tsx";
import AgentMap from "./ui/AgentMap.tsx";
import Costs from "./ui/Costs.tsx";
import Hud from "./ui/Hud.tsx";

const Scene = dynamic(() => import("./scene/Scene.tsx"), { ssr: false });

function hasWebGL() { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } }

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || (e.target as HTMLElement)?.closest?.("dialog")) return;
      const s = get();
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || e.key === "/") { e.preventDefault(); set({ palette: true }); return; }
      if (isIntro(s.view) || e.altKey || e.metaKey || e.ctrlKey) return;
      const ids = s.brief ? s.brief.claims.map((c) => c.id) : s.findings.map((f) => f.id);
      const at = ids.indexOf(s.selectedClaim ?? "");
      switch (e.key) {
        case " ": e.preventDefault(); set({ playing: !s.playing, motionPaused: false }); break;
        case "ArrowRight": jump(Math.round(s.year) + (e.shiftKey ? 5 : 1)); break;
        case "ArrowLeft": jump(Math.round(s.year) - (e.shiftKey ? 5 : 1)); break;
        case "]": if (ids.length) selectClaim(ids[(at + 1) % ids.length]); break;
        case "[": if (ids.length) selectClaim(ids[(at - 1 + ids.length) % ids.length]); break;
        case "r": case "R": runResearch(); break;
        case "g": case "G": setWorkspace("pathway"); break;
        case "t": case "T": setWorkspace("literature"); break;
        case "h": case "H": setWorkspace("cohort"); break;
        case "a": case "A": set({ panel: s.panel === "agents" ? null : "agents" }); break;
        case "c": case "C": set({ panel: s.panel === "costs" ? null : "costs" }); break;
        case "l": case "L": set({ listView: !s.listView, panel: null }); break;
        case "m": case "M": set({ reduced: !s.reduced }); break;
        case "p": case "P": set({ motionPaused: !s.motionPaused, playing: false }); break;
        case "0": set({ layer: null }); break;
        case "1": case "2": case "3": case "4": set({ layer: +e.key }); break;
        case "?": set({ help: true }); break;
        case "Escape": if (s.selectedEvidence) set({ selectedEvidence: null }); else if (s.panel) set({ panel: null }); else if (s.selectedClaim) selectClaim(null); else if (s.selectedEntity) selectEntity(null); else set({ layer: null }); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Restore state from the URL once data is loaded, then keep the URL in step with the state. */
function useDeepLink() {
  const ready = useApp((s) => s.load.status === "ready");
  const applied = useRef(false);
  useEffect(() => {
    if (!ready || applied.current) return;
    applied.current = true;
    const l = readLink(location.search);
    if (l.rm) set({ reduced: true });
    if (l.view) set({ listView: true });
    if (l.panel) set({ panel: l.panel });
    if (l.v) set({ workspace: l.v });
    if (l.layer !== undefined) set({ layer: l.layer || null });
    if (l.q) set({ question: l.q });
    if (l.enter || l.run || l.stage || l.f) send({ type: "ENTER" });
    const finish = () => { if (l.f) selectClaim(l.f); if (l.e) selectEntity(l.e); if (l.y !== undefined) jump(l.y); if (l.stage === "approved") set({ approveOpen: true }); };
    if (l.run || l.stage || l.f) runResearch().then(finish); else finish();
    let last = "";
    setInterval(() => {
      const s = get();
      if (isIntro(s.view)) return;
      const ran = s.stage === "done" || s.view === "review" || s.view === "approved";
      const link = writeLink({ enter: true, run: ran, stage: s.view === "approved" ? "approved" : s.view === "review" ? "review" : undefined, f: s.selectedClaim ?? undefined, e: s.selectedEntity ?? undefined, y: s.playing || s.year === s.years.max ? undefined : Math.round(s.year), v: s.workspace, layer: s.layer ?? undefined, panel: s.panel ?? undefined, view: s.listView ? "list" : undefined, rm: s.reduced || undefined, q: s.question !== DEFAULT_QUESTION && ran ? s.question : undefined }) || "?enter=1";
      if (link !== last) { last = link; history.replaceState(null, "", link); }
    }, 400);
  }, [ready]);
}

export default function App() {
  const view = useApp((s) => s.view);
  const listView = useApp((s) => s.listView);
  const panel = useApp((s) => s.panel);
  const ws = useApp((s) => s.workspace);
  const webgl = useApp((s) => s.webgl);
  const load = useApp((s) => s.load);
  const announce = useApp((s) => s.announce);
  const reduced = useApp((s) => s.reduced);
  const loaded = useApp((s) => s.corpus !== null);
  useKeyboard();
  useDeepLink();
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const small = matchMedia("(max-width: 640px)").matches;
    set({ reduced: prefersReducedMotion() || readLink(location.search).rm === true, webgl: hasWebGL() ? "ok" : "unsupported", listView: small });
    const onChange = () => set({ reduced: mq.matches });
    mq.addEventListener("change", onChange);
    telemetry.start();
    loadCorpus();
    (window as unknown as { __helix: unknown }).__helix = { state: get, telemetry: () => telemetry.s }; // read-only handle for e2e + recorder
    return () => mq.removeEventListener("change", onChange);
  }, []);
  useEffect(() => { document.documentElement.dataset.reduced = reduced ? "1" : "0"; }, [reduced]);
  const intro = isIntro(view);
  const show3d = !listView && webgl === "ok";
  return (
    <div className={`app view-${view} ${intro ? "is-intro" : "is-sandbox"} ${listView || webgl !== "ok" ? "list-on" : ""}`}>
      <a className="skip" href="#main-panels">Skip to the panels</a>
      {webgl !== "unsupported" ? <div className="globe-wrap" aria-hidden={!show3d} style={{ visibility: show3d || intro ? "visible" : "hidden" }}><Scene /></div> : null}
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      {load.status === "error" ? <div className="banner warn" role="alert">Could not load the corpus: {load.message}. <button onClick={() => loadCorpus()}>Retry</button></div> : null}
      {load.status === "loading" && !intro && !loaded ? <div className="loading" role="status">Loading corpus…</div> : null}
      <Intro />
      {!intro ? (
        <>
          <TopBar />
          <QuestionBar />
          <Banner />
          <StageBar />
          <div id="main-panels" className="panels">
            {listView || webgl !== "ok" ? <ListView /> : panel === "agents" ? <AgentMap /> : panel === "costs" ? <Costs /> : ws === "literature" ? <LiteratureView /> : ws === "cohort" ? <CohortView /> : null}
            <ClaimsPanel />
            <Inspector />
          </div>
          <Timeline />
          <Hud />
        </>
      ) : null}
      <ApproveDialog />
      <Palette />
      <Help />
    </div>
  );
}
