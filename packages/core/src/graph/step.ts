// The graph's reducer. Pure, so each edge has its own unit test and a quest replays from the trace.
import type { Config } from "../config";
import { EDGES } from "./edges";
import { green } from "./guards";
import { ENTRY } from "./nodes";
import { QUEST_LIMITS, type QuestState } from "./quest";
import type { Edge, Effect, Event, Facts } from "./types";

export interface Step {
  /** `s` itself when the event changes nothing. */
  state: QuestState;
  /** The edge's effects, then the target node's entry effects. Empty when no edge is taken. */
  effects: Effect[];
  /** The index in `EDGES` of the edge taken. */
  edge?: number;
}

/**
 * Takes the first edge from the quest's node on `event` whose flag is on and whose guard passes.
 * With none, the quest stays and no effect runs. A stop's guard flags are stored either way.
 */
export function step(s: QuestState, event: Event, f: Facts, cfg: Config): Step {
  const before = event === "idle" && f.stop ? withGuardFlags(s, f.stop.guardFlags) : s;
  const index = EDGES.findIndex(
    (edge) => edge.from === s.node && edge.on === event && admits(edge, before, f, cfg)
  );
  const edge = EDGES[index];
  if (edge === undefined) return { state: before, effects: [] };
  const state = transition(before, edge, f);
  const entry = ENTRY[edge.to]?.(state, f, cfg) ?? [];
  return { state, effects: [...(edge.effects ?? []), ...entry], edge: index };
}

/** The node a quest starts at (`QuestStart.node`). */
export const firstNode = (isPlanAgent: boolean): "plan" | "build" =>
  isPlanAgent ? "plan" : "build";

/** An event without the fact its edges read takes none of them. */
function admits(edge: Edge, s: QuestState, f: Facts, cfg: Config): boolean {
  if (edge.flag !== undefined && !cfg.flags[edge.flag]) return false;
  switch (edge.on) {
    case "idle":
      return f.stop !== undefined && (edge.when?.(s, f.stop, cfg) ?? true);
    case "joined":
      return f.join !== undefined && (edge.when?.(s, f.join, cfg) ?? true);
    case "answered":
      return f.answer !== undefined && (edge.when?.(s, f.answer, cfg) ?? true);
    default:
      return edge.when?.(s, undefined, cfg) ?? true;
  }
}

function withGuardFlags(s: QuestState, flags: QuestState["guardFlags"]): QuestState {
  return { ...s, guardFlags: flags.slice(0, QUEST_LIMITS.guardFlags) };
}

/** Moves the quest along `edge`, and the counters with it. `interrupted` moves none. */
function transition(s: QuestState, edge: Edge, f: Facts): QuestState {
  const next: QuestState = { ...s, node: edge.to, attempts: attempts(s, edge, f) };
  if (edge.bounded === "steps" && s.plan) next.plan = { ...s.plan, stops: s.plan.stops + 1 };
  // Depth rises to `standard` here, never falls, and is set to `deep` at plan approval (#29).
  if (edge.to === "verify" && f.stop?.needsReview && s.depth === "direct") next.depth = "standard";
  if (edge.to === "ready" && f.join) next.readyTree = f.join.tree;
  if (edge.outcome) next.outcome = edge.outcome;
  return edge.from === "ask" ? leaveAsk(next, f) : next;
}

/**
 * The escalation ladder. A fix round spends one, entering `diagnose` spends the one diagnosis, and
 * a green from `verify` resets it, so each red streak gets its own. A diagnosis's join is no green.
 */
function attempts(s: QuestState, edge: Edge, f: Facts): QuestState["attempts"] {
  if (edge.bounded === "fix") {
    return { ...s.attempts, fix: s.attempts.fix + 1, lastFailure: f.join?.failure };
  }
  if (edge.to === "diagnose") return { ...s.attempts, diagnosed: true };
  if (edge.from === "verify" && edge.on === "joined" && f.join && green(f.join)) {
    return { fix: 0, diagnosed: false };
  }
  return s.attempts;
}

/** A budget question answered `continue` extends the budget by half once more (#26). */
function leaveAsk(s: QuestState, f: Facts): QuestState {
  const { pending, ...rest } = s;
  if (pending?.kind !== "budget" || f.answer !== "continue") return rest;
  return { ...rest, budget: { ...s.budget, extended: s.budget.extended + 1, warned: false } };
}
