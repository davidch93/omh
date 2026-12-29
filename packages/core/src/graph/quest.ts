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
  /**
   * Per review. The Critic's `submit` holds to both, so every review it returns fits: it refuses more
   * defects, and cuts a longer `why`. `settled` holds as many, so a yes to any one review fits too.
   */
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

export const DefectSchema = z.object({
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
  /**
   * It has minor defects, and the Conductor was told to fix them before the push (`critic.minors`).
   * Taken off once the commit has gone out with them (`leaveMinors`).
   */
  fixMinors: z.literal(true).optional(),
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
export type FollowUps = z.infer<typeof FollowUpsSchema>;

export const QuestStateSchema = z.object({
  v: z.literal(QUEST_VERSION),
  session: z.string().min(1),
  /** The session's first quest is 1. */
  quest: z.number().int().positive(),
  /** The quest's first prompt, verbatim, or that of the quest it goes on from (`goOn`). */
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
      /** Files changed while OMH ran the check, so its next run is not made twice (`gate/own-run.ts`). */
      moved: z.literal(true).optional(),
    })
    .optional(),
  /**
   * Where OMH last looked, while the quest rests at `ready` or `done`: the tree then, and
   * `stats.toolCalls`. Set on the way there, and by each stop there that finds no new work
   * (`looked.ts`). A push moves the tree alone, since OMH looked before it ran. Missing once the user
   * has stopped the quest or the session has moved (`lookedIn`), so nothing goes on from there.
   */
  looked: z.object({ tree: Tree, toolCalls: Count }).optional(),
  /** The work tree's top level that the session was in at the last save. The runner sets it. */
  root: z.string().min(1).optional(),
  /**
   * The shells the Conductor had left running at the last stop that moved the quest, or that OMH looked
   * at. With fewer at a later one, one has ended, and may have changed the tree (`untouched`).
   */
  shells: Count,
  /**
   * Times that work went on with no word from the user in between: the quest left `ready` for it, or
   * began with it after the last one's end (`goOn`).
   */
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
  /**
   * The blocking defects that the user has let through in this session (`overrule`), the latest of
   * them. Kept apart from their reviews, since `newQuest` drops that of a commit that went out.
   */
  settled: z
    .array(DefectSchema)
    .max(QUEST_LIMITS.defects)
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

/** A receipt with exit 0 for exactly `tree`. */
export function passing(state: QuestState, tree: string): Receipt | undefined {
  return state.receipts.findLast((receipt) => receipt.tree === tree && receipt.exit === 0);
}

/** The receipt a verdict on `tree` rests on: a passing one, else its latest failing one. */
export function receiptOn(state: QuestState, tree: string): Receipt | undefined {
  return passing(state, tree) ?? state.receipts.findLast((receipt) => receipt.tree === tree);
}
