// The trace: `<dir>/events.jsonl`, one JSON row per line, append-only. `/map`, the metrics report
// and the bench read it, and this module is the only reader and writer of its format.
import { Buffer } from "node:buffer";
import { createReadStream } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type QuestState, QuestStateSchema, ReceiptSchema, ReviewSchema } from "./graph/quest";
import { type Effect, EventNameSchema, NodeSchema } from "./graph/types";

/**
 * Bump it for a change an older reader would misread, such as a renamed field. A new optional field
 * or row kind needs none: a reader drops a key it does not know, and skips a row it cannot parse,
 * as it does a row of another version. Rows parse against today's nodes, events and enums, so
 * removing one leaves the older rows that name it unreadable: the trace is never rewritten.
 */
export const TRACE_VERSION = 1;

/** In UTF-8 bytes, as JSON writes them, so an escaped character counts its whole escape. */
export const TRACE_LIMITS = {
  /**
   * A line, its newline included. One append writes each row whole, so concurrent sessions never
   * interleave a line, and the cap keeps that append small on any file system.
   */
  rowBytes: 4_096,
  detailBytes: 1_024,
} as const;

/** Cut text ends with it. */
const MARK = "…";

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
  /** Non-cached input plus output, as the budget counts them. */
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
 * A quest's first prompt, at `stats.startedAt`. A quest that nothing later closes, such as one
 * left at `ready` when the user opens a new session, writes no `done` row. This row and its last
 * transition still give its wall clock and totals, so a report counts more than the closed quests.
 */
const StartRowSchema = rowOf("start", {
  node: NodeSchema.extract(["plan", "build"]),
  /** `state.startTree`, which the quest's change is measured from. */
  tree: Text,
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
  /** The session of the helper that made it. Absent for the quest's own session. */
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
  /** After the transition. */
  depth: QuestStateSchema.shape.depth,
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
     * changed the tree. `no-exit`: the host reported none.
     */
    reason: z.enum(["form", "no-exit"]),
  }),
]);

/** One per push or PR command the ship guard saw. */
const ShipRowSchema = rowOf("ship", {
  command: Text,
  /**
   * The tree of the commit pushed. Absent when git could not read it, which refuses the push, and
   * before the first commit.
   */
  tree: Text.optional(),
  /** `confirmed` and `declined` are the user's answer when the guard asked. */
  verdict: z.enum(["ok", "refused", "confirmed", "declined"]),
  /**
   * The guard's rule that refused or asked, for a reader to count. `elsewhere` is another worktree
   * or repo, `review` the Critic's blocking defects, and `unreadable` a commit git could not read.
   * Absent on `ok`.
   */
  rule: z
    .enum([
      "no-check",
      "elsewhere",
      "commit-first",
      "uncommitted",
      "no-receipt",
      "red",
      "review",
      "unreadable",
    ])
    .optional(),
  /** What the Conductor or the user read. After a failed run by OMH, it holds the output's end. */
  reason: Text.optional(),
});

/** One per review the Critic ended, whatever it found. With `error`, `detail` says what went wrong. */
const ReviewRowSchema = rowOf("review", {
  mode: z.enum(["review", "diagnose"]),
  /** In diagnose mode, `ship` is a diagnosis returned, as the join says. */
  verdict: ReviewSchema.shape.verdict,
  blocking: Count,
  minor: Count,
  ms: Ms,
  /** The commit's. */
  tree: Text,
  /** What a remote had of it, so the change read is the diff between the two. Absent if git failed. */
  from: Text.optional(),
  /** `critic.model`. Absent when it is unset and the host picked the model. */
  model: Text.optional(),
});

const BudgetRowSchema = rowOf("budget", {
  level: z.enum(["warn", "stop"]),
  /** The quest's totals, as the budget counts them. */
  tokens: Count,
  usd: Usd,
});

/** Each effect's kind. The runner writes `effect.kind`, so tsc refuses an effect this misses. */
const EFFECTS = [
  "verify",
  "diagnose",
  "notice",
  "ask",
  "pinPlan",
] as const satisfies readonly Effect["kind"][];

/**
 * The runner could not compute a stop's facts, so it took no step, or an effect it ran after a
 * transition threw. A trial reads tree-hash failures here: `facts` with git's reason.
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
  depth: QuestStateSchema.shape.depth,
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
  BudgetRowSchema,
  FaultRowSchema,
  DoneRowSchema,
]);
export type TraceRow = z.infer<typeof TraceRowSchema>;

type Unversioned<R> = R extends unknown ? Omit<R, "v"> : never;
/** A row as a writer gives it: `append` adds the version. */
export type TraceEntry = Unversioned<TraceRow>;
type DoneEntry = Extract<TraceEntry, { kind: "done" }>;
type Totals = Pick<DoneEntry, keyof typeof totals>;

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

/**
 * The row of a quest that ends at `ts` with `outcome`. Its work ended then, or at its latest move
 * into `ready` when it was closed there, so the user's time away never counts.
 */
export function doneRow(state: QuestState, outcome: DoneEntry["outcome"], ts: number): DoneEntry {
  const { startedAt, readyAt, firstEditAt } = state.stats;
  const end = outcome === "ready" ? (readyAt ?? ts) : ts;
  const row: DoneEntry = {
    kind: "done",
    ts,
    session: state.session,
    quest: state.quest,
    outcome,
    depth: state.depth,
    wall_ms: Math.max(0, end - startedAt),
    ...totalsOf(state),
  };
  if (firstEditAt !== undefined) row.first_edit_ms = Math.max(0, firstEditAt - startedAt);
  return row;
}

export interface TraceFailed {
  kind: "failed";
  reason: string;
}

/** A quest's number counts within its session, so `quest` needs `session`. */
export type TraceFilter = {
  /** Epoch ms: rows written at or after it. */
  since?: number;
} & ({ session?: string; quest?: never } | { session: string; quest: number });

export interface Trace {
  /**
   * Writes `entry` as one line, creating the directory if need be. Text past a cap is cut, never
   * refused: `detail` to `detailBytes`, then, while the line passes `rowBytes`, the `detail`, a
   * ship's or fault's `reason` and the `command`, in that order.
   *
   * Never rejects, so no caller's control flow depends on the trace: a throw would let a push
   * past the ship guard's refusal (rule 7) and skip the effects of a saved transition. A failed
   * write, a row still past `rowBytes`, and an entry that breaks the schema, a bug that its
   * writer's tests catch by reading the trace back, are each `failed`, and nothing is written.
   */
  append(entry: TraceEntry): Promise<{ kind: "ok" } | TraceFailed>;
  /**
   * The rows that match, in file order, read a chunk at a time. `skipped` counts each line that is
   * no row, whatever the filter. A last line with no newline is still being written, or a crash cut
   * it short: it is neither a row nor skipped. The next append lands on that line, and its row
   * still counts. A missing file has no rows.
   */
  read(
    filter?: TraceFilter
  ): Promise<{ kind: "ok"; rows: TraceRow[]; skipped: number } | TraceFailed>;
}

export function createTrace(dir: string): Trace {
  const file = join(dir, "events.jsonl");
  return {
    append: async (entry) => {
      const parsed = TraceRowSchema.safeParse({ ...entry, v: TRACE_VERSION });
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ");
        return { kind: "failed", reason: `a ${entry.kind} row breaks the schema: ${issues}` };
      }
      const row = fit(parsed.data);
      const bytes = lineBytes(row);
      if (bytes > TRACE_LIMITS.rowBytes) {
        const reason = `a ${row.kind} row takes ${bytes} bytes with its text cut, past ${TRACE_LIMITS.rowBytes}`;
        return { kind: "failed", reason };
      }
      try {
        await write(dir, file, `${JSON.stringify(row)}\n`);
        return { kind: "ok" };
      } catch (failure) {
        return { kind: "failed", reason: messageOf(failure) };
      }
    },
    read: async (filter = {}) => {
      const rows: TraceRow[] = [];
      let skipped = 0;
      try {
        for await (const line of linesOf(file)) {
          const { row, torn } = parseLine(line);
          if (torn) skipped++;
          if (row !== undefined && matches(row, filter)) rows.push(row);
        }
      } catch (failure) {
        return { kind: "failed", reason: messageOf(failure) };
      }
      return { kind: "ok", rows, skipped };
    },
  };
}

async function write(dir: string, file: string, line: string): Promise<void> {
  try {
    await appendFile(file, line);
  } catch (failure) {
    if (!isMissing(failure)) throw failure;
    await mkdir(dir, { recursive: true });
    await appendFile(file, line);
  }
}

/** Cuts the row's text to the caps, at a code point. */
function fit(row: TraceRow): TraceRow {
  let out: TraceRow =
    row.detail === undefined ? row : { ...row, detail: cut(row.detail, TRACE_LIMITS.detailBytes) };
  if (out.detail !== undefined) out = { ...out, detail: trim(out.detail, out) };
  if ((out.kind === "ship" || out.kind === "fault") && out.reason !== undefined) {
    out = { ...out, reason: trim(out.reason, out) };
  }
  if (out.kind === "ship" || out.kind === "receipt") {
    out = { ...out, command: trim(out.command, out) };
  }
  return out;
}

/** `text`, a field of `row`, cut by as much as the row's line passes its cap. */
function trim(text: string, row: TraceRow): string {
  const over = lineBytes(row) - TRACE_LIMITS.rowBytes;
  return over > 0 ? cut(text, jsonBytes(text) - over) : text;
}

/** The longest start of `text` that fits `maxBytes` with the mark after it. */
function cut(text: string, maxBytes: number): string {
  if (jsonBytes(text) <= maxBytes) return text;
  let bytes = jsonBytes(MARK);
  let end = 0;
  // Each code unit takes at least a byte, so no more than `maxBytes` of them fit.
  for (const char of text.slice(0, Math.max(0, maxBytes))) {
    bytes += jsonBytes(char);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return `${text.slice(0, end)}${MARK}`;
}

/** Quotes left out. */
const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;
const lineBytes = (row: TraceRow) => Buffer.byteLength(JSON.stringify(row)) + 1;

/** The file's lines that end in a newline, a chunk at a time. A missing file has none. */
async function* linesOf(file: string): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let partial = "";
  try {
    for await (const chunk of createReadStream(file)) {
      const text = decoder.decode(chunk, { stream: true });
      const end = text.lastIndexOf("\n");
      if (end === -1) {
        partial += text;
        continue;
      }
      yield* `${partial}${text.slice(0, end)}`.split("\n");
      partial = text.slice(end + 1);
    }
  } catch (failure) {
    if (!isMissing(failure)) throw failure;
  }
}

/**
 * How every line starts, since the schema puts `v` first. JSON escapes each quote inside a string,
 * so nothing else in a line reads so.
 */
const ROW_START = '{"v":';

/**
 * A line's row, and whether some of it is no row. A write cut short by a crash or a full disk ends
 * with no newline, so the next row is appended to its line: that row is kept, the start skipped.
 */
function parseLine(line: string): { row: TraceRow | undefined; torn: boolean } {
  const row = parseRow(line);
  if (row !== undefined) return { row, torn: false };
  const start = line.lastIndexOf(ROW_START);
  return { row: start > 0 ? parseRow(line.slice(start)) : undefined, torn: true };
}

function parseRow(line: string): TraceRow | undefined {
  try {
    return TraceRowSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

const matches = (row: TraceRow, { session, quest, since }: TraceFilter) =>
  (session === undefined || row.session === session) &&
  (quest === undefined || row.quest === quest) &&
  (since === undefined || row.ts >= since);

const isMissing = (failure: unknown) =>
  typeof failure === "object" && failure !== null && "code" in failure && failure.code === "ENOENT";

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);
