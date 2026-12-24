// What a run of the check leaves behind, whoever ran it (#16): the tree it speaks for, its receipt in
// the quest, and its row in the trace.
import { treeHash, treeIn } from "../git";
import { QUEST_LIMITS, type QuestState, type Receipt } from "../graph/quest";
import type { FeatureContext } from "../runtime/module";
import type { EntryOf } from "../trace/rows";
import type { ResolvedCheck } from "./check";

/** `state` with the receipts of `check` alone, so with none when the project has no check. */
export function heldFor(state: QuestState, check: ResolvedCheck): QuestState {
  const receipts = state.receipts.filter(
    (held) => check.kind === "command" && held.check?.command === check.command
  );
  return { ...state, receipts };
}

/**
 * The tree a run's exit code speaks for, the one rule for the Conductor's runs and OMH's. A pass
 * names the tree the run left, so a check that fixes files, or writes a new snapshot, vouches for
 * the result. A failure names the tree the run started on: a fixer that rewrote files and failed,
 * as pre-commit does, failed that tree, and the tree it left is still to be checked. A failure
 * OMH did not see start names the tree it left. `undefined` when that tree cannot be hashed.
 */
export async function verdictTree(
  ctx: FeatureContext,
  exit: number | null,
  start: string | undefined,
  signal: AbortSignal
): Promise<string | undefined> {
  if (exit !== 0 && start !== undefined) return start;
  return leftTree(ctx, signal);
}

export async function leftTree(
  ctx: FeatureContext,
  signal = ctx.signal
): Promise<string | undefined> {
  return treeIn(await treeHash(ctx.root, { signal }));
}

/**
 * Appends `receipt`, keeping the latest `QUEST_LIMITS.receipts`: an older tree is checked again,
 * which costs a run, never a verdict. Those of another check on the same tree go, so what reads a
 * tree's receipt once it is recorded finds this check's. Resolves to the quest it went into, if there
 * is one.
 */
export async function recordReceipt(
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

export async function traceRun(
  ctx: FeatureContext,
  session: string,
  quest: number,
  fields: RunFields<EntryOf<"receipt">>
): Promise<void> {
  await ctx.trace.append({ kind: "receipt", ts: ctx.now(), session, quest, ...fields });
}

/** Its end, where a check prints its summary, cut between characters. */
export const tailOf = (output: string) => [...output].slice(-QUEST_LIMITS.tailChars).join("");
