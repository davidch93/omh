// Judges one push for the ship guard (`guard.ts`): reads the commit and what is beside it, runs what
// the verdict still waits for, the check (#60), the Critic's review (#20) or both, and reads again.
import { resolveCheck } from "../gate/check";
import { createEnsureReceipt, type EnsureReceipt } from "../gate/receipts";
import { commitTree, headTree, topLevel, treeHash, treeIn } from "../git";
import { openRefusal, type QuestState } from "../graph/quest";
import { unpublished } from "../review/change";
import { createReviewOnce, type ReviewOnce, type ReviewRequest } from "../review/critic";
import type { ModuleContext } from "../runtime/module";
import { readLeftOut } from "./left-out";
import type { Sent, Ship } from "./line";
import {
  afterReview,
  failedCheck,
  type Push,
  reviewing,
  runningCheck,
  type ShipVerdict,
  shipCheck,
  uncheckedPush,
  unreadable,
  unreviewed,
} from "./verdict";

/** With `movesHead` set too when another call that can move `HEAD` may still run. */
export interface Attempt extends Ship {
  session: string;
  command: string;
}

export interface Judgement {
  /** The session's quest, as the verdict read it. */
  state: QuestState | undefined;
  verdict: ShipVerdict;
  /** `undefined` when git could not read the commit. */
  push?: Push;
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
   * memory, so after a reload it may be refused once more.
   */
  told: Map<string, string>;
}

export function createJudge(ctx: ModuleContext): Judge {
  const parts: JudgeParts = {
    ctx,
    ensureReceipt: createEnsureReceipt(ctx),
    reviewOnce: createReviewOnce(ctx),
    told: new Map(),
  };
  return async (attempt, signal) => {
    const first = await look(parts, attempt, signal);
    const wait = await waitFor(ctx, first, signal);
    return wait ? hold(parts, attempt, first, wait, signal) : first;
  };
}

/**
 * When a run of the check is the next step, OMH makes it, instead of sending the Conductor to. Any
 * other refusal comes before a review. A question comes after it (#99), or the user's yes would send
 * the commit out unread.
 */
async function waitFor(
  ctx: ModuleContext,
  { state, verdict, push }: Judgement,
  signal: AbortSignal
): Promise<Wait | undefined> {
  if (state === undefined || push === undefined) return undefined;
  const { check, workTree } = push;
  const unchecked = verdict.kind === "refuse" && verdict.rule === "no-receipt";
  // When git cannot hash the work tree, a run would speak for no tree.
  const run = unchecked && check && workTree ? { check, tree: workTree } : undefined;
  if (verdict.kind === "refuse" && run === undefined) return undefined;
  const review = await reviewFor(ctx, state, push, signal);
  return run || review ? { state, run, review } : undefined;
}

/**
 * A quest gets a review at its first push from the root that would publish a change (#20), whatever
 * its size (#119), and another for the commit that follows a refusal, which nobody else reads (#17),
 * unless the user has overruled it. One that changed nothing gets none, so work the user did alone
 * goes out as it is.
 */
async function reviewFor(
  { config, root }: ModuleContext,
  state: QuestState,
  { headTree: tree, workTree, inRoot }: Push,
  signal: AbortSignal
): Promise<ReviewRequest | undefined> {
  const { reviews } = state;
  if (!config.flags.critic || !inRoot || reviews.length >= config.review.maxPerQuest) {
    return undefined;
  }
  if (reviews.length > 0 && openRefusal(state) === undefined) return undefined;
  if (tree === undefined || tree === state.shippedTree) return undefined;
  if (workTree === state.startTree || reviews.some((held) => held.tree === tree)) return undefined;
  const change = await unpublished(root, tree, { signal });
  // When git cannot show the change, there may be one. Its review fails too, and says why.
  if (change.kind === "ok" && change.stat.files.length === 0) return undefined;
  return { state, tree, change, signal };
}

/**
 * Runs what the push waits for, all at once, and gives the verdict. A pass speaks for the tree it
 * left, which may hold a file the check wrote, and `HEAD` may have moved meanwhile, so then
 * everything is read again, as for a new push.
 */
async function hold(
  parts: JudgeParts,
  attempt: Attempt,
  first: Judgement,
  { state, run, review }: Wait,
  signal: AbortSignal
): Promise<Judgement> {
  const { ctx, ensureReceipt, reviewOnce } = parts;
  const { session } = attempt;
  const notice = review
    ? reviewing(review.tree, run?.check)
    : run && runningCheck(run.check, run.tree);
  // After an interrupt, a notice would restart the run the user stopped.
  if (notice && !signal.aborted) await ctx.host.postNotice({ id: session }, notice);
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
    return { ...first, verdict: failedCheck(run.check, ran.receipt, back) };
  }
  const refused = ran?.kind === "refused";
  const { verdict: read, ...rest } = await look(parts, attempt, signal, refused);
  const verdict = back ? afterReview(read, back) : read;
  if (refused) await sayUnchecked(ctx, session, ran.check, verdict, signal);
  return { ...rest, verdict };
}

/**
 * Says that nothing checked the push, when that is what the user is about to be asked. While OMH's run
 * was refused, the Conductor's own may have ended, and a refusal over a defect needs no such word.
 */
async function sayUnchecked(
  { host }: ModuleContext,
  session: string,
  check: string,
  verdict: ShipVerdict,
  signal: AbortSignal
): Promise<void> {
  const asks = verdict.kind === "ask" && verdict.rule === "no-receipt";
  // Not after an interrupt, as before the run.
  if (asks && !signal.aborted) await host.postNotice({ id: session }, uncheckedPush(check));
}

/**
 * Reads what the push would send, and what is there beside it, and gives the verdict. `checkRefused`:
 * the host's permissions have just kept OMH from running the check for it.
 */
async function look(
  { ctx, told }: JudgeParts,
  attempt: Attempt,
  signal: AbortSignal,
  checkRefused = false
): Promise<Judgement> {
  const { session, dir } = attempt;
  const state = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") return { state, verdict: unreadable(dir, head.reason) };
  const tree = treeIn(head);
  const commit = JSON.stringify([state?.quest, tree]);
  const read = await pushOf(ctx, attempt, state?.startTree, tree, signal);
  const push = { ...read, told: told.get(session) === commit, checkRefused };
  const verdict = shipCheck(state, push);
  if (verdict.kind === "refuse" && verdict.rule === "uncommitted") told.set(session, commit);
  return { state, verdict, push };
}

async function pushOf(
  ctx: ModuleContext,
  ship: Ship,
  startTree: string | undefined,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Omit<Push, "told" | "checkRefused">> {
  const [work, top, check, beyond] = await Promise.all([
    treeHash(ship.dir, { signal }),
    topLevel(ship.dir, { signal }),
    resolveCheck(ctx.root, ctx.config),
    beyondHead(ship, headTree, signal),
  ]);
  const workTree = treeIn(work);
  const trees = { start: startTree, head: headTree, work: workTree };
  return {
    dir: ship.dir,
    movesHead: ship.movesHead,
    ...beyond,
    check,
    headTree,
    workTree,
    leftOut: await readLeftOut(ship.dir, trees, { signal }),
    root: ctx.root,
    inRoot: top.kind === "ok" && top.dir === ctx.root,
  };
}

/** What the line sends that is not known to be the commit with `headTree`. */
async function beyondHead(
  { dir, sends }: Ship,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Pick<Push, "others" | "unread">> {
  const others: Sent[] = [];
  const unread: Sent[] = [];
  for (const sent of sends) {
    if (sent.kind === "every") {
      others.push(sent);
      continue;
    }
    if (sent.ref === "HEAD" && sent.dir === dir) continue;
    const tree = treeIn(await commitTree(sent.dir, sent.ref, { signal }));
    if (tree === undefined) unread.push(sent);
    else if (tree !== headTree) others.push(sent);
  }
  return { others, unread };
}
