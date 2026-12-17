// Prior Incantato (#16): the Conductor's own run of the check is the receipt, recorded from the exit
// code the host reports for the tree the run speaks for (`verdictTree`). OMH runs the check itself
// (`createEnsureReceipt`) only when no receipt matches the tree that a stop (`verify/effect.ts`) or a
// push (`ship.ts`) asks about.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { treeHash } from "../git";
import { passing, QUEST_LIMITS, type QuestState, type Receipt } from "../graph/quest";
import { AGENT, type ToolCall, type ToolResult } from "../host/types";
import type { FeatureContext, ModuleContext, OmhModule } from "../runtime/module";
import type { LongEffectContext } from "../runtime/runner";
import type { TraceEntry } from "../trace";
import { createCalls } from "./calls";
import { resolveCheck } from "./check";
import { type CountedRun, countedRun, type MatchOptions, runsCheck } from "./check-line";

/** The receipt a verdict on `tree` rests on: a passing one, else its latest failing one. */
export function receiptOn(state: QuestState, tree: string): Receipt | undefined {
  return passing(state, tree) ?? state.receipts.findLast((receipt) => receipt.tree === tree);
}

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
  const given = run && givenBy(run, result);
  if (run === undefined || given === undefined) return;
  // A row names its tree, so with no tree nothing is written: the stop's facts say so once
  // (`verify/facts.ts`).
  const tree =
    given.kind === "receipt"
      ? await verdictTree(ctx, given.exit, start, ctx.signal)
      : await leftTree(ctx);
  if (tree === undefined || ctx.signal.aborted) return;
  // A commit's hook may have rewritten files after the check read them, and committed that.
  const unseen = given.kind === "receipt" && run.counted?.records && tree !== start;
  const gives: Given = unseen ? { kind: "row", reason: "form" } : given;
  const session = call.session.id;
  const { exitCode: exit, ms, output } = result;
  const ran = { command: run.command, exit, tree, ms: ms ?? 0, by: "agent" } as const;
  if (gives.kind === "row") {
    const quest = (await ctx.runner.read(session))?.quest;
    const { reason } = gives;
    if (quest !== undefined) await row(ctx, session, quest, { ...ran, counted: false, reason });
    return;
  }
  const at = ctx.now();
  const { command } = gives;
  const tail = tailOf(output);
  const receipt: Receipt = { ...ran, command, exit: gives.exit, tail, at, callId: call.id };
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
    return runsCheck(command, check, options) ? { kind: "row", reason: "form" } : undefined;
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
  const left = await treeHash(ctx.root, { signal });
  return left.kind === "ok" ? left.tree : undefined;
}

/** A shell line, the check it may run, and how it runs it. */
interface CheckRun {
  command: string;
  check: string;
  options: MatchOptions;
  counted: CountedRun | undefined;
}

/**
 * A shell call by the Conductor, in its quest's own session and at the root. A Scout runs while
 * the Conductor edits, so the tree hashed after its run may not be the one it tested, and a run in
 * a subdirectory may run another check.
 */
async function conductorRun(ctx: FeatureContext, call: ToolCall): Promise<CheckRun | undefined> {
  if (call.kind !== "shell" || call.agent !== AGENT.conductor) return undefined;
  if (call.session.parentID !== undefined || !(await atRoot(call.cwd, ctx.root))) return undefined;
  const check = await resolveCheck(ctx.root, ctx.config);
  if (check === undefined) return undefined;
  const options = { cwd: call.cwd, root: ctx.root, checkMatch: ctx.config.checkMatch };
  const { command } = call;
  return { command, check, options, counted: countedRun(command, check, options) };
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
  /** No check resolves. */
  | { kind: "unverified" }
  /** The caller's `signal` aborted while the check ran, so nothing was recorded. */
  | { kind: "aborted" };

/**
 * The receipt that verifies `tree`: a passing one, else a failing one, else OMH's own run of the
 * check, recorded through `update`. `signal` and `update` are the caller's: from the verify effect, a
 * recording queues behind the stop's dispatch instead of waiting on it.
 */
export type EnsureReceipt = (
  state: QuestState,
  tree: string,
  effect: Pick<LongEffectContext, "signal" | "update">
) => Promise<Ensured>;

/**
 * Built from the feature context, since the runner's pieces are built before the runner exists.
 * Two calls for one session's tree at once share one run. It ends with the signal of the call that
 * started it, so a call still wanted then starts its own: the stop after an interrupt can come
 * while the interrupted run winds down (#6).
 */
export function createEnsureReceipt(ctx: FeatureContext): EnsureReceipt {
  const running = new Map<string, Promise<Ensured>>();
  return async (state, tree, effect) => {
    const held = receiptOn(state, tree);
    if (held !== undefined) return { kind: "receipt", receipt: held, ran: false };
    const key = JSON.stringify([state.session, tree]);
    for (;;) {
      let run = running.get(key);
      if (run === undefined) {
        run = runCheck(ctx, state.session, tree, effect).finally(() => running.delete(key));
        running.set(key, run);
      }
      const ensured = await run;
      if (ensured.kind !== "aborted" || effect.signal.aborted) return ensured;
    }
  };
}

/**
 * Runs the check once on `tree`, and names the tree its exit code speaks for as the Conductor's
 * runs do (`verdictTree`). A timeout or a missing exit code fails.
 */
async function runCheck(
  ctx: FeatureContext,
  session: string,
  tree: string,
  { signal, update }: Pick<LongEffectContext, "signal" | "update">
): Promise<Ensured> {
  const check = await resolveCheck(ctx.root, ctx.config);
  if (check === undefined) return { kind: "unverified" };
  const options = { cwd: ctx.root, timeoutMs: ctx.config.checkTimeoutMs, signal };
  const ran = await ctx.host.exec(check, options);
  if (signal.aborted) return { kind: "aborted" };
  const exit = ran.timedOut ? null : ran.exitCode;
  const tail = tailOf(ran.output);
  const receipt: Receipt = {
    command: check,
    exit,
    tree,
    tail,
    ms: ran.ms,
    at: ctx.now(),
    by: "omh",
  };
  const ensured: Ensured = { kind: "receipt", receipt, ran: true };
  const named = await verdictTree(ctx, exit, tree, signal);
  if (signal.aborted) return { kind: "aborted" };
  // With no tree to name, the pass answers this call and is recorded for none.
  if (named === undefined) return ensured;
  receipt.tree = named;
  const quest = await record(update, receipt);
  if (quest !== undefined) {
    const { command, ms, by } = receipt;
    await row(ctx, session, quest, { command, exit, tree: named, ms, by, counted: true });
  }
  return ensured;
}

/**
 * Appends `receipt`, keeping the latest `QUEST_LIMITS.receipts`: an older tree is checked again,
 * which costs a run, never a verdict. Resolves to the quest it went into, if there is one.
 */
async function record(
  update: (fn: (s: QuestState) => QuestState) => Promise<void>,
  receipt: Receipt
): Promise<number | undefined> {
  let quest: number | undefined;
  await update((s) => {
    quest = s.quest;
    return { ...s, receipts: [...s.receipts, receipt].slice(-QUEST_LIMITS.receipts) };
  });
  return quest;
}

type RunFields<R> = R extends unknown ? Omit<R, "kind" | "ts" | "session" | "quest"> : never;

async function row(
  ctx: FeatureContext,
  session: string,
  quest: number,
  fields: RunFields<Extract<TraceEntry, { kind: "receipt" }>>
): Promise<void> {
  await ctx.trace.append({ kind: "receipt", ts: ctx.now(), session, quest, ...fields });
}

/** Its end, where a check prints its summary, cut between characters. */
const tailOf = (output: string) => [...output].slice(-QUEST_LIMITS.tailChars).join("");

/** Durations as test runners print them: `1.52s`, `340 ms`, `00:01:52`. */
const DURATIONS =
  /\b\d+(?:\.\d+)?[ \t]?(?:ns|µs|us|ms|s|sec|m|min|h)\b|\b\d+(?::\d{2}){1,2}(?:\.\d+)?\b/g;
const HEX_RUNS = /\b[0-9a-f]{7,}\b/gi;

/**
 * What stays the same between two runs that fail the same way: the output's last 20 lines, with
 * durations, then hex runs such as hashes, then every other digit stripped, hashed. In that order,
 * since stripping digits first would break the other two. The graph compares it to see progress.
 */
export function failureSignature(tail: string): string {
  const stripped = tail.replace(DURATIONS, "").replace(HEX_RUNS, "").replace(/\d+/g, "");
  const lines = stripped
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-20);
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}
