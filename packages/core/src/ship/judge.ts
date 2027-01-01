// Judges one push for the ship guard (`guard.ts`): reads the commit and what is beside it, runs what
// the verdict still waits for, the check (#60), the Critic's review (#20) or both, and reads again.
import type { UnnamedCheck } from "../gate/check";
import { createEnsureReceipt, type EnsureReceipt } from "../gate/own-run";
import { heldFor } from "../gate/record";
import { headTree, treeIn } from "../git";
import type { QuestState } from "../graph/quest";
import { firstSinceWord, reviewLeft, reviewOn } from "../graph/reviews";
import type { Unsettled } from "../graph/types";
import type { Notice } from "../host/types";
import { unpublished } from "../review/change";
import { createReviewOnce, type ReviewOnce, type ReviewRequest } from "../review/critic";
import type { ModuleContext } from "../runtime/module";
import type { Ship } from "./line";
import { createNameCheck } from "./name-check";
import { checkPassed, reviewing, runningCheck, uncheckedPush, unreviewedPush } from "./notices";
import { placeOf, readPush } from "./push";
import {
  afterReview,
  failedCheck,
  type Push,
  type ShipVerdict,
  shipCheck,
  unreadable,
  unreviewed,
} from "./verdict";

/** With `movesHead` set too when another call that can move `HEAD` may still run. */
export interface Attempt extends Ship {
  session: string;
  command: string;
}

export interface Judgement<V = ShipVerdict> {
  /** The session's quest, as the verdict read it: with the receipts of the push's check alone. */
  state: QuestState | undefined;
  verdict: V;
  /** `undefined` when git could not read the commit. */
  push?: Push;
}

/** As one look at the push gives it: with no check named, the user has to name one first. */
type Seen = Judgement<ShipVerdict | UnnamedCheck>;

/** An attempt as it is looked at: `once` when the user lets it go without a check. */
interface Asked extends Attempt {
  once: boolean;
}

export type Judge = (attempt: Attempt, signal: AbortSignal) => Promise<Judgement>;

/** What a push waits for: OMH's run of the check on the work tree, the Critic's review, or both. */
interface Wait {
  state: QuestState;
  run: { check: string; tree: string } | undefined;
  review: ReviewRequest | undefined;
}

interface JudgeParts {
  ctx: ModuleContext;
  ensureReceipt: EnsureReceipt;
  reviewOnce: ReviewOnce;
  /**
   * By session, the quest and the tree of the commit last refused over the files it leaves out. In
   * memory, so after a reload or a move it may be refused once more.
   */
  told: Map<string, string>;
  /**
   * The same, over a work tree that git could not hash. Apart from `told`, or the Conductor would never
   * hear of a file that the commit leaves out, once git can tell.
   */
  toldUnhashed: Map<string, string>;
}

export function createJudge(ctx: ModuleContext): Judge {
  const parts: JudgeParts = {
    ctx,
    // Told as soon as the check ends, since the review often takes longer.
    ensureReceipt: createEnsureReceipt(ctx, (session, receipt, signal) =>
      say(ctx, session, checkPassed(receipt), signal)
    ),
    reviewOnce: createReviewOnce(ctx),
    told: new Map(),
    toldUnhashed: new Map(),
  };
  const nameCheck = createNameCheck(ctx);
  return async (attempt, signal) => {
    // A push from elsewhere gets no review, so a quest of its own would be for nothing.
    const { inRoot } = await placeOf(ctx, attempt.dir, { signal });
    if (inRoot) await ctx.runner.startNext(attempt.session);
    // The answer comes first and the review after it, so no yes sends a commit out unread (#99). Each
    // turn takes an answer from the user, so it ends with them.
    let once = false;
    for (;;) {
      const { verdict, ...seen } = await settled(parts, { ...attempt, once }, signal);
      if (verdict.kind !== "unnamed") return { ...seen, verdict };
      const named = await nameCheck(attempt.session, signal);
      if (named.kind === "refused" || named.kind === "aborted") {
        const { question, answer } = named;
        return { ...seen, verdict: { kind: "answered", rule: "no-check", question, answer } };
      }
      once = named.kind === "once";
    }
  };
}

/**
 * Looks at the push, runs what its verdict waits for, and says so when nothing reviewed it. The review
 * may have been of another commit than the one to go out: `HEAD` has moved, or the push joined a review
 * under way. So it looks again for what is due, and each review counts towards the cap.
 */
async function settled(parts: JudgeParts, attempt: Asked, signal: AbortSignal): Promise<Seen> {
  let seen = await look(parts, attempt, signal);
  for (;;) {
    const wait = await waitFor(parts.ctx, seen, signal);
    if (wait === undefined) break;
    const { state, push } = seen;
    seen = await hold(parts, attempt, seen, wait, signal);
    if (seen.verdict.kind === "refuse") break;
    // A quest that a prompt started meanwhile doesn't know of the review that this commit just had.
    const sameCommit = seen.push?.headTree === push?.headTree;
    if (sameCommit && seen.state?.quest !== state?.quest) break;
  }
  await sayUnreviewed(parts.ctx, attempt.session, seen, signal);
  return seen;
}

/**
 * When a run of the check is the next step, OMH makes it, instead of sending the Conductor to. Any
 * other refusal comes before a review. A question comes after it (#99), or the user's yes would send
 * the commit out unread.
 */
async function waitFor(
  ctx: ModuleContext,
  { state, verdict, push }: Seen,
  signal: AbortSignal
): Promise<Wait | undefined> {
  if (state === undefined || push === undefined || verdict.kind === "unnamed") return undefined;
  const { check, workTree } = push;
  const unchecked = verdict.kind === "refuse" && verdict.rule === "no-receipt";
  // When git cannot hash the work tree, a run would speak for no tree.
  const run =
    unchecked && check.kind === "command" && workTree
      ? { check: check.command, tree: workTree }
      : undefined;
  if (verdict.kind === "refuse" && run === undefined) return undefined;
  const review = await reviewFor(ctx, state, push, signal);
  return run || review ? { state, run, review } : undefined;
}

/**
 * A quest gets a review of each `unreviewedCommit` that it pushes, up to `review.maxPerQuest` (#229).
 *
 * Minor defects don't refuse a push that the user has just let go `once`: the next would ask them again.
 * Nor do they when no review is left for their fix, which would go out unread in place of this commit.
 */
async function reviewFor(
  ctx: ModuleContext,
  state: QuestState,
  push: Push,
  signal: AbortSignal
): Promise<ReviewRequest | undefined> {
  const { maxPerQuest } = ctx.config.review;
  if (!reviewLeft(state, maxPerQuest)) return undefined;
  const commit = await unreviewedCommit(ctx, state, push, signal);
  if (commit === undefined) return undefined;
  const fixMinors = !push.once && firstSinceWord(state) && maxPerQuest > 1;
  return { state, ...commit, fixMinors, signal };
}

/**
 * The pushed commit, if it is the Critic's to read and no review has been of it. It is one to read when
 * it comes from the root and has a change to publish, whatever its size (#119) and whoever made it, also
 * before the quest (#176). A review in an earlier quest of the session counts, if the commit never went
 * out, and so does one of this quest that never came back, which has its own notice.
 */
async function unreviewedCommit(
  { config, root }: ModuleContext,
  state: QuestState,
  { headTree: tree, inRoot }: Push,
  signal: AbortSignal
): Promise<Pick<ReviewRequest, "tree" | "change"> | undefined> {
  if (!config.flags.critic || !inRoot) return undefined;
  if (tree === undefined || tree === state.shippedTree) return undefined;
  if (reviewOn(state, tree)) return undefined;
  const change = await unpublished(root, tree, { signal });
  // When git cannot show the change, there may be one. Its review fails too, and says why.
  if (change.kind === "ok" && change.stat.files.length === 0) return undefined;
  return { tree, change };
}

/**
 * Runs what the push waits for, all at once, and gives the verdict. A pass speaks for the tree it
 * left, which may hold a file the check wrote, and `HEAD` may have moved meanwhile, so then
 * everything is read again, as for a new push.
 */
async function hold(
  parts: JudgeParts,
  attempt: Asked,
  first: Seen,
  { state, run, review }: Wait,
  signal: AbortSignal
): Promise<Seen> {
  const { ctx, ensureReceipt, reviewOnce } = parts;
  const { session } = attempt;
  await sayWaiting(ctx, session, { run, review }, signal);
  const update = (fn: (s: QuestState) => QuestState) => ctx.runner.update(session, fn);
  const [ran, reviewed] = await Promise.all([
    run && ensureReceipt(state, run.tree, { signal, update }),
    review && reviewOnce(review),
  ]);
  if (ran?.kind === "aborted" || reviewed?.kind === "aborted") {
    // With a run to make, the push was refused already.
    return run ? first : { ...first, verdict: unreviewed };
  }
  const last = state.reviews.length + 1 >= ctx.config.review.maxPerQuest;
  const back = reviewed && { review: reviewed.review, last };
  if (run && ran?.kind === "receipt" && ran.receipt.exit !== 0) {
    return { ...first, verdict: failedCheck(ran.receipt, ctx.dir, back) };
  }
  const unsettled = ran?.kind === "refused" || ran?.kind === "moved" ? ran : undefined;
  // What kept OMH's run from a receipt earlier in this push still holds, so the user is still asked.
  const why = unsettled ?? first.push?.unsettled;
  const { verdict: read, ...rest } = await look(parts, attempt, signal, why);
  if (read.kind === "unnamed") return { ...rest, verdict: read };
  const verdict = back ? afterReview(read, back) : read;
  if (unsettled) await sayUnchecked(ctx, session, unsettled, verdict, signal);
  return { ...rest, verdict };
}

/** Posts nothing after an interrupt, since a notice would restart the run the user stopped. */
async function say(
  { host }: ModuleContext,
  session: string,
  notice: Notice,
  signal: AbortSignal
): Promise<void> {
  if (!signal.aborted) await host.postNotice({ id: session }, notice);
}

async function sayWaiting(
  ctx: ModuleContext,
  session: string,
  { run, review }: Omit<Wait, "state">,
  signal: AbortSignal
): Promise<void> {
  const notice = review
    ? reviewing(review.tree, run?.check)
    : run && runningCheck(run.check, run.tree);
  if (notice) await say(ctx, session, notice, signal);
}

/**
 * Says that nothing checked the push, when that is what the user is about to be asked. While OMH's run
 * settled nothing, the Conductor's own may have ended, and a refusal needs no such word.
 */
async function sayUnchecked(
  ctx: ModuleContext,
  session: string,
  unsettled: Unsettled,
  verdict: ShipVerdict,
  signal: AbortSignal
): Promise<void> {
  const asks = verdict.kind === "ask" && verdict.rule === "no-receipt";
  if (asks) await say(ctx, session, uncheckedPush(unsettled), signal);
}

/**
 * Says that nothing reviewed a commit that may go out, in a quest that has had a review (#210): the
 * Conductor would else take it for reviewed too. A review that was due has run by now, so the quest
 * has none left. One with none at all, by `review.maxPerQuest` at 0, has nothing to mix up.
 */
async function sayUnreviewed(
  ctx: ModuleContext,
  session: string,
  { state, verdict, push }: Seen,
  signal: AbortSignal
): Promise<void> {
  if (verdict.kind === "refuse" || verdict.kind === "unnamed") return;
  if (state === undefined || push === undefined || state.reviews.length === 0) return;
  const commit = await unreviewedCommit(ctx, state, push, signal);
  if (commit) await say(ctx, session, unreviewedPush(commit.tree), signal);
}

/**
 * Reads what the push would send, and what is there beside it, and gives the verdict. `unsettled`: why
 * OMH's run of the check, made for this push, gave no receipt.
 */
async function look(
  { ctx, told, toldUnhashed }: JudgeParts,
  attempt: Asked,
  signal: AbortSignal,
  unsettled?: Unsettled
): Promise<Seen> {
  const { session, dir, once } = attempt;
  const quest = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") return { state: quest, verdict: unreadable(dir, head.reason) };
  const tree = treeIn(head);
  const commit = JSON.stringify([quest?.quest, tree]);
  const read = await readPush(ctx, attempt, quest?.startTree, tree, signal);
  const push = {
    ...read,
    told: told.get(session) === commit,
    toldUnhashed: toldUnhashed.get(session) === commit,
    unsettled,
    once,
  };
  const state = quest && heldFor(quest, push.check);
  const verdict = shipCheck(state, push);
  if (verdict.kind === "refuse") {
    if (verdict.rule === "uncommitted") told.set(session, commit);
    if (verdict.rule === "no-receipt" && push.unhashed !== undefined) {
      toldUnhashed.set(session, commit);
    }
    if (verdict.rule === "elsewhere") {
      await ctx.runner.update(session, (s) => ({ ...s, elsewhereRefused: true }));
    }
  }
  return { state, verdict, push };
}
