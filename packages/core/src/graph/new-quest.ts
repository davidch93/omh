// How a session's quests start: the first one, and the next, with what it keeps of the one before.
import {
  type FollowUps,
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
 * The session's next quest, fresh but for what the user said since the last push, and for the receipts
 * and the reviews, which name their tree, and so still hold. Not a review that did not come back, since
 * nobody read that commit, nor that of the commit the quest shipped: it is settled, and its tree on top
 * of other published work is another change. A child session's totals stay with its quest, or `seen`
 * would grow by one per child for the session's life. A child still running books its earlier usage
 * again: an overcount.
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
  };
}
