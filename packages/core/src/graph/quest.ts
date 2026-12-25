// One session's quest state: the graph's memory, saved at every transition by `runtime/store.ts`.
import { z } from "zod";
import { CheckResultSchema, NodeSchema, QuestionKindSchema } from "./types";

/** Bump it when a saved state would no longer parse: the store then sets that file aside. */
export const QUEST_VERSION = 1;

/**
 * The caps a writer keeps the state within: the store refuses to save a state past one. The runner
 * rewrites the whole state at every update, tool calls included, so no list may grow with the work.
 * A string's cap counts characters (code points), as Zod and JSON Schema both do.
 */
export const QUEST_LIMITS = {
  /**
   * A writer keeps the latest. Dropping an older one is safe: a tree with no receipt is checked
   * again, so only a repeat run is lost, never a verdict.
   */
  receipts: 20,
  /** A receipt keeps the end of the check's output, where its summary is. */
  tailChars: 4_096,
  /** Prompts and answers together. A refusal can hold this many defects, each a question to the user. */
  followUps: 20,
  /** Of a prompt, a question and an answer each. A prompt can be a whole task, sent at `ready`. */
  followUpChars: 4_000,
  /** A commit whose review fell out is read once more. */
  earlierReviews: 5,
  /** Per review. The Critic's `submit` schema shares both, so every review it returns fits. */
  defects: 20,
  whyChars: 400,
} as const;

const Count = z.number().int().nonnegative();
const Tree = z.string().min(1);
const EpochMs = z.number().int().nonnegative();

export const ReceiptSchema = z.object({
  /** The check alone, without what the Conductor typed around it. */
  command: z.string().min(1),
  /** `null` when OMH's own run timed out or a signal ended it, which fails like a non-zero exit. */
  exit: z.number().int().nullable(),
  /**
   * The tree the exit code speaks for: a pass names the tree the run left, so a check that fixes
   * files vouches for the fixed tree, and a failure names the tree it started on, since what failed
   * may be the fix the check made. One rule for the Conductor's runs and OMH's.
   */
  tree: Tree,
  tail: z.string().max(QUEST_LIMITS.tailChars),
  /** As the host timed the run. */
  ms: z.number().nonnegative(),
  at: EpochMs,
  by: z.enum(["agent", "omh"]),
  /**
   * The project's check then, and what named it. A check can change while the tree stays as it is, and
   * the receipt speaks for this one alone. One saved without it speaks for no check.
   */
  check: z
    .object({ command: z.string().min(1), source: z.enum(["option", "section", "kept"]) })
    .optional(),
  /** The agent's `ToolCall.id`, so a hook that fires twice records one receipt. */
  callId: z.string().min(1).optional(),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

const DefectSchema = z.object({
  path: z.string().min(1),
  line: Count,
  severity: z.enum(["blocking", "minor"]),
  why: z.string().min(1).max(QUEST_LIMITS.whyChars),
});
export type Defect = z.infer<typeof DefectSchema>;

export const ReviewSchema = z.object({
  /** The tree the Critic read. */
  tree: Tree,
  /** Code derives it: `fix` when a defect blocks. An `error` review covers no tree. */
  verdict: z.enum(["ship", "fix", "error"]),
  defects: z.array(DefectSchema).max(QUEST_LIMITS.defects),
  /** The user said yes to a push of the commit in spite of a `fix`, so its defects are settled. */
  overruled: z.literal(true).optional(),
});
export type Review = z.infer<typeof ReviewSchema>;

/** One session's usage as the host last reported it: running totals since the session opened. */
const UsageTotalsSchema = z.object({
  input: Count,
  cacheRead: Count,
  output: Count,
  usd: z.number().nonnegative(),
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;
export const NOTHING_SPENT: UsageTotals = { input: 0, cacheRead: 0, output: 0, usd: 0 };

const Said = z.string().max(QUEST_LIMITS.followUpChars);
/** The question, with its options, is the Conductor's words. Only the answer is the user's (#162). */
const AnsweredSchema = z.object({ question: Said, answer: Said });
export type Answered = z.infer<typeof AnsweredSchema>;

/**
 * What the user said after an ask: a prompt, or an answer to a question of the Conductor's. One list in
 * the order they said it, since they can take back in one what they said in the other.
 */
const FollowUpsSchema = z.array(z.union([Said, AnsweredSchema])).max(QUEST_LIMITS.followUps);
type FollowUps = z.infer<typeof FollowUpsSchema>;

export const QuestStateSchema = z.object({
  v: z.literal(QUEST_VERSION),
  session: z.string().min(1),
  /** The session's first quest is 1. */
  quest: z.number().int().positive(),
  /** The quest's first prompt, verbatim. */
  ask: z.string(),
  followUps: FollowUpsSchema,
  /**
   * What the user said in the session's earlier quests since its last push (`newQuest`), since a review
   * reads all that a push would publish.
   */
  earlierAsks: FollowUpsSchema
    // Missing in a file that an earlier release wrote.
    .default(() => []),
  node: NodeSchema,
  startTree: Tree,
  /** The tree that went green on entering `ready`. */
  readyTree: Tree.optional(),
  /** The tree of the quest's latest push, which passed the ship guard. */
  shippedTree: Tree.optional(),
  /** The work tree at that push, when all it holds beyond the commit was there before the quest. */
  shippedWork: Tree.optional(),
  /**
   * The ship guard has refused a push from a worktree that the session isn't in, and named the move
   * there, so the next one is a question. Kept here, since a session that moves changes instances.
   */
  elsewhereRefused: z.literal(true).optional(),
  /** Whatever its verdict. A stop on the tree of a red one is not verified again (`judged`). */
  lastJoin: z
    .object({
      tree: Tree,
      check: CheckResultSchema,
      /** `stats.toolCalls` at the join, so a later stop can tell whether any work came after it. */
      toolCalls: Count,
      /** Files changed while OMH ran the check, so its next run is not made twice (`gate/own-run.ts`). */
      moved: z.literal(true).optional(),
    })
    .optional(),
  /**
   * The shells the Conductor had left running at the stop that last entered `verify`. With fewer at a
   * later stop, one has ended, and may have changed the tree (`untouched`).
   */
  shells: Count,
  /** Times the quest left `ready` for more work with no word from the user in between. */
  reopened: Count,
  outcome: z.enum(["shipped", "no-change", "abandoned", "ready", "replanned"]).optional(),
  receipts: z.array(ReceiptSchema).max(QUEST_LIMITS.receipts),
  reviews: z.array(ReviewSchema),
  /** Those of the session's earlier quests that still hold (`newQuest`). None counts towards the quest's own (`reviewLeft`). */
  earlierReviews: z
    .array(ReviewSchema)
    .max(QUEST_LIMITS.earlierReviews)
    // Missing in a file that an earlier release wrote.
    .default(() => []),
  /** The escalation ladder of the current red streak. Every green resets it. */
  attempts: z.object({ fix: Count, lastFailure: z.string().optional() }),
  budget: z.object({
    /** Non-cached input plus output. Cache reads count only in USD. */
    tokens: Count,
    usd: z.number().nonnegative(),
    /**
     * By session id, the totals the next report is measured from, so only its difference is booked.
     * The quest's own session starts at what it had spent before the quest, a child session at nothing.
     */
    seen: z.record(z.string().min(1), UsageTotalsSchema),
  }),
  stats: z.object({
    startedAt: EpochMs,
    /** The Conductor's tool calls. */
    toolCalls: Count,
    editCalls: Count,
    firstEditAt: EpochMs.optional(),
    /** The time the Conductor's tool calls ran, as the host timed them. */
    toolMs: z.number().nonnegative(),
    /**
     * The model requests of the quest's own session, not a child's. A report doesn't say who made
     * the request, so the host's own for a title or a compaction counts beside the Conductor's.
     */
    steps: Count,
    /** The latest move into `ready`, so a quest closed there ends its work at it. */
    readyAt: EpochMs.optional(),
  }),
  /** The question OMH asked the user and waits on, recorded by the edge into `ask`. */
  question: QuestionKindSchema.optional(),
  /**
   * The Conductor's prompt at `ready`, held because only what follows tells whether it asks to
   * ship this quest's work, for new work, or both: a push ships this quest, and an edit closes it
   * and starts the next from the prompt. The runner keeps it while the quest waits at `ready`, and
   * at `done` after that push. If the Critic refuses the push at `ready`, it is a follow-up instead
   * (`addReview`). What the user says while it is held follows it, and goes where it goes, but for a
   * prompt at `done`: that starts the next quest at once, without it.
   */
  held: z
    .object({
      ask: z.string(),
      /** Missing in a file that an earlier release wrote. */
      followUps: FollowUpsSchema.default(() => []),
      tree: Tree,
      at: EpochMs,
    })
    .optional(),
});
export type QuestState = z.infer<typeof QuestStateSchema>;
export type Held = NonNullable<QuestState["held"]>;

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

/** A receipt with exit 0 for exactly `tree`. */
export function passing(state: QuestState, tree: string): Receipt | undefined {
  return state.receipts.findLast((receipt) => receipt.tree === tree && receipt.exit === 0);
}

/** The receipt a verdict on `tree` rests on: a passing one, else its latest failing one. */
export function receiptOn(state: QuestState, tree: string): Receipt | undefined {
  return passing(state, tree) ?? state.receipts.findLast((receipt) => receipt.tree === tree);
}

/**
 * What the Critic said of the commit with `tree`, in this quest or an earlier one of the session. So a
 * commit that never went out is not read again, and one that was refused is a question.
 */
export const reviewOn = ({ earlierReviews, reviews }: QuestState, tree: string) =>
  [...earlierReviews, ...reviews].findLast((review) => review.tree === tree);

/** The quest's last review, when it refused its commit and the user hasn't overruled it. */
export function openRefusal({ reviews }: QuestState): Review | undefined {
  const last = reviews.at(-1);
  return last?.verdict === "fix" && !last.overruled ? last : undefined;
}

/** A push of the quest can still get a review: its first, or the one for the commit after a refusal (#17). */
export const reviewLeft = (s: QuestState, maxPerQuest: number): boolean =>
  s.reviews.length < maxPerQuest && (s.reviews.length === 0 || openRefusal(s) !== undefined);

/**
 * Stores a review. One that refuses a push at `ready` also tells what the prompt held there asks for:
 * to ship this quest. So it is a follow-up, and so is what followed it, or the edit that fixes the
 * defects would start a quest that knows neither them nor the ask. At `done` this quest has shipped, so
 * a prompt still held asks for the next one.
 */
export function addReview(s: QuestState, review: Review): QuestState {
  const { held, ...rest } = s;
  const reviews = [...s.reviews, review];
  const refusedAtReady = review.verdict === "fix" && s.node === "ready";
  if (!refusedAtReady || held === undefined) return { ...s, reviews };
  const followUps = latest([...s.followUps, ...heldWords(s)]);
  return freshRounds({ ...rest, reviews, followUps });
}

/** For the user's yes to a push of the commit with `tree`, whether or not the push then succeeds. */
export function overrule(s: QuestState, tree: string): QuestState {
  const refused = (review: Review) => review.tree === tree && review.verdict === "fix";
  if (!s.reviews.some(refused)) return s;
  const reviews = s.reviews.map((r) => (refused(r) ? { ...r, overruled: true as const } : r));
  return { ...s, reviews };
}

/** The prompt held at `ready`, and what the user said since. */
export const heldWords = ({ held }: QuestState): FollowUps =>
  held ? [held.ask, ...held.followUps] : [];

/** The latest of `said`, each text cut between characters, so the state stays within its caps. */
function latest(said: FollowUps): FollowUps {
  const cut = (text: string) => [...text].slice(0, QUEST_LIMITS.followUpChars).join("");
  return said
    .slice(-QUEST_LIMITS.followUps)
    .map((one) =>
      typeof one === "string" ? cut(one) : { question: cut(one.question), answer: cut(one.answer) }
    );
}

/** For a prompt that the quest goes on with. */
export function withFollowUp(s: QuestState, text: string): QuestState {
  return freshRounds({ ...s, followUps: latest([...s.followUps, text]) });
}

/**
 * For another prompt while one is `held` at `ready`, which may be what it answers ("yes, do that"). The
 * next quest still starts from the first one's tree, since a script may have begun the work in between.
 * Its time is the last one's, since until then it may only have waited for the user.
 */
export function withHeldFollowUp(s: QuestState, held: Held, text: string, at: number): QuestState {
  return { ...s, held: { ...held, followUps: latest([...held.followUps, text]), at } };
}

/**
 * For the Conductor's questions that the user answered. Unlike a prompt, an answer gives no fresh
 * rounds: the Conductor decides when to ask, so a question must not lift a cap. A quest at `done` with
 * no prompt held is over, and keeps none.
 */
export function withAnswers(s: QuestState, answered: Answered[]): QuestState {
  const { held } = s;
  if (answered.length === 0 || (s.node === "done" && !held)) return s;
  if (held === undefined) return { ...s, followUps: latest([...s.followUps, ...answered]) };
  return { ...s, held: { ...held, followUps: latest([...held.followUps, ...answered]) } };
}

/**
 * What the user's word buys, their prompt as much as `continue` to the escalation question: fresh
 * rounds, still cut short by a repeated failure. The loops are capped because no user is in them,
 * and now one is.
 */
export const freshRounds = (s: QuestState): QuestState => ({
  ...s,
  reopened: 0,
  attempts: { fix: 0 },
});

/**
 * What the user said since the session's last push. Also in a quest that changed nothing, where they may
 * have settled how to do the work, or asked to ship what was there and had it refused.
 */
function saidSincePush(s: QuestState): FollowUps {
  if (s.outcome === "shipped") return [];
  return latest([...s.earlierAsks, s.ask, ...s.followUps, ...heldWords(s)]);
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
