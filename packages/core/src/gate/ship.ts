// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. When nothing has run the check, OMH runs it while the push waits (#60), and
// with `flags.critic` on, the Critic reviews what a quest's first push would publish (#20). The guard
// guides the Conductor and is no security boundary: a line can hide a push from it, and the user can
// always push from their own terminal.
import { headTree, topLevel, treeHash } from "../git";
import type { QuestState } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import { isSmall, unpublished } from "../review/change";
import { createReviewOnce, type ReviewOnce, type ReviewRequest } from "../review/critic";
import type { ModuleContext, OmhModule } from "../runtime/module";
import type { TraceEntry } from "../trace";
import { createCalls } from "./calls";
import { resolveCheck } from "./check";
import { createHeadMoves, type HeadMoves } from "./head-moves";
import { readLeftOut } from "./left-out";
import { createEnsureReceipt, type EnsureReceipt } from "./receipts";
import {
  afterReview,
  failedCheck,
  type Push,
  reviewing,
  runningCheck,
  type ShipVerdict,
  shipCheck,
  unreadable,
  unreviewed,
} from "./ship-check";
import { movesHead, type Ship, shipIn } from "./ship-line";

type ShipRow = Extract<TraceEntry, { kind: "ship" }>;

/** Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest. */
export const shipGuard: OmhModule = {
  name: "ship",
  register: async (ctx) => {
    /** The pushes that may run. */
    const passed = createCalls<Passed>();
    const moves = createHeadMoves();
    const guard: Guard = {
      ctx,
      ensureReceipt: createEnsureReceipt(ctx),
      reviewOnce: createReviewOnce(ctx),
      told: new Map(),
    };
    /** Refuses the push, or says how it runs. */
    const letThrough = async (call: ShellCall, attempt: Attempt, signal: AbortSignal) => {
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const { refusal, ...judged } = await decide(guard, attempt, signal).catch(
        (failure: unknown): Judged => ({
          refusal: `OMH could not judge this push: ${messageOf(failure)}. Ask the user to push it.`,
        })
      );
      if (refusal !== undefined) {
        moves.end(call);
        throw new ToolRefusal(refusal);
      }
      passed.set(call, { dir: attempt.dir, ...(attempt.movesHead ? {} : judged) });
      // Else `tail` exits 0 for a push that failed, and the quest would end as shipped.
      return attempt.intoTail ? { pipefail: true } : undefined;
    };
    await ctx.host.onToolBefore(async (call, signal) => {
      if (!isConductorShell(call)) return undefined;
      // Before anything is awaited, since a push sent beside this call must find it.
      if (movesHead(call.command)) moves.start(call);
      const attempt = attemptOf(ctx, moves, call);
      return attempt && letThrough(call, attempt, signal);
    });
    await ctx.host.onToolAfter(async (call, result) => {
      moves.end(call, result);
      const push = passed.take(call);
      if (push === undefined || result.exitCode !== 0) return;
      const { dir, work } = push;
      const tree = push.tree ?? treeIn(await headTree(dir, { signal: ctx.signal }));
      if (tree === undefined) return;
      await ctx.runner.dispatch(call.session.id, { on: "shipped", tree, work });
    });
  },
};

interface Guard {
  ctx: ModuleContext;
  ensureReceipt: EnsureReceipt;
  reviewOnce: ReviewOnce;
  /**
   * By session, the quest and the tree of the commit last refused over the files it leaves out. In
   * memory, so after a reload it may be refused once more.
   */
  told: Map<string, string>;
}

interface Passed {
  dir: string;
  /**
   * The tree the guard judged, since a command after the push may move `HEAD` to one nobody checked.
   * `undefined` when one before or beside it could, with the user's yes: then `HEAD` names it once
   * it ran.
   */
  tree?: string | undefined;
  /** The work tree then, when the commit leaves out nothing that the quest changed. */
  work?: string | undefined;
}

/** What the guard made of a push, with the refusal if it may not run. */
interface Judged extends Omit<Passed, "dir"> {
  refusal?: string | undefined;
}

/** With `movesHead` set too when another call that can move `HEAD` may still run. */
interface Attempt extends Ship {
  session: string;
  command: string;
}

type ShellCall = Extract<ToolCall, { kind: "shell" }>;

/**
 * Judging the Conductor's calls alone is enough: the only subagents it may start are Scouts, whose
 * shell cannot push (#23).
 */
const isConductorShell = (call: ToolCall): call is ShellCall =>
  call.kind === "shell" && call.agent === AGENT.conductor;

/** The push in `call`, if there is one. */
function attemptOf(
  { config }: ModuleContext,
  moves: HeadMoves,
  call: ShellCall
): Attempt | undefined {
  const { command, cwd, session } = call;
  const ship = shipIn(command, cwd, config.ship.patterns);
  if (ship === undefined) return undefined;
  // `||`, since asking uses up the hold of a call in the background.
  return { ...ship, movesHead: ship.movesHead || moves.hold(call), session: session.id, command };
}

/** Judges the push, asks the user if it must, and writes the row. */
async function decide(guard: Guard, attempt: Attempt, signal: AbortSignal): Promise<Judged> {
  const { ctx } = guard;
  const { session, command } = attempt;
  const { state, verdict, push } = await judge(guard, attempt, signal);
  const tree = push?.headTree;
  const { refusal, ...ruling } = await settle(verdict, (question) =>
    ctx.host.ask({ id: session }, question, { signal })
  );
  if (state !== undefined) {
    const { quest } = state;
    const row: ShipRow = { kind: "ship", ts: ctx.now(), session, quest, command, ...ruling };
    if (tree !== undefined) row.tree = tree;
    if (verdict.kind !== "ok" && verdict.rule !== undefined) row.rule = verdict.rule;
    await ctx.trace.append(row);
  }
  return { refusal, tree, work: push?.leftOut?.quest.length === 0 ? push.workTree : undefined };
}

interface Judgement {
  /** The session's quest, as the verdict read it. */
  state: QuestState | undefined;
  verdict: ShipVerdict;
  /** `undefined` when git could not read the commit. */
  push?: Push;
}

async function judge(guard: Guard, attempt: Attempt, signal: AbortSignal): Promise<Judgement> {
  const first = await look(guard, attempt, signal);
  const wait = await waitFor(guard.ctx, first, signal);
  return wait ? hold(guard, attempt, first, wait, signal) : first;
}

/** What a push waits for: OMH's run of the check on the work tree, the Critic's review, or both. */
interface Wait {
  state: QuestState;
  run: { check: string; tree: string } | undefined;
  review: ReviewRequest | undefined;
}

/**
 * When a run of the check is the next step, OMH makes it, instead of sending the Conductor to. Any
 * other refusal or question comes before a review.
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
  if (verdict.kind !== "ok" && run === undefined) return undefined;
  const review = await reviewFor(ctx, state, push, signal);
  return run || review ? { state, run, review } : undefined;
}

/**
 * A quest gets one review (#20): at its first push from the root that would publish more than a small
 * change. One that changed nothing gets none, so work the user did alone goes out as it is.
 */
async function reviewFor(
  { config, root }: ModuleContext,
  state: QuestState,
  { headTree: tree, workTree, inRoot }: Push,
  signal: AbortSignal
): Promise<ReviewRequest | undefined> {
  if (!config.flags.critic || state.reviews.length > 0 || !inRoot) return undefined;
  if (tree === undefined || tree === state.shippedTree) return undefined;
  if (workTree === state.startTree) return undefined;
  const change = await unpublished(root, tree, { signal });
  // A change that git cannot show may not be small. Its review fails too, and says why.
  if (change.kind === "ok" && isSmall(change.stat, config.small)) return undefined;
  return { state, tree, change, signal };
}

/**
 * Runs what the push waits for, all at once, and gives the verdict. A pass speaks for the tree it
 * left, which may hold a file the check wrote, and `HEAD` may have moved meanwhile, so then
 * everything is read again, as for a new push.
 */
async function hold(
  guard: Guard,
  attempt: Attempt,
  first: Judgement,
  { state, run, review }: Wait,
  signal: AbortSignal
): Promise<Judgement> {
  const { ctx, ensureReceipt, reviewOnce } = guard;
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
  const { verdict, ...rest } =
    run && ran?.kind === "receipt" && ran.receipt.exit !== 0
      ? { ...first, verdict: failedCheck(run.check, ran.receipt) }
      : await look(guard, attempt, signal);
  return { ...rest, verdict: reviewed ? afterReview(verdict, reviewed.review) : verdict };
}

/** Reads what the push would send, and what is there beside it, and gives the verdict. */
async function look(
  { ctx, told }: Guard,
  attempt: Attempt,
  signal: AbortSignal
): Promise<Judgement> {
  const { session, dir } = attempt;
  const state = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") return { state, verdict: unreadable(dir, head.reason) };
  const tree = treeIn(head);
  const commit = JSON.stringify([state?.quest, tree]);
  const read = await pushOf(ctx, attempt, state?.startTree, tree, signal);
  const push = { ...read, told: told.get(session) === commit };
  const verdict = shipCheck(state, push);
  if (verdict.kind === "refuse" && verdict.rule === "uncommitted") told.set(session, commit);
  return { state, verdict, push };
}

const treeIn = (head: Awaited<ReturnType<typeof headTree>>) =>
  head.kind === "ok" ? head.tree : undefined;

async function pushOf(
  ctx: ModuleContext,
  ship: Ship,
  startTree: string | undefined,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Omit<Push, "told">> {
  const [work, top, check] = await Promise.all([
    treeHash(ship.dir, { signal }),
    topLevel(ship.dir, { signal }),
    resolveCheck(ctx.root, ctx.config),
  ]);
  const workTree = work.kind === "ok" ? work.tree : undefined;
  const trees = { start: startTree, head: headTree, work: workTree };
  return {
    dir: ship.dir,
    movesHead: ship.movesHead,
    check,
    headTree,
    workTree,
    leftOut: await readLeftOut(ship.dir, trees, { signal }),
    root: ctx.root,
    inRoot: top.kind === "ok" && top.dir === ctx.root,
  };
}

interface Ruling extends Pick<ShipRow, "verdict" | "reason"> {
  /** What the Conductor reads when the push may not run. */
  refusal?: string;
}

/** Asks the user if the verdict says so. Only `Push` lets it run: the Conductor reads any text. */
async function settle(
  verdict: ShipVerdict,
  asks: (question: Question) => Promise<Answer>
): Promise<Ruling> {
  if (verdict.kind === "ok") return { verdict: "ok" };
  if (verdict.kind === "refuse") {
    const { reason } = verdict;
    return { verdict: "refused", reason, refusal: reason };
  }
  const { question } = verdict;
  const answer = await asks({
    text: question,
    options: [
      { id: "push", label: "Push" },
      { id: "cancel", label: "Don't push" },
    ],
  });
  if (answer.kind === "option" && answer.id === "push") {
    return { verdict: "confirmed", reason: question };
  }
  return {
    verdict: answer.kind === "dismissed" ? "refused" : "declined",
    reason: question,
    refusal: `OMH asked the user: ${question}\n\n${saidOf(answer)} Settle it with them before you push again.`,
  };
}

function saidOf(answer: Answer): string {
  if (answer.kind === "dismissed") return "They gave no answer.";
  return answer.kind === "text" ? `They answered: "${answer.text.trim()}".` : "They said no.";
}

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);
