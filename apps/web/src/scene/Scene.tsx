"use client";
// The molecular scene. Four objects along one camera path: a DNA double helix (hero) with the gene's exons beside it, the
// transporter protein crossing a membrane, and the evidence graph (entities on four layers, relations as edges). The intro scrolls
// the camera helix -> gene -> protein -> pathway; the workspace then lives at the graph, where edges grow as agents return findings
// and change colour as the critic's verdict applies (teal supported, amber weak, red contradicted). Every position is a
// deterministic function of the corpus; the camera follows the view/layer/concept in the store through the orchestrator
// (reduced motion = instant, no continuous rotation or particles).
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { clock, get, selectEntity, set, useApp, AGENT_ORDER } from "../store.ts";
import { advance, orchestrator, telemetry } from "../runtime.ts";
import { isIntro } from "../journey.ts";

export const introScroll = { f: 0 };
const LAYER_Y = [3.3, 1.1, -1.1, -3.3];                      // entity.layer 0..3: genome, molecular, clinical, sources
const WORKSPACES: Record<string, [number, number, number]> = { "literature-agent": [-7, 4.2, -2], "trial-agent": [-7, -4.2, -2], "cohort-agent": [7, -2, -2], "genomics-agent": [7, 2, -2], "drug-evidence-agent": [-7, 0, -2] };
const COLORS = { node: new THREE.Color("#8da2c0"), lit: new THREE.Color("#5ef2c2"), hot: new THREE.Color("#ff6b5a"), weak: new THREE.Color("#ffb454"), sel: new THREE.Color("#ffffff"), packet: new THREE.Color("#7fb2ff") };
const STATE_COL = { supported: new THREE.Color("#5ef2c2"), weak: new THREE.Color("#ffb454"), contradicted: new THREE.Color("#ff6b5a") };
const HELIX = { x: -26, h: 11, r: 1.5, steps: 84, period: 10, gene: [30, 52] as const, variant: 45 };
const PROTEIN = { x: -12 };

function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }

/** Deterministic layout: a golden-angle spiral per layer, jittered by the entity id. */
export function layout(entities: { id: string; layer: number }[]) {
  const pos = new Map<string, [number, number, number]>();
  const count = [0, 0, 0, 0];
  for (const e of entities) {
    const i = count[e.layer]++;
    const r = 1.3 + 0.34 * Math.sqrt(i), a = i * 2.39996 + hash(e.id) * 0.3;
    pos.set(e.id, [r * Math.cos(a), LAYER_Y[e.layer] + (hash(e.id + "y") - 0.5) * 0.25, r * Math.sin(a)]);
  }
  return pos;
}

function disc() {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d")!; const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(0.35, "rgba(255,255,255,0.9)"); grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---- static molecular geometry (helix + protein), built once ----
function helixGeometry() {
  const pts: number[] = [], cols: number[] = [], rungs: number[] = [], rcols: number[] = [], strand: number[] = [], scols: number[] = [];
  const A = new THREE.Color("#7fb2ff"), B = new THREE.Color("#a98cff"), G = new THREE.Color("#5ef2c2"), V = new THREE.Color("#ff6b5a"), R = new THREE.Color("#2f4466");
  const at = (i: number, sgn: 1 | -1): [number, number, number] => { const th = i * (Math.PI * 2 / HELIX.period); return [sgn * HELIX.r * Math.cos(th), (i / HELIX.steps - 0.5) * HELIX.h, sgn * HELIX.r * Math.sin(th)]; };
  for (let i = 0; i < HELIX.steps; i++) {
    const inGene = i >= HELIX.gene[0] && i <= HELIX.gene[1], hot = Math.abs(i - HELIX.variant) <= 1;
    const a = at(i, 1), b = at(i, -1);
    const ca = hot ? V : inGene ? G : A, cb = hot ? V : inGene ? G : B;
    pts.push(...a, ...b); cols.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b);
    if (i % 2 === 0 || hot) { rungs.push(...a, ...b); const rc = hot ? V : inGene ? G : R; rcols.push(rc.r, rc.g, rc.b, rc.r, rc.g, rc.b); }
    if (i + 1 < HELIX.steps) for (const [sgn, c] of [[1, ca], [-1, cb]] as const) { strand.push(...at(i, sgn), ...at(i + 1, sgn)); scols.push(c.r, c.g, c.b, c.r, c.g, c.b); }
  }
  const mk = (pos: number[], col?: number[]) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); if (col) g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); return g; };
  return { p: mk(pts, cols), l: mk(rungs, rcols), s: mk(strand, scols) };
}
function proteinGeometry() {
  // nine transmembrane helices as coils of points, alternating up/down, joined by loops; helix 9 carries the variant
  const pts: number[] = [], cols: number[] = [], line: number[] = [];
  const C = new THREE.Color("#c792ff"), V = new THREE.Color("#ff6b5a"), L = new THREE.Color("#8da2c0");
  let last: [number, number, number] | null = null;
  for (let h = 0; h < 9; h++) {
    const cx = (h - 4) * 0.8, up = h % 2 === 0, hc = h === 8 ? V : C;
    for (let i = 0; i < 36; i++) {
      const t = i / 35, y = (up ? t - 0.5 : 0.5 - t) * 3.2, th = i * 0.9;
      const p: [number, number, number] = [cx + 0.28 * Math.cos(th), y, 0.28 * Math.sin(th)];
      pts.push(...p); cols.push(hc.r, hc.g, hc.b);
      if (last) line.push(...last, ...p);
      last = p;
    }
    // loop to the next helix over the top or bottom
    if (h < 8) { const y = (up ? 0.5 : -0.5) * 3.2 + (up ? 0.5 : -0.5), nx = (h + 1 - 4) * 0.8; for (let k = 1; k <= 5; k++) { const u = k / 6, p: [number, number, number] = [cx + (nx - cx) * u, y + (up ? 1 : -1) * 0.35 * Math.sin(Math.PI * u) - (up ? 0.5 : -0.5) * 0.0, 0.5 * Math.sin(Math.PI * u) - 0.1]; pts.push(...p); cols.push(L.r, L.g, L.b); if (last) line.push(...last, ...p); last = p; } }
  }
  const p = new THREE.BufferGeometry(); p.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)); p.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
  const l = new THREE.BufferGeometry(); l.setAttribute("position", new THREE.Float32BufferAttribute(line, 3));
  return { p, l };
}

const MAX_EDGES = 80;

function Molecules({ sprite }: { sprite: THREE.Texture }) {
  const helix = useMemo(helixGeometry, []);
  const protein = useMemo(proteinGeometry, []);
  const group = useRef<THREE.Group>(null!);
  useFrame((_, dt) => { const s = get(); if (!s.reduced && !s.motionPaused) group.current.rotation.y += Math.min(0.1, dt) * 0.25; });
  return (
    <>
      <group position={[HELIX.x, 0, 0]}>
        <group ref={group}>
          <points geometry={helix.p} frustumCulled={false}><pointsMaterial size={0.2} vertexColors map={sprite} transparent depthWrite={false} /></points>
          <lineSegments geometry={helix.l} frustumCulled={false}><lineBasicMaterial vertexColors transparent opacity={0.55} /></lineSegments>
          <lineSegments geometry={helix.s} frustumCulled={false}><lineBasicMaterial vertexColors transparent opacity={0.95} /></lineSegments>
        </group>
        {/* exons of the gene, drawn beside the helix: 14 plates along the highlighted segment, the variant's exon in red */}
        {Array.from({ length: 14 }, (_, i) => { const y = ((HELIX.gene[0] + (i + 0.5) * ((HELIX.gene[1] - HELIX.gene[0]) / 14)) / HELIX.steps - 0.5) * HELIX.h; const hot = i === 9; return <mesh key={i} position={[2.9, y, 0]}><boxGeometry args={[hot ? 1.1 : 0.7 + (i % 3) * 0.15, 0.1, 0.1]} /><meshBasicMaterial color={hot ? "#ff6b5a" : "#5ef2c2"} transparent opacity={hot ? 1 : 0.75} /></mesh>; })}
      </group>
      <group position={[PROTEIN.x, 0, 0]}>
        <points geometry={protein.p} frustumCulled={false}><pointsMaterial size={0.15} vertexColors map={sprite} transparent depthWrite={false} /></points>
        <lineSegments geometry={protein.l} frustumCulled={false}><lineBasicMaterial color="#7a62b8" transparent opacity={0.9} /></lineSegments>
        {[-2.1, 2.1].map((y) => <mesh key={y} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]}><planeGeometry args={[9.5, 3]} /><meshBasicMaterial color="#13213a" transparent opacity={0.35} side={THREE.DoubleSide} /></mesh>)}
      </group>
    </>
  );
}

function Graph({ sprite }: { sprite: THREE.Texture }) {
  const corpus = useApp((s) => s.corpus);
  const edges = useApp((s) => s.edges);
  const edgeTimes = useApp((s) => s.edgeTimes);
  const findings = useApp((s) => s.findings);
  const stress = useApp((s) => s.stress);
  const { gl, camera } = useThree();
  const ents = corpus?.entities ?? [];
  const pos = useMemo(() => layout(ents), [ents]);
  // background: every relation any evidence item states (dim), standing for the literature the agents have not touched
  const base = useMemo(() => {
    const seen = new Set<string>(); const out: [string, string][] = [];
    for (const e of corpus?.evidence ?? []) for (const c of e.claims) { const k = `${c.subject}>${c.object}`; if (seen.has(k) || !pos.has(c.subject) || !pos.has(c.object)) continue; seen.add(k); out.push([c.subject, c.object]); if (out.length >= 900) break; }
    return out;
  }, [corpus, pos]);
  // intro preview: the question's own chain (variant -> gene -> protein -> pathway), lit chapter by chapter
  const chain = useMemo(() => { const out: number[][] = []; for (const e of corpus?.evidence ?? []) if (e.type === "annotation") for (const c of e.claims) if (pos.has(c.subject) && pos.has(c.object)) out.push([...pos.get(c.subject)!, ...pos.get(c.object)!]); return out.slice(0, 12); }, [corpus, pos]);
  const nodeGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(ents.flatMap((e) => pos.get(e.id)!), 3)); return g; }, [ents, pos]);
  const baseGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(base.flatMap(([a, b]) => [...pos.get(a)!, ...pos.get(b)!]), 3)); return g; }, [base, pos]);
  const N_FLOW = 260, N_PACKETS = 160, N_HOT = 200;
  const flowGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N_FLOW * 3), 3)); return g; }, []);
  const packetGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N_PACKETS * 3).fill(99), 3)); return g; }, []);
  const hotGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(N_HOT * 3).fill(99), 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(N_HOT * 3), 3)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 60); /* raycasts must not use the hidden-at-99 initial positions */ return g; }, []);
  const edgeGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(MAX_EDGES * 6), 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(MAX_EDGES * 6), 3)); return g; }, []);
  const DOTS = 22;
  const dotGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(MAX_EDGES * DOTS * 3).fill(99), 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(MAX_EDGES * DOTS * 3), 3)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 60); return g; }, []);
  const introGeo = useMemo(() => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(chain.flat(), 3)); return g; }, [chain]);
  const stressGeo = useMemo(() => { if (!stress) return null; const n = 50000, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const r = 2 + 9 * Math.sqrt(hash(`s${i}`)), t = hash(`t${i}`) * Math.PI * 2; a[i * 3] = r * Math.cos(t); a[i * 3 + 1] = LAYER_Y[i % 4] + (hash(`y${i}`) - 0.5) * 0.6; a[i * 3 + 2] = r * Math.sin(t); } const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(a, 3)); return g; }, [stress]);
  const edgeAnim = useRef(new Map<string, { g: number; c: THREE.Color }>());
  const hotIds = useRef<string[]>([]);
  const flowRef = useRef<THREE.Points>(null!);

  // GPU context loss: keep the canvas mounted (or "restored" never fires) and tell the store
  useEffect(() => {
    const c = gl.domElement;
    const lost = (e: Event) => { e.preventDefault(); telemetry.contextLost(); set({ webgl: "lost" }); };
    const restored = () => set({ webgl: "ok" });
    c.addEventListener("webglcontextlost", lost); c.addEventListener("webglcontextrestored", restored);
    const t0 = performance.now(); telemetry.mark("sceneLoadMs", performance.now() - t0 + 1);
    return () => { c.removeEventListener("webglcontextlost", lost); c.removeEventListener("webglcontextrestored", restored); };
  }, [gl]);

  const lastSample = useRef(0);
  useFrame((st, dt) => {
    const s = get();
    const now = st.clock.elapsedTime * 1000;
    telemetry.frame(now);
    orchestrator.policy.reduced = s.reduced; orchestrator.policy.paused = s.motionPaused;
    orchestrator.tick(Math.min(100, dt * 1000));
    advance(Math.min(100, dt * 1000), now);
    // ---- camera: intro scroll keyframes (helix, gene, protein, pathway); workspace layer / concept focus ----
    let target: number[];
    if (isIntro(s.view)) {
      const K = [[-26.6, 1, 22, -29.8, 0, 0], [-23.8, 0.2, 8.5, -24.8, -0.1, 0], [-12, 1, 11.2, -14.2, 0, 0], [1, 5.5, 18, -3.4, 0, 0]];
      const f = Math.min(3, Math.max(0, introScroll.f)), i = Math.min(2, Math.floor(f)), u = f - i;
      target = K[i].map((v, k) => v + (K[i + 1][k] - v) * u);
    } else {
      const P = s.selectedEntity ? pos.get(s.selectedEntity) : null;
      if (s.layer !== null && s.layer > 0) { const y = LAYER_Y[s.layer - 1]; target = [P ? P[0] * 0.5 : 0, y + 3.2, 7.5, P ? P[0] * 0.7 : 0, y - 0.2, 0]; }
      else if (P) target = [P[0] * 0.5, P[1] * 0.6 + 4, 11, P[0] * 0.8, P[1] * 0.8, P[2] * 0.5];
      else target = [0, 5, 10.8, 0, 0, 0];
    }
    const cur = orchestrator.get("cam");
    // intro: the camera follows the scroll with a short exponential catch-up (instant under reduced motion); workspace: tweened flights
    if (!cur) orchestrator.set("cam", target);
    else if (isIntro(s.view)) orchestrator.set("cam", cur.map((v, i) => (s.reduced ? target[i] : v + (target[i] - v) * Math.min(1, dt * 6))));
    else if (!orchestrator.busy("cam") && cur.some((v, i) => Math.abs(v - target[i]) > 1e-3)) orchestrator.to("cam", target, 1400);
    const c = orchestrator.get("cam")!;
    camera.position.set(c[0], c[1], c[2]); camera.lookAt(c[3], c[4], c[5]);
    // ---- literature flow: slow small particles along relations stated in the corpus; still under reduced motion ----
    if (base.length) {
      const a = flowGeo.attributes.position as THREE.BufferAttribute;
      const t = s.reduced ? 0.5 : (st.clock.elapsedTime * 0.07) % 1;
      for (let i = 0; i < N_FLOW; i++) { const [p, q] = base[(i * 7) % base.length]; const u = (t + hash(`fl${i}`)) % 1; const A = pos.get(p)!, B = pos.get(q)!; a.setXYZ(i, A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u); }
      a.needsUpdate = true;
    }
    // ---- evidence edges: visible once the cursor passes their first evidence; they grow from source to target and change
    //      colour when the critic's verdict starts to apply (the year the contradicting study appeared) ----
    const ep = edgeGeo.attributes.position as THREE.BufferAttribute, ec = edgeGeo.attributes.color as THREE.BufferAttribute;
    const dp = dotGeo.attributes.position as THREE.BufferAttribute, dc = dotGeo.attributes.color as THREE.BufferAttribute;
    const cursor = clock_year(s);
    let k = 0;
    const involved = new Map<string, "supported" | "weak" | "contradicted">();
    const anim = edgeAnim.current;
    edges.slice(0, MAX_EDGES).forEach((e, idx) => {
      const A = pos.get(e.source), B = pos.get(e.target), t = edgeTimes[idx];
      const key = `${e.source}>${e.target}>${e.relation}>${e.direction}`;
      const a = anim.get(key) ?? { g: 0, c: STATE_COL.supported.clone() };
      anim.set(key, a);
      if (!A || !B || !t || cursor < t.first) { a.g = 0; return; }
      a.g = s.reduced ? 1 : Math.min(1, a.g + dt / 0.9);
      const want = t.flip !== null && cursor >= t.flip ? STATE_COL[e.state] : STATE_COL.supported;
      if (s.reduced) a.c.copy(want); else a.c.lerp(want, Math.min(1, dt * 3.5));
      const g = a.g < 1 ? 1 - (1 - a.g) ** 3 : 1;
      ep.setXYZ(k * 2, A[0], A[1], A[2]); ep.setXYZ(k * 2 + 1, A[0] + (B[0] - A[0]) * g, A[1] + (B[1] - A[1]) * g, A[2] + (B[2] - A[2]) * g);
      ec.setXYZ(k * 2, a.c.r, a.c.g, a.c.b); ec.setXYZ(k * 2 + 1, a.c.r, a.c.g, a.c.b);
      // a line is one pixel wide whatever the zoom: beads along it carry the colour (and so the state change) at a readable size
      for (let d = 0; d < DOTS; d++) { const u = ((d + 0.5) / DOTS) * g; dp.setXYZ(k * DOTS + d, A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u, A[2] + (B[2] - A[2]) * u); dc.setXYZ(k * DOTS + d, a.c.r, a.c.g, a.c.b); }
      k++;
      const st2: "supported" | "weak" | "contradicted" = t.flip !== null && cursor >= t.flip ? (e.state === "supported" ? "supported" : e.state) : "supported";
      for (const id of [e.source, e.target]) { const prev = involved.get(id); if (!prev || st2 === "contradicted" || (st2 === "weak" && prev === "supported")) involved.set(id, st2); }
    });
    edgeGeo.setDrawRange(0, k * 2); ep.needsUpdate = true; ec.needsUpdate = true;
    dotGeo.setDrawRange(0, k * DOTS); dp.needsUpdate = true; dc.needsUpdate = true;
    // intro preview chain
    const introN = isIntro(s.view) ? (introScroll.f < 2.5 ? 0 : introScroll.f < 2.8 ? Math.ceil(chain.length / 2) : chain.length) : 0;
    introGeo.setDrawRange(0, introN * 2);
    // ---- involved entities: bigger, coloured by state, the selected concept / claim in white ----
    const hp = hotGeo.attributes.position as THREE.BufferAttribute, hc = hotGeo.attributes.color as THREE.BufferAttribute;
    const claim = s.brief?.claims.find((x) => x.id === s.selectedClaim);
    const inClaim = new Set(claim ? claim.findingIds.flatMap((id) => s.findings.find((f) => f.id === id)?.entities ?? []) : s.selectedClaim ? s.findings.find((f) => f.id === s.selectedClaim)?.entities ?? [] : []);
    let h = 0; hotIds.current = [];
    for (const [id, state] of involved) { if (h >= N_HOT) break; const p = pos.get(id); if (!p) continue; const col = id === s.selectedEntity || inClaim.has(id) ? COLORS.sel : state === "contradicted" ? COLORS.hot : state === "weak" ? COLORS.weak : COLORS.lit; hp.setXYZ(h, p[0], p[1], p[2]); hc.setXYZ(h, col.r, col.g, col.b); hotIds.current.push(id); h++; }
    hotGeo.setDrawRange(0, h); hp.needsUpdate = true; hc.needsUpdate = true;
    // ---- evidence packets: from the sources layer to the workspace of each running agent ----
    const pk = packetGeo.attributes.position as THREE.BufferAttribute;
    let n = 0;
    const running = AGENT_ORDER.filter((a) => ["running", "retrying", "escalated"].includes(s.agents[a]?.status) && WORKSPACES[a]);
    const seeds = ents.filter((e) => e.layer >= 2).map((e) => e.id);
    for (const ag of running) {
      const W = WORKSPACES[ag];
      for (let i = 0; i < 32 && n < N_PACKETS && seeds.length; i++, n++) { const A = pos.get(seeds[(i * 13 + Math.floor(hash(ag) * 100)) % seeds.length])!; const u = s.reduced ? 0.5 : ((st.clock.elapsedTime * 0.5 + hash(`${ag}${i}`)) % 1); pk.setXYZ(n, A[0] + (W[0] - A[0]) * u, A[1] + (W[1] - A[1]) * u, A[2] + (W[2] - A[2]) * u); }
    }
    for (; n < N_PACKETS; n++) pk.setXYZ(n, 99, 99, 99);
    pk.needsUpdate = true;
    if (now - lastSample.current > 500) { lastSample.current = now; const i = gl.info; telemetry.sample({ calls: i.render.calls, triangles: i.render.triangles, points: i.render.points, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length ?? 0 }, ents.length + (stress ? 50000 : 0)); }
  });

  const onClick = (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); const i = e.index; if (i === undefined) return; const id = hotIds.current[i]; if (id) selectEntity(id); };
  const far = camera.position.length() > 20;
  return (
    <>
      <points geometry={nodeGeo} frustumCulled={false}><pointsMaterial size={0.13} color={COLORS.node} map={sprite} transparent depthWrite={false} sizeAttenuation /></points>
      {!far || !stress ? <lineSegments geometry={baseGeo}><lineBasicMaterial color="#24364f" transparent opacity={0.55} /></lineSegments> : null}
      <points geometry={flowGeo} ref={flowRef} frustumCulled={false}><pointsMaterial size={0.07} color="#4f7098" map={sprite} transparent depthWrite={false} /></points>
      <lineSegments geometry={edgeGeo} frustumCulled={false}><lineBasicMaterial vertexColors linewidth={2} /></lineSegments>
      <points geometry={dotGeo} frustumCulled={false}><pointsMaterial size={0.11} vertexColors map={sprite} transparent depthWrite={false} /></points>
      <lineSegments geometry={introGeo} frustumCulled={false}><lineBasicMaterial color="#5ef2c2" /></lineSegments>
      <points geometry={hotGeo} frustumCulled={false} onClick={onClick}><pointsMaterial size={0.34} vertexColors map={sprite} transparent depthWrite={false} /></points>
      <points geometry={packetGeo} frustumCulled={false}><pointsMaterial size={0.16} color={COLORS.packet} map={sprite} transparent depthWrite={false} /></points>
      {stressGeo ? <points geometry={stressGeo}><pointsMaterial size={0.03} color="#2a3a52" transparent depthWrite={false} /></points> : null}
      {Object.entries(WORKSPACES).map(([name, p]) => <mesh key={name} position={p}><boxGeometry args={[1.2, 0.08, 0.9]} /><meshBasicMaterial color={get().agents[name]?.status === "running" ? "#7fb2ff" : "#1f2a3a"} /></mesh>)}
      {LAYER_Y.map((y, i) => <mesh key={i} position={[0, y - 0.35, 0]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[0.2, 6.2, 48]} /><meshBasicMaterial color="#13213a" transparent opacity={0.45} side={THREE.DoubleSide} /></mesh>)}
    </>
  );
}

/** The year the scene renders at: the store's year while paused, the per-frame clock while playing. */
function clock_year(s: ReturnType<typeof get>) { return s.playing && clock.t ? clock.t : s.year; }

function Everything() {
  const sprite = useMemo(disc, []);
  return (<><Molecules sprite={sprite} /><Graph sprite={sprite} /></>);
}

export default function Scene() {
  return (
    <Canvas className="globe" dpr={[1, 1.5]} camera={{ fov: 42, near: 0.1, far: 200, position: [-27, 1.2, 15] }} gl={{ antialias: true, powerPreference: "high-performance", alpha: false }} onCreated={({ gl, raycaster }) => { gl.setClearColor("#03050a"); raycaster.params.Points = { threshold: 0.25 }; }}>
      <Everything />
    </Canvas>
  );
}
