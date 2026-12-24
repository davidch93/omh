// Prior Incantato (#16): the Conductor's own run of the check is the receipt, recorded from the exit
// code the host reports for the tree the run speaks for (`record.ts`). OMH runs the check itself
// (`own-run.ts`) only when no receipt matches the tree that is asked about.
import { realpath } from "node:fs/promises";
import { createCalls } from "../calls";
import { treeHash } from "../git";
import type { Receipt } from "../graph/quest";
import { AGENT, type ToolCall, type ToolResult } from "../host/types";
import type { FeatureContext, ModuleContext, OmhModule } from "../runtime/module";
import { type NamedCheck, resolveCheck } from "./check";
import { type CountedRun, countedRun, type MatchOptions, runsCheck } from "./check-line";
import { leftTree, recordReceipt, tailOf, traceRun, verdictTree } from "./record";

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
    if (quest !== undefined)
      await traceRun(ctx, session, quest, { ...ran, counted: false, reason });
    return;
  }
  const at = ctx.now();
  const { command } = gives;
  const tail = tailOf(output);
  const check = { command: run.check.command, source: run.check.source };
  const own = { command, exit: gives.exit, tail, at, check, callId: call.id };
  const receipt: Receipt = { ...ran, ...own };
  const quest = await recordReceipt((fn) => ctx.runner.update(session, fn), receipt);
  if (quest !== undefined) await traceRun(ctx, session, quest, { ...ran, counted: true });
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
