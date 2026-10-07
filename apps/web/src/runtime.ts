// Per-frame runtime that must not go through React: the evidence-timeline clock as rendered, the motion orchestrator and
// telemetry. The store remains the source of truth; the clock is copied back to it a few times a second for the UI.
import { Orchestrator } from "@helix/motion";
import { Telemetry } from "@helix/telemetry";
import { clock, get, set } from "./store.ts";
export { clock, jump } from "./store.ts";

export const orchestrator = new Orchestrator();
export const telemetry = new Telemetry((s) => {
  const api = process.env.NEXT_PUBLIC_API_URL;
  if (api && typeof navigator !== "undefined") navigator.sendBeacon?.(`${api}/v1/telemetry`, new Blob([JSON.stringify(s)], { type: "application/json" }));
});

/** Advance the evidence timeline by a frame (only while playing); clamp to the corpus' years. */
export function advance(dtMs: number, nowMs: number) {
  const s = get();
  if (!s.years.max) return;
  if (clock.t === 0) clock.t = s.year;
  if (s.playing && !s.motionPaused) {
    clock.t = Math.min(s.years.max, clock.t + (dtMs / 1000) * s.speed);
    if (clock.t >= s.years.max) set({ playing: false });
  }
  if (nowMs - clock.lastSync > 120 && s.playing) { clock.lastSync = nowMs; set({ year: Math.round(clock.t * 10) / 10 }); }
}
