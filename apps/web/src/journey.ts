// The product's view states as a deterministic machine (packages/motion). The store asks the machine which view follows an
// event; the scene then animates toward the camera targets of that view. Reduced motion changes how fast, never where.
import { transition, type MachineDef } from "@helix/motion";

export type View = "intro0" | "intro1" | "intro2" | "intro3" | "explore" | "researching" | "review" | "approved";
export type JourneyEvent = { type: "CHAPTER"; n: number } | { type: "ENTER" } | { type: "RUN" } | { type: "DONE" } | { type: "APPROVE" } | { type: "RESET" };

const intro = (n: number): View => (["intro0", "intro1", "intro2", "intro3"] as const)[Math.max(0, Math.min(3, n))];
const introState = { on: { CHAPTER: (e: { n: number }) => intro(e.n), ENTER: "explore" as View, RUN: "researching" as View } };

export const journey: MachineDef<View, JourneyEvent> = {
  initial: "intro0",
  states: {
    intro0: introState, intro1: introState, intro2: introState, intro3: introState,
    explore: { on: { RUN: "researching", CHAPTER: (e) => intro(e.n) } },
    researching: { on: { DONE: "review", RESET: "explore" } },
    review: { on: { APPROVE: "approved", RUN: "researching", RESET: "explore" } },
    approved: { on: { RUN: "researching", RESET: "explore" } },
  },
};
export const next = (v: View, e: JourneyEvent) => transition(journey, v, e);
export const isIntro = (v: View) => v.startsWith("intro");

/** Layers of the evidence graph: 0 genome, 1 molecular, 2 clinical, 3 sources (see Scene). */
export const LAYERS = ["All layers", "Genome", "Molecular", "Clinical", "Sources"] as const;
/** The three workspace views; the selected biological concept is kept as the user moves between them. */
export const WORKSPACES = ["pathway", "literature", "cohort"] as const;
export type Workspace = (typeof WORKSPACES)[number];
