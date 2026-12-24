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

/** A run of the check as OMH saw it start. */
export interface RunStart {
  /** `undefined` when git could not hash it. */
  tree: string | undefined;
  /** Whether anything else has been at work since (`at-work.ts`). */
  beside: () => boolean;
}

export interface Verdict {
  tree: string;
  /**
   * The check passed, but the tree moved and something else was at work, or OMH did not see the run
   * start and can't tell. So the pass counts for no tree: the check may have read a file before its last
   * edit (#163).
   */
  moved: boolean;
}

/**
 * The tree a run's exit code speaks for, the one rule for the Conductor's runs and OMH's. A pass
 * names the tree the run left, so a check that fixes files, or writes a new snapshot, vouches for
 * the result. Only the check's own edits are vouched for so, and nothing tells them from another's:
 * a tree that `moved` has no verdict. A failure names the tree the run started on: a fixer that
 * rewrote files and failed, as pre-commit does, failed that tree, and the tree it left is still to be
 * checked. A failure OMH did not see start names the tree it left. `undefined` when that tree cannot
 * be hashed.
 */
export async function verdictOf(
  ctx: FeatureContext,
  exit: number | null,
  start: RunStart | undefined,
  signal: AbortSignal
): Promise<Verdict | undefined> {
  if (exit !== 0 && start?.tree !== undefined) return { tree: start.tree, moved: false };
  const tree = await leftTree(ctx, signal);
  if (tree === undefined) return undefined;
  // Asked last, since an edit during the hash is one the check never saw either.
  const alone = start !== undefined && !start.beside();
  return { tree, moved: exit === 0 && tree !== start?.tree && !alone };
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
