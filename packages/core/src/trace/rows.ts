// What the trace holds: the schema of each row, and the rows built from a quest's state. `file.ts`
// writes and reads them.
import { z } from "zod";
import { type QuestState, QuestStateSchema, ReceiptSchema, ReviewSchema } from "../graph/quest";
import { type Edge, type Effect, type Event, EventNameSchema, NodeSchema } from "../graph/types";

/**
 * Bump it for a change an older reader would misread, such as a renamed field. A new optional field
 * or row kind needs none: a reader drops a key it does not know, and skips a row it cannot parse,
 * as it does a row of another version. Rows parse against today's nodes, events and enums, so
 * removing one leaves the older rows that name it unreadable: the trace is never rewritten.
 */
export const TRACE_VERSION = 1;

const Count = z.number().int().nonnegative();
const Ms = z.number().nonnegative();
const Usd = z.number().nonnegative();
const Text = z.string().min(1);

/** The fields every row has, then its own, then `detail`, in the order a line shows them. */
function rowOf<K extends string, S extends z.ZodRawShape>(kind: K, shape: S) {
  return z.object({
    v: z.literal(TRACE_VERSION),
    kind: z.literal(kind),
    /** Epoch ms, from the writer's clock. */
    ts: Count,
    session: Text,
    quest: z.number().int().positive(),
    ...shape,
    /** For a person reading the trace. */
    detail: z.string().optional(),
  });
}

/**
 * The quest's running totals, from `state.budget` and `state.stats`. A reader diffs consecutive
 * transitions for what a node spent, and reads a quest that no prompt closed from its last row.
 * `tokens`, `usd` and `steps` miss the request the row was written in, such as the one that pushed:
 * its `request` row comes later in the file.
 */
const totals = {
  /** Non-cached input plus output, as the meter counts them. */
  tokens: Count,
  usd: Usd,
  /** The Conductor's tool calls. */
  tool_calls: Count,
  edit_calls: Count,
  /** The time the Conductor's tool calls ran, as the host timed them. */
  tool_ms: Ms,
  /** The model requests of the quest's own session, as `stats.steps` counts them. */
  steps: Count,
};

/**
 * A quest's first prompt, at `stats.startedAt`: the time of the last, when several came at `ready`
 * before its work began. For a quest that goes on after another's end, with no prompt (`goOn`), it is
 * the stop or the push that started it. A quest that nothing later closes, such as one left at `ready`
 * when the user opens a new session, writes no `done` row. This row and its last transition still give
 * its wall clock and totals, so a report counts more than the closed quests.
 */
const StartRowSchema = rowOf("start", {
  node: NodeSchema.extract(["plan", "build"]),
  /** `state.startTree`, which the quest's change is measured from. */
  tree: Text,
  /**
   * On a quest that no prompt started, since the work of the one before goes on in it (`goOn`): the
   * round that it spent, from 1, as `state.reopened` counts them since the user's last word. So work
   * after a green in the quest before has spent one too.
   */
  round: z.number().int().positive().optional(),
});

/**
 * Each prompt to a quest already open, one that closes it included, written before its effect. It
 * never holds the prompt's text. After a stop, it ends a wait for the user that began at the last
 * `request` row, so a reader can leave that time out. One typed while the agent works gets its row
 * at once too, in the middle of a step, and nothing in the row tells the two apart.
 */
const PromptRowSchema = rowOf("prompt", {
  /** The quest's node when the prompt came. */
  node: NodeSchema,
});

/**
 * One model request, from the host's report of it: what it added to its session's totals. A report
 * that was lost is in the next one's row. The host reports a request once its tools have run, and a
 * run's last one after the stop, so a quest's last rows can follow its `done` row. `ts` is when the
 * report came. It doesn't say who made the request, so the host's own for a title has a row too. So
 * does another agent's when the user switches in the quest's session, until its next quest starts.
 */
const RequestRowSchema = rowOf("request", {
  /** The child session that made it, a helper's or a subagent's. Absent for the quest's own. */
  helper: Text.optional(),
  /** Input not read from the cache. With `cache_read`, the size of the prompt. */
  input: Count,
  cache_read: Count,
  output: Count,
  /** 0 for a model with no configured cost, so price one from its tokens. */
  usd: Usd,
});

const TransitionRowSchema = rowOf("transition", {
  from: NodeSchema,
  on: EventNameSchema,
  to: NodeSchema,
  /**
   * The label of the edge `step` took, unique within its `from` and `on`. The four name the edge
   * even after the table changes, which an index into `EDGES` would not.
   */
  note: Text,
  /** The tree the event carries: the stop's, the join's or the pushed one. */
  tree: Text.optional(),
  /** On `joined`, the join's failure when it has one, so a reader can count a streak's repeats. */
  failure: Text.optional(),
  /** After the transition. */
  ...totals,
});

const receiptFields = {
  command: Text,
  exit: ReceiptSchema.shape.exit,
  /** The receipt's tree. A run that gave none names the tree it left. */
  tree: Text,
  by: ReceiptSchema.shape.by,
  /** As the host timed the run. */
  ms: Ms,
};

/** Every run of the check. One that gave no receipt says why, so a reader sees OMH run it again. */
const ReceiptRowSchema = z.discriminatedUnion("counted", [
  rowOf("receipt", { ...receiptFields, counted: z.literal(true) }),
  rowOf("receipt", {
    ...receiptFields,
    counted: z.literal(false),
    /**
     * `form`: its exit code can't speak for the check, as in a pipe without `pipefail`, or a `last`
     * line that failed (`gate/check-line.ts`). Or it passed, and a commit after it in the line
     * changed the tree. `no-exit`: the host reported none. `moved`: it passed, and the tree changed
     * while another call or a shell in the background was at work beside it, or OMH did not see it start
     * (#163).
     */
    reason: z.enum(["form", "no-exit", "moved"]),
  }),
]);

/** One per push or PR command the ship guard saw. */
const ShipRowSchema = rowOf("ship", {
  command: Text,
  /**
   * The tree of the commit that was checked out as the guard looked, not of another that a refused
   * push named, nor of one that landed while the user was asked. Absent when git could not read it,
   * which refuses the push, and before the first commit.
   */
  tree: Text.optional(),
  /** `confirmed` and `declined` are the user's answer when the guard asked. */
  verdict: z.enum(["ok", "refused", "confirmed", "declined"]),
  /**
   * The guard's rule that refused or asked, for a reader to count. `elsewhere` is a worktree or repo
   * that the session isn't in, `commit-first` a push beside a command that moves `HEAD`, or one that
   * the user let out once `HEAD` had moved, `other-commit` a push that sends more than the checked-out
   * commit, `review` the Critic's blocking defects, `minors` its minor ones alone, to be fixed first
   * (`critic.minors`), and `unreadable` a commit git could not read, or a name of one. On `ok` there is
   * one only where the user said that the project has no check: `no-check`.
   */
  rule: z
    .enum([
      "no-check",
      "elsewhere",
      "other-commit",
      "commit-first",
      "uncommitted",
      "no-receipt",
      "red",
      "review",
      "minors",
      "unreadable",
    ])
    .optional(),
  /** What the Conductor or the user read. After a failed run by OMH, it holds the output's end. */
  reason: Text.optional(),
});

/** One per review the Critic ended, whatever it found. With `error`, `detail` says what went wrong. */
const ReviewRowSchema = rowOf("review", {
  /** Always the same: an earlier version's reader skips a review without it. */
  mode: z.literal("review"),
  verdict: ReviewSchema.shape.verdict,
  blocking: Count,
  minor: Count,
  /** Defects that the user had let through before, found again and left out of both counts. */
  settled: Count.optional(),
  ms: Ms,
  /** The commit's. */
  tree: Text,
  /** What a remote had of it, which the change was read from. Absent if git failed. */
  from: Text.optional(),
  /** The size of that change: the lines added plus deleted, in every file. Absent if git failed. */
  lines: Count.optional(),
  /**
   * What it ran on, whoever picked it, since how much a review finds depends on that (#119). Absent
   * when it had none to run on, as when git failed.
   */
  model: Text.optional(),
});

/** Each effect's kind. The runner writes `effect.kind`, so tsc refuses an effect this misses. */
const EFFECTS = ["verify", "notice", "ask"] as const satisfies readonly Effect["kind"][];

/**
 * The runner could not compute a stop's facts, so it took no step, or an effect it ran after a
 * transition threw. A tree-hash failure is one too: `facts` with git's reason.
 */
const FaultRowSchema = rowOf("fault", {
  /** The quest's node when it happened. */
  node: NodeSchema,
  /** `facts`, or the kind of the effect that threw. */
  during: z.enum(["facts", ...EFFECTS]),
  reason: Text,
});

/** The quest's end, from `state.stats` and `state.budget`. */
const DoneRowSchema = rowOf("done", {
  outcome: QuestStateSchema.shape.outcome.unwrap(),
  /**
   * From the quest's start to the end of its work: the move into `done`, or the move into `ready`
   * when the quest was closed there, so the user's time away never counts.
   */
  wall_ms: Ms,
  /** At the close, which may be after the last transition. */
  ...totals,
  /** Absent when the quest made no edit. */
  first_edit_ms: Ms.optional(),
});

export const TraceRowSchema = z.discriminatedUnion("kind", [
  StartRowSchema,
  PromptRowSchema,
  RequestRowSchema,
  TransitionRowSchema,
  ReceiptRowSchema,
  ShipRowSchema,
  ReviewRowSchema,
  FaultRowSchema,
  DoneRowSchema,
]);
export type TraceRow = z.infer<typeof TraceRowSchema>;
export type RowOf<K extends TraceRow["kind"]> = Extract<TraceRow, { kind: K }>;

type Unversioned<R> = R extends unknown ? Omit<R, "v"> : never;
/** A row as a writer gives it: `append` adds the version. */
export type TraceEntry = Unversioned<TraceRow>;
export type EntryOf<K extends TraceEntry["kind"]> = Extract<TraceEntry, { kind: K }>;
type Totals = Pick<EntryOf<"done">, keyof typeof totals>;

/** The quest's totals so far, as every transition and `done` row carries them. */
export function totalsOf({ budget, stats }: QuestState): Totals {
  return {
    tokens: budget.tokens,
    usd: budget.usd,
    tool_calls: stats.toolCalls,
    edit_calls: stats.editCalls,
    tool_ms: stats.toolMs,
    steps: stats.steps,
  };
}

/** The row of the move along `edge` that `event` made, from the state after it. */
export function transitionRow(
  state: QuestState,
  edge: Edge,
  event: Event,
  ts: number
): EntryOf<"transition"> {
  const { session, quest } = state;
  const { from, on, to, note } = edge;
  const row: EntryOf<"transition"> = {
    kind: "transition",
    ts,
    session,
    quest,
    from,
    on,
    to,
    note,
    ...totalsOf(state),
  };
  const tree = treeOf(event);
  if (tree !== undefined) row.tree = tree;
  if (event.on === "joined" && event.join.failure) row.failure = event.join.failure;
  return row;
}

function treeOf(event: Event): string | undefined {
  if (event.on === "idle") return event.stop.tree;
  if (event.on === "joined") return event.join.tree;
  return event.on === "shipped" ? event.tree : undefined;
}

/**
 * The row of a quest that ends at `ts` with `outcome`. Its work ended then, or at its latest move
 * into `ready` when it was closed there, so the user's time away never counts.
 */
export function doneRow(
  state: QuestState,
  outcome: EntryOf<"done">["outcome"],
  ts: number
): EntryOf<"done"> {
  const { startedAt, readyAt, firstEditAt } = state.stats;
  const end = outcome === "ready" ? (readyAt ?? ts) : ts;
  const row: EntryOf<"done"> = {
    kind: "done",
    ts,
    session: state.session,
    quest: state.quest,
    outcome,
    wall_ms: Math.max(0, end - startedAt),
    ...totalsOf(state),
  };
  if (firstEditAt !== undefined) row.first_edit_ms = Math.max(0, firstEditAt - startedAt);
  return row;
}
