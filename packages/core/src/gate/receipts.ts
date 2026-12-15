// Prior Incantato (#16): the Conductor's own run of the check is the receipt, recorded from the exit
// code the host reports for the tree the run speaks for (`verdictTree`). OMH runs the check itself
// only when no receipt matches the tree being verified (`ensureReceipt`, called by #21's verify).
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { treeHash } from "../git";
import { QUEST_LIMITS, type QuestState, type Receipt } from "../graph/quest";
import { AGENT, type ToolCall, type ToolResult } from "../host/types";
import type { FeatureContext, ModuleContext, OmhModule } from "../runtime/module";
import type { LongEffectContext } from "../runtime/runner";
import type { TraceEntry } from "../trace";
import { resolveCheck } from "./check";
import { splitCommands } from "./commands";

/** How a line that counts runs the check: alone, or piped into `tail`, which counts under `pipefail`. */
export type Form = "plain" | "piped";

export interface MatchOptions {
  /** Where the line runs: the work tree's top level, as the host names it. */
  cwd: string;
  /** The same directory resolved through links. A leading `cd` counts only into one of the two. */
  root: string;
  /** The `checkMatch` option. */
  checkMatch?: string | undefined;
}

const CD = /^cd (?:"([^"]*)"|'([^']*)'|(\S+)) && /;
/**
 * `tail` reads all its input and exits 0, so it neither cuts the check short nor fails a passing run.
 * `head` closes the pipe early, and `grep` fails when nothing matches, so neither counts.
 */
const TAIL = / ?\| ?tail(?: (?:-\d+|-[nc] ?\+?\d+|--(?:lines|bytes)=\+?\d+))?$/;
const REDIRECTS = /(?: (?:2>&1|1?> ?\/dev\/null))+$/;
/** Each runs another command, or hides the check's exit code. */
const UNSAFE = /[|;&`\n]|\$\(|\b(?:ba|z|k|da)?sh -c\b/;

/**
 * Whether `command` runs exactly the check, so its exit code is the check's: `[cd <root> &&] <check>
 * [2>&1] [>/dev/null]`, then for `piped`, one pipe into `tail` with at most a line or byte count.
 * `checkMatch`, a regular expression, must match the whole command, and accepts none of `|`, `;`,
 * `&`, a backtick, `$(` or `sh -c`.
 */
export function matches(command: string, check: string, options: MatchOptions): Form | false {
  let rest = normalize(command);
  const cd = CD.exec(rest);
  if (cd) {
    const dir = resolve(options.cwd, cd[1] ?? cd[2] ?? cd[3] ?? "");
    if (dir !== options.cwd && dir !== options.root) return false;
    rest = rest.slice(cd[0].length);
  }
  const piped = TAIL.test(rest);
  rest = rest.replace(TAIL, "").replace(REDIRECTS, "");
  if (!isCheck(rest, check, options.checkMatch)) return false;
  return piped ? "piped" : "plain";
}

/** A receipt with exit 0 for exactly `tree`. */
export function passing(state: QuestState, tree: string): Receipt | undefined {
  return state.receipts.findLast((receipt) => receipt.tree === tree && receipt.exit === 0);
}

/** The most runs kept waiting for their result: a call the host drops never delivers one. */
const STARTS_KEPT = 32;

/** The Conductor's runs of the check, witnessed through the tool hooks. */
export const receipts: OmhModule = {
  name: "receipts",
  register: async (ctx) => {
    /** The tree each counted run started on, by session and call, until its result. */
    const starts = new Map<string, string>();
    const key = (call: ToolCall) => JSON.stringify([call.session.id, call.id]);
    await ctx.host.onToolBefore(async (call, signal) => {
      const run = await conductorRun(ctx, call);
      if (!run?.form) return undefined;
      const start = await treeHash(ctx.root, { signal });
      if (start.kind === "ok") {
        starts.set(key(call), start.tree);
        for (const oldest of starts.keys()) {
          if (starts.size <= STARTS_KEPT) break;
          starts.delete(oldest);
        }
      }
      // Past the shell's own timeout the host moves the run to the background, where its exit code
      // reaches no hook, and OMH would run the check again on the same tree (#5).
      const timeoutMs = ctx.config.checkTimeoutMs;
      return run.form === "piped" ? { timeoutMs, pipefail: true } : { timeoutMs };
    });
    await ctx.host.onToolAfter((call, result) => {
      const start = starts.get(key(call));
      starts.delete(key(call));
      return witness(ctx, call, result, start);
    });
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
  // A row names its tree, so with no tree nothing is written: the stop's facts tell the user once
  // (#21).
  const tree =
    gives.kind === "receipt"
      ? await verdictTree(ctx, gives.exit, start, ctx.signal)
      : await leftTree(ctx);
  if (tree === undefined || ctx.signal.aborted) return;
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
  const receipt: Receipt = { ...ran, exit: gives.exit, tail: tailOf(output), at, callId: call.id };
  const quest = await record((fn) => ctx.runner.update(session, fn), receipt);
  if (quest !== undefined) await row(ctx, session, quest, { ...ran, counted: true });
}

type Given = { kind: "receipt"; exit: number } | { kind: "row"; reason: "form" | "no-exit" };

/**
 * A run gives a receipt when `matches` counts its form and the host reports an exit code. Any other
 * run of the check, in a form `matches` rejects, piped without `pipefail`, or with no exit code,
 * gives a trace row only, so a reader sees OMH run the check again on a tree the Conductor already
 * checked. A line that does not run the check gives nothing.
 */
function givenBy(run: CheckRun, result: ToolResult): Given | undefined {
  const counted = run.form === "plain" || (run.form === "piped" && result.pipefail);
  if (counted) {
    const exit = result.exitCode;
    // No exit code: it moved to the background, a signal ended it or the user interrupted it.
    return exit === null ? { kind: "row", reason: "no-exit" } : { kind: "receipt", exit };
  }
  const runs = run.form !== false || runsCheck(run.command, run.check, run.options);
  return runs ? { kind: "row", reason: "form" } : undefined;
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
  form: Form | false;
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
  return { command: call.command, check, options, form: matches(call.command, check, options) };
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

/** One of `line`'s commands is the check, in whatever form. */
function runsCheck(line: string, check: string, options: MatchOptions): boolean {
  return splitCommands(line).some((command) =>
    isCheck(normalize(command).replace(REDIRECTS, ""), check, options.checkMatch)
  );
}

function isCheck(command: string, check: string, checkMatch: string | undefined): boolean {
  if (command === normalize(check)) return true;
  if (checkMatch === undefined || UNSAFE.test(command)) return false;
  return new RegExp(`^(?:${checkMatch})$`).test(command);
}

/** A newline ends a command, so it stays. */
const normalize = (command: string) => command.trim().replace(/[ \t]+/g, " ");

export type Ensured =
  | { kind: "receipt"; receipt: Receipt }
  /** No check resolves. */
  | { kind: "unverified" }
  /** `signal` aborted while the check ran, so nothing was recorded. */
  | { kind: "aborted" };

/**
 * The receipt that verifies `tree`: a passing one, else a failing one, else OMH's own run of the
 * check, recorded through `update`. `signal` and `update` are the verify effect's, so a recording
 * queues behind the stop's dispatch instead of waiting on it.
 */
export type EnsureReceipt = (
  state: QuestState,
  tree: string,
  effect: Pick<LongEffectContext, "signal" | "update">
) => Promise<Ensured>;

/**
 * Built from the feature context, since the runner's pieces are built before the runner exists.
 * Two calls for one session's tree at once share one run.
 */
export function createEnsureReceipt(ctx: FeatureContext): EnsureReceipt {
  const running = new Map<string, Promise<Ensured>>();
  return async (state, tree, effect) => {
    const held = passing(state, tree) ?? state.receipts.findLast((r) => r.tree === tree);
    if (held !== undefined) return { kind: "receipt", receipt: held };
    const key = JSON.stringify([state.session, tree]);
    let run = running.get(key);
    if (run === undefined) {
      run = runCheck(ctx, state.session, tree, effect).finally(() => running.delete(key));
      running.set(key, run);
    }
    return run;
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
  const named = await verdictTree(ctx, exit, tree, signal);
  if (signal.aborted) return { kind: "aborted" };
  // With no tree to name, the pass answers this call and is recorded for none.
  if (named === undefined) return { kind: "receipt", receipt };
  receipt.tree = named;
  const quest = await record(update, receipt);
  if (quest !== undefined) {
    const { command, ms, by } = receipt;
    await row(ctx, session, quest, { command, exit, tree: named, ms, by, counted: true });
  }
  return { kind: "receipt", receipt };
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
