// How a session's quests start: the first one, and the next, with what it keeps of the one before.
import type { Config } from "../config";
import { roundLeft } from "./guards";
import {
  type FollowUps,
  type Held,
  NOTHING_SPENT,
  QUEST_LIMITS,
  QUEST_VERSION,
  type QuestState,
  type Review,
  type UsageTotals,
} from "./quest";
import { saidSincePush } from "./said";

export interface QuestStart {
  ask: string;
  /** The tree hash when the quest starts. */
  tree: string;
  /** `plan` when the first prompt goes to the plan agent. */
  node: "plan" | "build";
  /** Epoch ms, from the caller's clock. */
  at: number;
  /** The session's totals before the quest, which it is not charged for. */
  spent: UsageTotals;
  /** What the user said while the ask was held. */
  followUps?: FollowUps;
}

/** For a quest that starts with no prompt just sent: what the session has spent is `prev`'s. */
const spentSoFar = (prev: QuestState): UsageTotals =>
  prev.budget.seen[prev.session] ?? NOTHING_SPENT;

/** The node a quest starts at (`QuestStart.node`). */
export const firstNode = (isPlanAgent: boolean): "plan" | "build" =>
  isPlanAgent ? "plan" : "build";

export function firstQuest(session: string, start: QuestStart): QuestState {
  return {
    v: QUEST_VERSION,
    session,
    quest: 1,
    ask: start.ask,
    followUps: start.followUps ?? [],
    earlierAsks: [],
    node: start.node,
    startTree: start.tree,
    receipts: [],
    reviews: [],
    earlierReviews: [],
    settled: [],
    attempts: { fix: 0 },
    shells: 0,
    reopened: 0,
    budget: { tokens: 0, usd: 0, seen: { [session]: start.spent } },
    stats: {
      startedAt: start.at,
      toolCalls: 0,
      editCalls: 0,
      toolMs: 0,
      steps: 0,
    },
  };
}

/**
 * The session's next quest, fresh but for what the user said since the last push, the defects that
 * they have settled, and the receipts and the reviews, which name their tree, and so still hold. Not a
 * review that did not come back, since nobody read that commit, nor that of the commit the quest
 * shipped: it is settled, and its tree on top of other published work is another change. A child
 * session's totals stay with its quest, or `seen` would grow by one per child for the session's life. A
 * child still running books its earlier usage again: an overcount.
 */
export function newQuest(prev: QuestState, start: QuestStart): QuestState {
  const holds = (r: Review) => r.verdict !== "error" && r.tree !== prev.shippedTree;
  const kept = [...prev.earlierReviews, ...prev.reviews].filter(holds);
  return {
    ...firstQuest(prev.session, start),
    quest: prev.quest + 1,
    earlierAsks: saidSincePush(prev),
    receipts: prev.receipts,
    earlierReviews: kept.slice(-QUEST_LIMITS.earlierReviews),
    settled: prev.settled,
  };
}

/**
 * The quest that the prompt `held` at `prev` asked for. What was spent since it came is booked into
 * `prev` already. The prompt leaves `prev`, or it would count among what the user said before it too.
 */
export function heldQuest(prev: QuestState, held: Held): QuestState {
  const start: QuestStart = { ...held, node: "build", spent: spentSoFar(prev) };
  return newQuest({ ...prev, held: undefined }, start);
}

/**
 * The quest that the Conductor's work goes on in once `prev` has ended, with no prompt: from the tree OMH
 * last looked at, and with what the user said as it stands, since `newQuest` alone would hand it on as
 * said earlier too. `undefined` when OMH keeps no look, as after the user stopped `prev`.
 *
 * It spends one of the rounds that `ready` has for work with no word from the user, so start it only
 * with a `roundLeft`. All its other counters are new, so without that a Conductor told to fix what each
 * review lists would never end.
 */
export function goOn(prev: QuestState, at: number): QuestState | undefined {
  const { ask, followUps, looked, reopened } = prev;
  if (looked === undefined) return undefined;
  const spent = spentSoFar(prev);
  const next = newQuest(prev, { ask, followUps, tree: looked.tree, node: "build", at, spent });
  const earlierAsks = prev.outcome === "shipped" ? [] : prev.earlierAsks;
  return { ...next, earlierAsks, reopened: reopened + 1 };
}

/** For a push after `prev`'s end: the quest that a prompt held past the last push asked for, or `goOn`'s. */
export function questAfter(
  prev: QuestState,
  cfg: Pick<Config, "fix">,
  at: number
): QuestState | undefined {
  if (prev.held) return heldQuest(prev, prev.held);
  return roundLeft(prev, cfg) ? goOn(prev, at) : undefined;
}
