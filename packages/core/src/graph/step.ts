// The graph's reducer. Pure, so each edge has its own unit test and a quest replays from the trace.
import type { Config } from "../config";
import { EDGES } from "./edges";
import { green } from "./guards";
import { ENTRY } from "./nodes";
import { QUEST_LIMITS, type QuestState, type Review } from "./quest";
import type { Edge, Effect, Event, Guard, Join, StopFacts } from "./types";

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
 * With none, the quest stays and no effect runs. A stop's guard flags and what a push sent out are
 * stored either way.
 */
export function step(s: QuestState, event: Event, cfg: Config): Step {
  const before = remember(s, event);
  const edge = EDGES.find(
    (e) => e.from === s.node && e.on === event.on && admits(e, before, event, cfg)
  );
  if (edge === undefined) return { state: before, effects: [] };
  const state = transition(before, edge, event);
  const entry = ENTRY[edge.to]?.(state, event, cfg) ?? [];
  return { state, effects: [...(edge.effects ?? []), ...entry], edge };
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
  if (event.on === "shipped") {
    const { tree, work } = event;
    const reviews = s.reviews.map((review) => (review.tree === tree ? sentOut(review) : review));
    return { ...s, reviews, shippedTree: tree, shippedWork: work };
  }
  if (event.on !== "idle") return s;
  return { ...s, guardFlags: event.stop.guardFlags.slice(0, QUEST_LIMITS.guardFlags) };
}

/** Kept on the review, since `shippedTree` names only the latest push. */
const sentOut = (review: Review): Review =>
  review.verdict === "fix" ? { ...review, overruled: true } : review;

/** Moves the quest along `edge`, and the counters with it. `interrupted` moves none. */
function transition(s: QuestState, edge: Edge, event: Event): QuestState {
  const join = event.on === "joined" ? event.join : undefined;
  const entry = edge.to === "verify" && event.on === "idle" ? enterVerify(s, event.stop) : {};
  const next: QuestState = { ...s, ...entry, node: edge.to, attempts: attempts(s, edge, join) };
  if (edge.bounded === "steps" && s.plan) next.plan = { ...s.plan, stops: s.plan.stops + 1 };
  if (edge.to === "ready" && join) next.readyTree = join.tree;
  if (join && edge.from === "verify") {
    const { tree, check, critic } = join;
    next.lastJoin = { tree, check, critic, toolCalls: s.stats.toolCalls };
  }
  if (edge.bounded === "reopened") next.reopened = s.reopened + 1;
  if (edge.outcome) next.outcome = edge.outcome;
  if (edge.from === "ask") return leaveAsk(next, event);
  // Saved with the transition, so the answer finds it even if OMH restarts before it asks.
  const asks = edge.effects?.find((effect) => effect.kind === "ask");
  if (asks?.kind === "ask") next.question = asks.question;
  return next;
}

function enterVerify(s: QuestState, stop: StopFacts): Pick<QuestState, "depth" | "shells"> {
  // Depth rises to `standard` here, never falls, and is set to `deep` at plan approval (#29).
  const depth = stop.needsReview && s.depth === "direct" ? "standard" : s.depth;
  return { depth, shells: stop.background.shells };
}

/**
 * The escalation ladder. A fix round spends one, entering `diagnose` spends the one diagnosis, and
 * a green from `verify` resets it, so each red streak gets its own. A diagnosis's join is no green.
 */
function attempts(s: QuestState, edge: Edge, join: Join | undefined): QuestState["attempts"] {
  if (edge.bounded === "fix") {
    return { ...s.attempts, fix: s.attempts.fix + 1, lastFailure: join?.failure };
  }
  if (edge.to === "diagnose") return { ...s.attempts, diagnosed: true };
  if (edge.from === "verify" && join && green(join)) return { fix: 0, diagnosed: false };
  return s.attempts;
}

/**
 * What the user's word buys, their prompt as much as `continue` to the escalation question: fresh
 * rounds, still cut short by a repeated failure, but no second diagnosis. The loops are capped
 * because no user is in them, and now one is.
 */
export const freshRounds = (s: QuestState): QuestState => ({
  ...s,
  reopened: 0,
  attempts: { ...s.attempts, fix: 0 },
});

/** To the budget question, `continue` extends the budget by half (#26). */
function leaveAsk(s: QuestState, event: Event): QuestState {
  const { question, ...rest } = s;
  if (event.on !== "answered" || event.answer !== "continue") return rest;
  if (question === "escalation") return freshRounds(rest);
  if (question !== "budget") return rest;
  return { ...rest, budget: { ...s.budget, extended: s.budget.extended + 1, warned: false } };
}
