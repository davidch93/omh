// Prior Incantato (#16): the Conductor's own run of the check is the receipt, recorded from the exit
// code the host reports for the tree the run speaks for (`verdictTree`). OMH runs the check itself
// (`createEnsureReceipt`) only when no receipt matches the tree that a stop (`verify/effect.ts`) or a
// push (`ship/judge.ts`) asks about.
import { realpath } from "node:fs/promises";
import { createCalls } from "../calls";
import { treeHash, treeIn } from "../git";
import { QUEST_LIMITS, type QuestState, type Receipt, receiptOn } from "../graph/quest";
import { AGENT, type ToolCall, type ToolResult } from "../host/types";
import type {
  FeatureContext,
  LongEffectContext,
  ModuleContext,
  OmhModule,
} from "../runtime/module";
import { createShare } from "../share";
import type { EntryOf } from "../trace/rows";
import { type NamedCheck, type ResolvedCheck, resolveCheck } from "./check";
import { type CountedRun, countedRun, type MatchOptions, runsCheck } from "./check-line";

/** The Conductor's runs of the check, witnessed through the tool hooks. */
export const receipts: OmhModule = {
  name: "receipts",
  register: async (ctx) => {
    /** The tree each counted run started on. */
    const starts = createCalls<string>();
    await ctx.host.onToolBefore(async (call, signal) => {
      const run = await conductorRun(ctx, call);
      if (!run?.counted) return undefined;
      const start = await treeHash(ctx.root, { signal });
      if (start.kind === "ok") starts.set(call, start.tree);
      // Past the shell's own timeout the host moves the run to the background, where its exit code
      // reaches no hook, and OMH would run the check again on the same tree (#5).
      const timeoutMs = ctx.config.checkTimeoutMs;
      const { form, joined } = run.counted;
      if (form === "plain") return { timeoutMs };
      return { timeoutMs, pipefail: true, ...(joined === undefined ? {} : { command: joined }) };
    });
    await ctx.host.onToolAfter((call, result) => witness(ctx, call, result, starts.take(call)));
  },
};

/**
 * Records what a run of the check gives (`givenBy`). A row for a run that gave no receipt names the
 * tree the run left. `start` is the tree the run started on, when OMH saw it start.
 */
async function witness(
  ctx: ModuleContext,
  call: ToolCall,
  result: ToolResult,
  start: string | undefined
): Promise<void> {
  const run = await conductorRun(ctx, call);
  const gives = run && givenBy(run, result);
  if (run === undefined || gives === undefined) return;
  // A row names its tree, so with no tree nothing is written: the stop's facts say so once
  // (`verify/facts.ts`).
  const tree =
    gives.kind === "receipt"
      ? await verdictTree(ctx, gives.exit, start, ctx.signal)
      : await leftTree(ctx);
  if (tree === undefined || ctx.signal.aborted) return;
  // A commit's hook may have rewritten files after the check read them, and committed that.
  const unseen = run.counted?.records && tree !== start;
  const session = call.session.id;
  const { exitCode: exit, ms, output } = result;
  const ran = { command: run.command, exit, tree, ms: ms ?? 0, by: "agent" } as const;
  if (gives.kind === "row" || unseen) {
    const quest = (await ctx.runner.read(session))?.quest;
    const reason = gives.kind === "row" ? gives.reason : "form";
    if (quest !== undefined) await row(ctx, session, quest, { ...ran, counted: false, reason });
    return;
  }
  const at = ctx.now();
  const { command } = gives;
  const tail = tailOf(output);
  const check = { command: run.check.command, source: run.check.source };
  const own = { command, exit: gives.exit, tail, at, check, callId: call.id };
  const receipt: Receipt = { ...ran, ...own };
  const quest = await record((fn) => ctx.runner.update(session, fn), receipt);
  if (quest !== undefined) await row(ctx, session, quest, { ...ran, counted: true });
}

type Given =
  /** `command`: the check alone. The trace keeps the line as typed. */
  { kind: "receipt"; command: string; exit: number } | { kind: "row"; reason: "form" | "no-exit" };

/**
 * A run gives a receipt when `countedRun` reads it, the host reports an exit code and, for a form
 * other than `plain`, ran it with `pipefail`. A `last` one gives only a pass. Any other run of the
 * check gives a trace row only, so a reader sees OMH run the check again on a tree the Conductor
 * already checked. A line that does not run the check gives nothing.
 */
function givenBy(run: CheckRun, { exitCode: exit, pipefail }: ToolResult): Given | undefined {
  const { command, check, options, counted } = run;
  if (counted === undefined) {
    return runsCheck(command, check.command, options) ? { kind: "row", reason: "form" } : undefined;
  }
  const { form } = counted;
  if (form !== "plain" && !pipefail) return { kind: "row", reason: "form" };
  // No exit code: it moved to the background, a signal ended it or the user interrupted it.
  if (exit === null) return { kind: "row", reason: "no-exit" };
  if (form === "last" && exit !== 0) return { kind: "row", reason: "form" };
  return { kind: "receipt", command: counted.check, exit };
}

/**
 * The tree a run's exit code speaks for, the one rule for the Conductor's runs and OMH's. A pass
 * names the tree the run left, so a check that fixes files, or writes a new snapshot, vouches for
 * the result. A failure names the tree the run started on: a fixer that rewrote files and failed,
 * as pre-commit does, failed that tree, and the tree it left is still to be checked. A failure
 * OMH did not see start names the tree it left. `undefined` when that tree cannot be hashed.
 */
async function verdictTree(
  ctx: FeatureContext,
  exit: number | null,
  start: string | undefined,
  signal: AbortSignal
): Promise<string | undefined> {
  if (exit !== 0 && start !== undefined) return start;
  return leftTree(ctx, signal);
}

async function leftTree(ctx: FeatureContext, signal = ctx.signal): Promise<string | undefined> {
  return treeIn(await treeHash(ctx.root, { signal }));
}

/** A shell line, the check it may run, and how it runs it. */
interface CheckRun {
  command: string;
  check: NamedCheck;
  options: MatchOptions;
  counted: CountedRun | undefined;
}

/**
 * A shell call by the Conductor, in its quest's own session and at the root. A subagent runs
 * while the Conductor edits, so the tree hashed after its run may not be the one it tested, and a run
 * in a subdirectory may run another check.
 */
async function conductorRun(ctx: FeatureContext, call: ToolCall): Promise<CheckRun | undefined> {
  if (call.kind !== "shell" || call.agent !== AGENT.conductor) return undefined;
  if (call.session.parentID !== undefined || !(await atRoot(call.cwd, ctx.root))) return undefined;
  const check = await resolveCheck(ctx);
  if (check.kind !== "command") return undefined;
  const options = { cwd: call.cwd, root: ctx.root, checkMatch: ctx.config.checkMatch };
  const { command } = call;
  return { command, check, options, counted: countedRun(command, check.command, options) };
}

/** `root` is resolved through links, and the host reports `cwd` as the session sees it. */
async function atRoot(cwd: string, root: string): Promise<boolean> {
  if (cwd === root) return true;
  try {
    return (await realpath(cwd)) === root;
  } catch {
    return false;
  }
}

export type Ensured =
  /** `ran`: OMH ran the check for this call, instead of finding the receipt in the quest. */
  | { kind: "receipt"; receipt: Receipt; ran: boolean }
  /** No command resolves: nothing names one, or the user said that the project has none. */
  | { kind: "unverified"; noCheck: Exclude<ResolvedCheck, NamedCheck>["kind"] }
  /** The host's permissions did not let OMH run `check`, so nothing was recorded. */
  | { kind: "refused"; check: string }
  /** The caller's `signal` aborted while the check ran, so nothing was recorded. */
  | { kind: "aborted" };

/** `state` with the receipts of `check` alone, so with none when the project has no check. */
export function heldFor(state: QuestState, check: ResolvedCheck): QuestState {
  const receipts = state.receipts.filter(
    (held) => check.kind === "command" && held.check?.command === check.command
  );
  return { ...state, receipts };
}

/**
 * The receipt of the project's check that verifies `tree`: a passing one, else a failing one, else
 * OMH's own run of it, recorded through `update`. `signal` and `update` are the caller's: from the
 * verify effect, a recording queues behind the stop's dispatch instead of waiting on it.
 */
export type EnsureReceipt = (
  state: QuestState,
  tree: string,
  effect: Pick<LongEffectContext, "signal" | "update">
) => Promise<Ensured>;

/** Told of a pass that OMH's run gave, once for all the calls that share the run. */
export type OnPass = (session: string, receipt: Receipt, signal: AbortSignal) => Promise<void>;

/**
 * Built from the feature context, since the runner's pieces are built before the runner exists.
 * Two calls for one session's tree at once share one run.
 */
export function createEnsureReceipt(ctx: FeatureContext, onPass?: OnPass): EnsureReceipt {
  const share = createShare<Ensured>();
  return async (state, tree, effect) => {
    const check = await resolveCheck(ctx);
    if (check.kind !== "command") return { kind: "unverified", noCheck: check.kind };
    const held = receiptOn(heldFor(state, check), tree);
    if (held !== undefined) return { kind: "receipt", receipt: held, ran: false };
    const { session } = state;
    const key = JSON.stringify([session, tree, check.command]);
    return share(key, effect.signal, async () => {
      const ran = await runCheck(ctx, check, session, tree, effect);
      if (ran.kind === "receipt" && ran.receipt.exit === 0) {
        await onPass?.(session, ran.receipt, effect.signal);
      }
      return ran;
    });
  };
}

/**
 * Runs `check` once on `tree`, and names the tree its exit code speaks for as the Conductor's
 * runs do (`verdictTree`). A timeout or a missing exit code fails.
 */
async function runCheck(
  ctx: FeatureContext,
  check: NamedCheck,
  session: string,
  tree: string,
  { signal, update }: Pick<LongEffectContext, "signal" | "update">
): Promise<Ensured> {
  const { command, source } = check;
  const options = { cwd: ctx.root, timeoutMs: ctx.config.checkTimeoutMs, signal };
  const ran = await ctx.host.exec(command, { ...options, session: { id: session } });
  if (signal.aborted) return { kind: "aborted" };
  if (ran.kind === "refused") return { kind: "refused", check: command };
  const exit = ran.timedOut ? null : ran.exitCode;
  const tail = tailOf(ran.output);
  const receipt: Receipt = {
    command,
    exit,
    tree,
    tail,
    ms: ran.ms,
    at: ctx.now(),
    by: "omh",
    check: { command, source },
  };
  const ensured: Ensured = { kind: "receipt", receipt, ran: true };
  const named = await verdictTree(ctx, exit, tree, signal);
  if (signal.aborted) return { kind: "aborted" };
  // With no tree to name, the pass answers this call and is recorded for none.
  if (named === undefined) return ensured;
  receipt.tree = named;
  const quest = await record(update, receipt);
  if (quest !== undefined) {
    const { ms, by } = receipt;
    await row(ctx, session, quest, { command, exit, tree: named, ms, by, counted: true });
  }
  return ensured;
}

/**
 * Appends `receipt`, keeping the latest `QUEST_LIMITS.receipts`: an older tree is checked again,
 * which costs a run, never a verdict. Those of another check on the same tree go, so what reads a
 * tree's receipt once it is recorded finds this check's. Resolves to the quest it went into, if there
 * is one.
 */
async function record(
  update: (fn: (s: QuestState) => QuestState) => Promise<void>,
  receipt: Receipt
): Promise<number | undefined> {
  let quest: number | undefined;
  await update((s) => {
    quest = s.quest;
    const { tree, check } = receipt;
    const others = s.receipts.filter(
      (held) => held.tree !== tree || held.check?.command === check?.command
    );
    return { ...s, receipts: [...others, receipt].slice(-QUEST_LIMITS.receipts) };
  });
  return quest;
}

type RunFields<R> = R extends unknown ? Omit<R, "kind" | "ts" | "session" | "quest"> : never;

async function row(
  ctx: FeatureContext,
  session: string,
  quest: number,
  fields: RunFields<EntryOf<"receipt">>
): Promise<void> {
  await ctx.trace.append({ kind: "receipt", ts: ctx.now(), session, quest, ...fields });
}

/** Its end, where a check prints its summary, cut between characters. */
const tailOf = (output: string) => [...output].slice(-QUEST_LIMITS.tailChars).join("");
