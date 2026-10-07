"use client";
// Researcher-review gate, command palette and keyboard help. Native <dialog> for focus trapping and Escape.
import { useEffect, useMemo, useRef, useState } from "react";
import { approve, get, jump, runResearch, selectClaim, selectEntity, set, setWorkspace, useApp } from "../store.ts";
import { gradeText, pct, words } from "./fmt.ts";

function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current; if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    const c = () => onClose();
    d.addEventListener("close", c);
    return () => d.removeEventListener("close", c);
  }, [open, onClose]);
  return ref;
}

export function ApproveDialog() {
  const open = useApp((s) => s.approveOpen);
  const brief = useApp((s) => s.brief);
  const close = useMemo(() => () => set({ approveOpen: false }), []);
  const ref = useDialog(open, close);
  const [note, setNote] = useState("");
  const [ack, setAck] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bad = (brief?.claims ?? []).filter((c) => c.verdict === "contradicted" || c.verdict === "unsupported");
  return (
    <dialog ref={ref} aria-labelledby="approve-title" className="dialog">
      <form method="dialog" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(""); try { await approve(note, ack); } catch (err) { setError((err as Error).message); } setBusy(false); }}>
        <h2 id="approve-title">Review and export the research brief</h2>
        <p className="small">Review is the human gate: it records who reviewed, hashes the exported brief and writes the audit log (in the Docker stack). The export carries the research-only disclaimer and the provenance of every claim. No agent can take this step, and nothing here is a clinical recommendation.</p>
        {bad.length ? <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I acknowledge {bad.length} claim{bad.length > 1 ? "s" : ""} the critic marked <b>contradicted or unsupported</b> ({bad.map((c) => c.id).join(", ")}); the brief will carry the flag, the reason and the evidence request.</label> : null}
        <label>Note <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional, goes into the brief" maxLength={500} /></label>
        {error ? <p className="errors" role="alert">{error}</p> : null}
        <div className="row"><button className="primary" type="submit" disabled={busy}>{busy ? "Exporting…" : "Review and export"}</button><button type="button" onClick={close}>Cancel</button></div>
      </form>
    </dialog>
  );
}

export function Palette() {
  const open = useApp((s) => s.palette);
  const close = useMemo(() => () => set({ palette: false }), []);
  const ref = useDialog(open, close);
  const [q, setQ] = useState("");
  const [k, setK] = useState(0);
  const brief = useApp((s) => s.brief);
  const findings = useApp((s) => s.findings);
  const byId = useApp((s) => s.byId);
  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    const actions = [
      { label: "Research the question", run: () => runResearch() },
      { label: "Open the pathway view", run: () => setWorkspace("pathway") },
      { label: "Open the literature view", run: () => setWorkspace("literature") },
      { label: "Open the cohort view", run: () => setWorkspace("cohort") },
      { label: "Open the agent map", run: () => set({ panel: "agents" }) },
      { label: "Open the cost dashboard", run: () => set({ panel: "costs" }) },
      { label: "Toggle 2D / list view", run: () => set((s) => ({ listView: !s.listView })) },
      { label: "Toggle reduced motion", run: () => set((s) => ({ reduced: !s.reduced })) },
      { label: "Replay the evidence from the first year", run: () => { const s = get(); jump(s.years.min); set({ playing: true }); } },
      { label: "Review and export the brief", run: () => set({ approveOpen: true }) },
    ].filter((a) => !t || a.label.toLowerCase().includes(t));
    const cs = (brief?.claims ?? []).filter((c) => !t || `${c.kind} ${c.text}`.toLowerCase().includes(t)).slice(0, 6).map((c) => ({ label: `${c.id} · ${gradeText(c.grade)} · ${c.text.slice(0, 70)}`, run: () => selectClaim(c.id) }));
    const fs = t.length < 2 ? [] : findings.filter((f) => `${f.type} ${f.summary}`.toLowerCase().includes(t)).slice(0, 5).map((f) => ({ label: `${pct(f.confidence)} ${words(f.type)} · ${f.summary.slice(0, 70)}`, run: () => selectClaim(f.id) }));
    const es = t.length < 2 ? [] : [...byId.values()].filter((e) => e.name.toLowerCase().includes(t)).slice(0, 6).map((e) => ({ label: `${e.name} · ${e.type}`, run: () => selectEntity(e.id) }));
    return [...cs, ...fs, ...es, ...actions];
  }, [q, brief, findings, byId]);
  const run = (i: number) => { items[i]?.run(); set({ palette: false }); setQ(""); };
  return (
    <dialog ref={ref} className="dialog palette" aria-label="Command palette">
      <input autoFocus placeholder="Search claims, concepts, actions…" value={q} role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={`pi-${k}`}
        onChange={(e) => { setQ(e.target.value); setK(0); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setK(Math.min(items.length - 1, k + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setK(Math.max(0, k - 1)); } if (e.key === "Enter") { e.preventDefault(); run(k); } }} />
      <ul id="palette-list" role="listbox">{items.map((it, i) => <li key={i} id={`pi-${i}`} role="option" aria-selected={i === k}><button onClick={() => run(i)}>{it.label}</button></li>)}</ul>
    </dialog>
  );
}

export function Help() {
  const open = useApp((s) => s.help);
  const close = useMemo(() => () => set({ help: false }), []);
  const ref = useDialog(open, close);
  const keys = [["⌘K / Ctrl K / /", "search and commands"], ["R", "research the question"], ["Space", "play / pause the evidence timeline"], ["← →", "step one year (Shift: five)"], ["[ ]", "previous / next claim"], ["1 – 4, 0", "camera layer / all layers"], ["G · T · H", "pathway · literature · cohort (the concept stays)"], ["A", "agent map"], ["C", "costs"], ["L", "2D / list view"], ["M", "reduced motion"], ["P", "pause all motion"], ["Esc", "back"]];
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="help-title">
      <h2 id="help-title">Keyboard</h2>
      <table><tbody>{keys.map(([a, b]) => <tr key={a}><th scope="row"><kbd>{a}</kbd></th><td>{b}</td></tr>)}</tbody></table>
      <button onClick={close}>Close</button>
    </dialog>
  );
}
