// Deep links: the product state that matters is in the query string, so any view can be shared and restored.
import type { Workspace } from "./journey.ts";
export interface LinkState { enter?: boolean; run?: boolean; f?: string; e?: string; y?: number; v?: Workspace; panel?: "agents" | "costs"; view?: "list"; rm?: boolean; stage?: "review" | "approved"; layer?: number; q?: string }

export function readLink(search: string): LinkState {
  const q = new URLSearchParams(search);
  const s: LinkState = {};
  if (q.get("enter") === "1") s.enter = true;
  if (q.get("run") === "1") s.run = true;
  const f = q.get("f"); if (f && /^[a-z0-9-]{3,48}$/.test(f)) s.f = f;
  const e = q.get("e"); if (e && /^[0-9a-f-]{8,36}$/.test(e)) s.e = e;
  const y = Number(q.get("y")); if (q.get("y") !== null && Number.isInteger(y) && y >= 2000 && y <= 2100) s.y = y;
  const v = q.get("v"); if (v === "pathway" || v === "literature" || v === "cohort") s.v = v;
  const p = q.get("panel"); if (p === "agents" || p === "costs") s.panel = p;
  if (q.get("view") === "list") s.view = "list";
  if (q.get("rm") === "1") s.rm = true;
  const st = q.get("stage"); if (st === "review" || st === "approved") s.stage = st;
  const l = Number(q.get("layer")); if (q.get("layer") !== null && Number.isInteger(l) && l >= 0 && l <= 4) s.layer = l;
  const t = q.get("q"); if (t && t.length >= 8 && t.length <= 300) s.q = t;
  return s;
}

export function writeLink(s: LinkState): string {
  const q = new URLSearchParams();
  if (s.run) q.set("run", "1"); else if (s.enter) q.set("enter", "1");
  if (s.stage) q.set("stage", s.stage);
  if (s.f) q.set("f", s.f);
  if (s.e) q.set("e", s.e.slice(0, 8));
  if (s.y !== undefined) q.set("y", String(s.y));
  if (s.v && s.v !== "pathway") q.set("v", s.v);
  if (s.layer !== undefined) q.set("layer", String(s.layer));
  if (s.panel) q.set("panel", s.panel);
  if (s.view) q.set("view", s.view);
  if (s.rm) q.set("rm", "1");
  if (s.q) q.set("q", s.q);
  const str = q.toString();
  return str ? `?${str}` : "";
}
