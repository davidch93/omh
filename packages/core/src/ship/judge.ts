// Judges one push for the ship guard (`guard.ts`): reads the commit and what is beside it, runs what
// the verdict still waits for, the check (#60), the Critic's review (#20) or both, and reads again.
import { resolveCheck, type UnnamedCheck } from "../gate/check";
import { createEnsureReceipt, type Ensured, type EnsureReceipt, heldFor } from "../gate/receipts";
import { commitTree, headTree, type ReadOptions, topLevel, treeHash, treeIn } from "../git";
import { openRefusal, type QuestState } from "../graph/quest";
import type { Notice } from "../host/types";
import { omhDir } from "../paths";
import { unpublished } from "../review/change";
import { createReviewOnce, type ReviewOnce, type ReviewRequest } from "../review/critic";
import type { ModuleContext } from "../runtime/module";
import { readLeftOut } from "./left-out";
import type { Sent, Ship } from "./line";
import { createNameCheck } from "./name-check";
import {
  afterReview,
  checkPassed,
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
}

export function createJudge(ctx: ModuleContext): Judge {
  const parts: JudgeParts = {
    ctx,
    ensureReceipt: createEnsureReceipt(ctx),
    reviewOnce: createReviewOnce(ctx),
    told: new Map(),
  };
  const nameCheck = createNameCheck(ctx);
  return async (attempt, signal) => {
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

/** Looks at the push, and runs what its verdict waits for. */
async function settled(parts: JudgeParts, attempt: Asked, signal: AbortSignal): Promise<Seen> {
  const first = await look(parts, attempt, signal);
  const wait = await waitFor(parts.ctx, first, signal);
  return wait ? hold(parts, attempt, first, wait, signal) : first;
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
  attempt: Asked,
  first: Seen,
  { state, run, review }: Wait,
  signal: AbortSignal
): Promise<Seen> {
  const { ctx, reviewOnce } = parts;
  const { session } = attempt;
  await sayWaiting(ctx, session, { run, review }, signal);
  const [ran, reviewed] = await Promise.all([
    run && runCheck(parts, state, run.tree, signal),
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
  const refused = ran?.kind === "refused";
  const { verdict: read, ...rest } = await look(parts, attempt, signal, refused);
  if (read.kind === "unnamed") return { ...rest, verdict: read };
  const verdict = back ? afterReview(read, back) : read;
  if (refused) await sayUnchecked(ctx, session, ran.check, verdict, signal);
  return { ...rest, verdict };
}

/** OMH's run of the check. Its pass is told at once, since the review often takes longer. */
async function runCheck(
  { ctx, ensureReceipt }: JudgeParts,
  state: QuestState,
  tree: string,
  signal: AbortSignal
): Promise<Ensured> {
  const { session } = state;
  const update = (fn: (s: QuestState) => QuestState) => ctx.runner.update(session, fn);
  const ran = await ensureReceipt(state, tree, { signal, update });
  if (ran.kind === "receipt" && ran.receipt.exit === 0) {
    await say(ctx, session, checkPassed(ran.receipt), signal);
  }
  return ran;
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

/** Says what the push waits for. */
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
 * was refused, the Conductor's own may have ended, and a refusal over a defect needs no such word.
 */
async function sayUnchecked(
  ctx: ModuleContext,
  session: string,
  check: string,
  verdict: ShipVerdict,
  signal: AbortSignal
): Promise<void> {
  const asks = verdict.kind === "ask" && verdict.rule === "no-receipt";
  if (asks) await say(ctx, session, uncheckedPush(check), signal);
}

/**
 * Reads what the push would send, and what is there beside it, and gives the verdict. `checkRefused`:
 * the host's permissions have just kept OMH from running the check for it.
 */
async function look(
  { ctx, told }: JudgeParts,
  attempt: Asked,
  signal: AbortSignal,
  checkRefused = false
): Promise<Seen> {
  const { session, dir, once } = attempt;
  const quest = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") return { state: quest, verdict: unreadable(dir, head.reason) };
  const tree = treeIn(head);
  const commit = JSON.stringify([quest?.quest, tree]);
  const read = await pushOf(ctx, attempt, quest?.startTree, tree, signal);
  const push = { ...read, told: told.get(session) === commit, checkRefused, once };
  const state = quest && heldFor(quest, push.check);
  const verdict = shipCheck(state, push);
  if (verdict.kind === "refuse") {
    if (verdict.rule === "uncommitted") told.set(session, commit);
    if (verdict.rule === "elsewhere") {
      await ctx.runner.update(session, (s) => ({ ...s, elsewhereRefused: true }));
    }
  }
  return { state, verdict, push };
}

async function pushOf(
  ctx: ModuleContext,
  ship: Ship,
  startTree: string | undefined,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Omit<Push, "told" | "checkRefused" | "once">> {
  const [work, place, check, beyond] = await Promise.all([
    treeHash(ship.dir, { signal }),
    placeOf(ctx, ship.dir, { signal }),
    resolveCheck(ctx),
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
    ...place,
  };
}

/** Every worktree of a repo shares OMH's directory, which tells one from another repo. */
async function placeOf(
  { root, dir: own }: ModuleContext,
  dir: string,
  options: ReadOptions
): Promise<Pick<Push, "inRoot" | "worktree">> {
  const top = await topLevel(dir, options);
  if (top.kind !== "ok") return { inRoot: false, worktree: undefined };
  if (top.dir === root) return { inRoot: true, worktree: undefined };
  const shared = await omhDir(dir, options);
  const sameRepo = shared.kind === "ok" && shared.dir === own;
  return { inRoot: false, worktree: sameRepo ? top.dir : undefined };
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
