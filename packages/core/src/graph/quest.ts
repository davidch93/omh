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
  followUps: 5,
  followUpChars: 1_000,
  answers: 5,
  /** More than a follow-up's, since an answer comes with its question. */
  answerChars: 2_000,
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

/**
 * What the user answered to the Conductor's questions (#162), each as the host gave it to the Conductor:
 * the question, then the answer. A quest saved before v0.4.0 has none.
 */
const AnswersSchema = z
  .array(z.string().max(QUEST_LIMITS.answerChars))
  .max(QUEST_LIMITS.answers)
  .default(() => []);

export const QuestStateSchema = z.object({
  v: z.literal(QUEST_VERSION),
  session: z.string().min(1),
  /** The session's first quest is 1. */
  quest: z.number().int().positive(),
  /** The quest's first prompt, verbatim. */
  ask: z.string(),
  followUps: z.array(z.string().max(QUEST_LIMITS.followUpChars)).max(QUEST_LIMITS.followUps),
  answers: AnswersSchema,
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
   * (`addReview`). An answer given while it is held is about it, and goes where it goes.
   */
  held: z.object({ ask: z.string(), tree: Tree, at: EpochMs, answers: AnswersSchema }).optional(),
});
export type QuestState = z.infer<typeof QuestStateSchema>;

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
  /** Given while the prompt was held. */
  answers?: string[];
}

export function firstQuest(session: string, start: QuestStart): QuestState {
  return {
    v: QUEST_VERSION,
    session,
    quest: 1,
    ask: start.ask,
    followUps: [],
    answers: start.answers ?? [],
    node: start.node,
    startTree: start.tree,
    receipts: [],
    reviews: [],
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

/** The quest's last review, when it refused its commit and the user hasn't overruled it. */
export function openRefusal({ reviews }: QuestState): Review | undefined {
  const last = reviews.at(-1);
  return last?.verdict === "fix" && !last.overruled ? last : undefined;
}

/**
 * Stores a review. One that refuses a push at `ready` also tells what the prompt held there asks for:
 * to ship this quest. So it is a follow-up, or the edit that fixes the defects would start a quest
 * that knows neither them nor the ask. Its answers come with it. At `done` this quest has shipped, so a
 * prompt still held asks for the next one.
 */
export function addReview(s: QuestState, review: Review): QuestState {
  const { held, ...rest } = s;
  const reviews = [...s.reviews, review];
  const refusedAtReady = review.verdict === "fix" && s.node === "ready";
  if (!refusedAtReady || held === undefined) return { ...s, reviews };
  const answers = [...s.answers, ...held.answers].slice(-QUEST_LIMITS.answers);
  return withFollowUp({ ...rest, answers, reviews }, held.ask);
}

/** For the user's yes to a push of the commit with `tree`, whether or not the push then succeeds. */
export function overrule(s: QuestState, tree: string): QuestState {
  const refused = (review: Review) => review.tree === tree && review.verdict === "fix";
  if (!s.reviews.some(refused)) return s;
  const reviews = s.reviews.map((r) => (refused(r) ? { ...r, overruled: true as const } : r));
  return { ...s, reviews };
}

/** A text cut between characters, so the state stays within its caps. */
const firstOf = (text: string, chars: number): string => [...text].slice(0, chars).join("");

/** For a prompt that the quest goes on with. It keeps the latest. */
export function withFollowUp(s: QuestState, text: string): QuestState {
  const cut = firstOf(text, QUEST_LIMITS.followUpChars);
  return freshRounds({ ...s, followUps: [...s.followUps, cut].slice(-QUEST_LIMITS.followUps) });
}

/**
 * For a question of the Conductor's that the user answered. Unlike a prompt, it gives no fresh rounds:
 * the Conductor decides when to ask, so a question must not lift a cap. A quest at `done` with no prompt
 * held is over, and keeps no answer.
 */
export function withAnswer(s: QuestState, text: string): QuestState {
  const cut = firstOf(text, QUEST_LIMITS.answerChars);
  const added = (answers: string[]) => [...answers, cut].slice(-QUEST_LIMITS.answers);
  if (s.held) return { ...s, held: { ...s.held, answers: added(s.held.answers) } };
  return s.node === "done" ? s : { ...s, answers: added(s.answers) };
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
 * The session's next quest, fresh but for the receipts, which name their tree and check, and so still
 * hold. A child session's totals stay with its quest, or `seen` would grow by one per child for the
 * session's life. A child still running books its earlier usage again: an overcount.
 */
export function newQuest(prev: QuestState, start: QuestStart): QuestState {
  return { ...firstQuest(prev.session, start), quest: prev.quest + 1, receipts: prev.receipts };
}
