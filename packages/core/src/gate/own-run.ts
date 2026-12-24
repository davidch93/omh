// OMH's own run of the check (#16), made only when no receipt matches the tree that a stop
// (`verify/effect.ts`) or a push (`ship/judge.ts`) asks about.
import { type QuestState, type Receipt, receiptOn } from "../graph/quest";
import type { FeatureContext, LongEffectContext } from "../runtime/module";
import { createShare } from "../share";
import { type NamedCheck, type ResolvedCheck, resolveCheck } from "./check";
import { heldFor, recordReceipt, tailOf, traceRun, verdictOf } from "./record";

export type Ensured =
  /** `ran`: OMH ran the check for this call, instead of finding the receipt in the quest. */
  | { kind: "receipt"; receipt: Receipt; ran: boolean }
  /** No command resolves: nothing names one, or the user said that the project has none. */
  | { kind: "unverified"; noCheck: Exclude<ResolvedCheck, NamedCheck>["kind"] }
  /** The host's permissions did not let OMH run `check`, so nothing was recorded. */
  | { kind: "refused"; check: string }
  /**
   * `check` passed, but something else at work moved the tree in OMH's run and in the next, so neither
   * is a receipt. `tree` is the one the last run left.
   */
  | { kind: "moved"; check: string; tree: string }
  /** The caller's `signal` aborted while the check ran, so nothing was recorded. */
  | { kind: "aborted" };

/** OMH's run settled nothing. */
export type Unsettled = Extract<Ensured, { kind: "refused" | "moved" }>;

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
      const first = await runCheck(ctx, check, state, tree, effect);
      // Once more on the tree that is there now, and no third time: a dev server that logs into the
      // work tree would move it in every run.
      const ran =
        first.kind === "moved" ? await runCheck(ctx, check, state, first.tree, effect) : first;
      if (ran.kind === "receipt" && ran.receipt.exit === 0) {
        await onPass?.(session, ran.receipt, effect.signal);
      }
      return ran;
    });
  };
}

/**
 * Runs `check` once on `tree`, and names the tree its exit code speaks for as the Conductor's
 * runs do (`verdictOf`). A timeout or a missing exit code fails.
 */
async function runCheck(
  ctx: FeatureContext,
  check: NamedCheck,
  state: QuestState,
  tree: string,
  { signal, update }: Pick<LongEffectContext, "signal" | "update">
): Promise<Ensured> {
  const { session } = state;
  const { command, source } = check;
  const beside = ctx.atWork.watch();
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
  const verdict = await verdictOf(ctx, exit, { tree, beside }, signal);
  if (signal.aborted) return { kind: "aborted" };
  // With no tree to name, the pass answers this call and is recorded for none.
  if (verdict === undefined) return ensured;
  const row = { command, exit, tree: verdict.tree, ms: ran.ms, by: "omh" } as const;
  if (verdict.moved) {
    await traceRun(ctx, session, state.quest, { ...row, counted: false, reason: "moved" });
    return { kind: "moved", check: command, tree: verdict.tree };
  }
  receipt.tree = verdict.tree;
  const quest = await recordReceipt(update, receipt);
  if (quest !== undefined) await traceRun(ctx, session, quest, { ...row, counted: true });
  return ensured;
}
