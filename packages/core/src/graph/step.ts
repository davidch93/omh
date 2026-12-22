// The graph's reducer. Pure, so each edge has its own unit test and a quest replays from the trace.
import type { Config } from "../config";
import { EDGES } from "./edges";
import { green } from "./guards";
import { ENTRY } from "./nodes";
import { freshRounds, type QuestState } from "./quest";
import type { Edge, Effect, Event, Guard, Join } from "./types";

export interface Step {
  /** `s` itself when the event changes nothing. */
  state: QuestState;
  /** The edge's effects, then the target node's entry effects. Empty when no edge is taken. */
  effects: Effect[];
  /** The edge taken, as `EDGES` declares it. */
  edge?: Edge;
}

/**
 * Takes the first edge from the quest's node on `event` whose flag is on and whose guard passes.
 * With none, the quest stays and no effect runs. A push's tree is stored either way.
 */
export function step(s: QuestState, event: Event, cfg: Config): Step {
  const before = remember(s, event);
  const edge = EDGES.find(
    (e) => e.from === s.node && e.on === event.on && admits(e, before, event, cfg)
  );
  if (edge === undefined) return { state: before, effects: [] };
  const state = transition(before, edge, event);
  return { state, effects: [...(edge.effects ?? []), ...(ENTRY[edge.to] ?? [])], edge };
}

/** The node a quest starts at (`QuestStart.node`). */
export const firstNode = (isPlanAgent: boolean): "plan" | "build" =>
  isPlanAgent ? "plan" : "build";

function admits(edge: Edge, s: QuestState, event: Event, cfg: Config): boolean {
  if (edge.flag !== undefined && !cfg.flags[edge.flag]) return false;
  // `step` offers an edge only the event it is on, so the guard gets the event it was written for.
  const when = edge.when as Guard<Event> | undefined;
  return when?.(s, event, cfg) ?? true;
}

function remember(s: QuestState, event: Event): QuestState {
  if (event.on !== "shipped") return s;
  return { ...s, shippedTree: event.tree, shippedWork: event.work };
}

/** Moves the quest along `edge`, and the counters with it. `interrupted` moves none. */
function transition(s: QuestState, edge: Edge, event: Event): QuestState {
  const join = event.on === "joined" ? event.join : undefined;
  const next: QuestState = { ...s, node: edge.to, attempts: attempts(s, edge, join) };
  if (edge.to === "verify" && event.on === "idle") next.shells = event.stop.background.shells;
  if (edge.bounded === "steps" && s.plan) next.plan = { ...s.plan, stops: s.plan.stops + 1 };
  if (edge.to === "ready" && join) next.readyTree = join.tree;
  if (join) {
    next.lastJoin = { tree: join.tree, check: join.check, toolCalls: s.stats.toolCalls };
  }
  if (edge.bounded === "reopened") next.reopened = s.reopened + 1;
  if (edge.outcome) next.outcome = edge.outcome;
  if (edge.from === "ask") return leaveAsk(next, event);
  // Saved with the transition, so the answer finds it even if OMH restarts before it asks.
  const asks = edge.effects?.find((effect) => effect.kind === "ask");
  if (asks?.kind === "ask") next.question = asks.question;
  return next;
}

/** The escalation ladder: a red sent back spends a round, and a green gives them all back. */
function attempts(s: QuestState, edge: Edge, join: Join | undefined): QuestState["attempts"] {
  if (edge.bounded === "fix") return { fix: s.attempts.fix + 1, lastFailure: join?.failure };
  return join && green(join) ? { fix: 0 } : s.attempts;
}

/** To the budget question, `continue` extends the budget by half (#26). */
function leaveAsk(s: QuestState, event: Event): QuestState {
  const { question, ...rest } = s;
  if (event.on !== "answered" || event.answer !== "continue") return rest;
  if (question === "escalation") return freshRounds(rest);
  if (question !== "budget") return rest;
  return { ...rest, budget: { ...s.budget, extended: s.budget.extended + 1, warned: false } };
}
