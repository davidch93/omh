// The graph's reducer. Pure, so each edge has its own unit test and a quest replays from the trace.
import type { Config } from "../config";
import { EDGES } from "./edges";
import { green } from "./guards";
import type { QuestState } from "./quest";
import { leaveMinors } from "./reviews";
import { freshRounds } from "./said";
import type { Edge, Effect, Event, Guard, Join } from "./types";

export interface Step {
  /** `s` itself when the event changes nothing. */
  state: QuestState;
  /** The edge's. Empty when no edge is taken. */
  effects: readonly Effect[];
  /** The edge taken, as `EDGES` declares it. */
  edge?: Edge;
}

/**
 * Takes the first edge from the quest's node on `event` whose guard passes.
 * With none, the quest stays and no effect runs. A push's tree is stored either way.
 */
export function step(s: QuestState, event: Event, cfg: Config): Step {
  const before = remember(s, event);
  const edge = EDGES.find(
    (e) => e.from === s.node && e.on === event.on && admits(e, before, event, cfg)
  );
  if (edge === undefined) return { state: before, effects: [] };
  return { state: transition(before, edge, event), effects: edge.effects ?? [], edge };
}

function admits(edge: Edge, s: QuestState, event: Event, cfg: Config): boolean {
  // `step` offers an edge only the event it is on, so the guard gets the event it was written for.
  const when = edge.when as Guard<Event> | undefined;
  return when?.(s, event, cfg) ?? true;
}

/**
 * What a push took out. OMH looked at it before it ran, so `looked` keeps its count: a call sent beside
 * the push, or the rest of its own line, may have worked on. A push from elsewhere took nothing out of
 * the folder that OMH looked at.
 */
function remember(s: QuestState, event: Event): QuestState {
  if (event.on !== "shipped") return s;
  const { tree, work, elsewhere } = event;
  const looked = s.looked && !elsewhere ? { ...s.looked, tree: work ?? tree } : s.looked;
  const reviews = leaveMinors(s.reviews, tree);
  return { ...s, reviews, shippedTree: tree, shippedWork: work, looked };
}

/** Moves the quest along `edge`, and the counters with it. `interrupted` and `prompted` move none. */
function transition(s: QuestState, edge: Edge, event: Event): QuestState {
  const join = event.on === "joined" ? event.join : undefined;
  const next: QuestState = {
    ...s,
    node: edge.to,
    attempts: attempts(s, edge, join),
    looked: looked(s, edge, event),
  };
  if (event.on === "idle") next.shells = event.stop.background.shells;
  if (edge.to === "ready" && join) next.readyTree = join.tree;
  if (join) {
    next.lastJoin = { tree: join.tree, check: join.check };
    if (join.unsettled?.kind === "moved") next.lastJoin.moved = true;
  }
  if (edge.bounded === "reopened") next.reopened = s.reopened + 1;
  if (edge.outcome) next.outcome = edge.outcome;
  if (edge.from === "ask") return leaveAsk(next, event);
  // Saved with the transition, so the answer finds it even if OMH restarts before it asks.
  const asks = edge.effects?.find((effect) => effect.kind === "ask");
  if (asks?.kind === "ask") next.question = asks.question;
  return next;
}

/** What OMH has seen as the quest comes to rest: nothing when the user stopped it, or it goes on. */
function looked(s: QuestState, edge: Edge, event: Event): QuestState["looked"] {
  if (event.on === "shipped") return s.looked;
  const { toolCalls } = s.stats;
  if (edge.to === "ready" && event.on === "joined") return { tree: event.join.tree, toolCalls };
  if (edge.to === "done" && event.on === "idle") return { tree: event.stop.tree, toolCalls };
  return undefined;
}

/** The escalation ladder: a red sent back spends a round, and a green gives them all back. */
function attempts(s: QuestState, edge: Edge, join: Join | undefined): QuestState["attempts"] {
  if (edge.bounded === "fix") return { fix: s.attempts.fix + 1, lastFailure: join?.failure };
  return join && green(join) ? { fix: 0 } : s.attempts;
}

/** To the escalation, `continue` gives fresh rounds. */
function leaveAsk(s: QuestState, event: Event): QuestState {
  const { question, ...rest } = s;
  const goesOn = event.on === "answered" && event.answer === "continue";
  return goesOn && question === "escalation" ? freshRounds(rest) : rest;
}
