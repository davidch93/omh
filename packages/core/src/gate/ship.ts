// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. When nothing has run the check, OMH runs it while the push waits (#60). It
// guides the Conductor and is no security boundary: a line can hide a push from it, and the user can
// always push from their own terminal.
import { headTree, topLevel, treeHash } from "../git";
import type { QuestState } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import type { TraceEntry } from "../trace";
import { createCalls } from "./calls";
import { resolveCheck } from "./check";
import { readLeftOut } from "./left-out";
import { createEnsureReceipt, type EnsureReceipt } from "./receipts";
import {
  failedCheck,
  type Push,
  runningCheck,
  type ShipVerdict,
  shipCheck,
  unreadable,
} from "./ship-check";
import { type Ship, shipIn } from "./ship-line";

type ShipRow = Extract<TraceEntry, { kind: "ship" }>;

/** Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest. */
export const shipGuard: OmhModule = {
  name: "ship",
  register: async (ctx) => {
    /** The pushes that may run. */
    const passed = createCalls<Passed>();
    const guard: Guard = { ctx, ensureReceipt: createEnsureReceipt(ctx), told: new Map() };
    await ctx.host.onToolBefore(async (call, signal) => {
      const attempt = attemptOf(ctx, call);
      if (attempt === undefined) return undefined;
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const { refusal, ...judged } = await decide(guard, attempt, signal).catch(
        (failure: unknown): Judged => ({
          refusal: `OMH could not judge this push: ${messageOf(failure)}. Ask the user to push it.`,
        })
      );
      if (refusal !== undefined) throw new ToolRefusal(refusal);
      passed.set(call, { dir: attempt.dir, ...(attempt.movesHead ? {} : judged) });
      // Else `tail` exits 0 for a push that failed, and the quest would end as shipped.
      return attempt.intoTail ? { pipefail: true } : undefined;
    });
    await ctx.host.onToolAfter(async (call, result) => {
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
   * `undefined` when one before it could, with the user's yes: then `HEAD` names it once it ran.
   */
  tree?: string | undefined;
  /** The work tree then, when the commit leaves out nothing that the quest changed. */
  work?: string | undefined;
}

/** What the guard made of a push, with the refusal if it may not run. */
interface Judged extends Omit<Passed, "dir"> {
  refusal?: string | undefined;
}

interface Attempt extends Ship {
  session: string;
  command: string;
}

/**
 * A push by the Conductor. Judging its calls alone is enough: the only subagents it may start are
 * Scouts, whose shell cannot push (#23).
 */
function attemptOf({ config }: ModuleContext, call: ToolCall): Attempt | undefined {
  if (call.kind !== "shell" || call.agent !== AGENT.conductor) return undefined;
  const { command, cwd, session } = call;
  const ship = shipIn(command, cwd, config.ship.patterns);
  return ship && { ...ship, session: session.id, command };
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

/**
 * The verdict on the push. When a run of the check is the next step, OMH makes it, once, instead of
 * sending the Conductor to. A pass speaks for the tree it left, which may hold a file the check
 * wrote, and `HEAD` may have moved meanwhile, so then everything is read again, as for a new push.
 */
async function judge(guard: Guard, attempt: Attempt, signal: AbortSignal): Promise<Judgement> {
  const first = await look(guard, attempt, signal);
  const { state, verdict, push } = first;
  const unchecked = verdict.kind === "refuse" && verdict.rule === "no-receipt";
  // When git cannot hash the work tree, a run would speak for no tree.
  if (!unchecked || !state || !push?.check || !push.workTree) return first;
  const { check, workTree } = push;
  const { ctx, ensureReceipt } = guard;
  const { session } = attempt;
  await ctx.host.postNotice({ id: session }, runningCheck(check, workTree));
  const ran = await ensureReceipt(state, workTree, {
    signal,
    update: (fn) => ctx.runner.update(session, fn),
  });
  if (ran.kind === "aborted") return first;
  if (ran.kind === "receipt" && ran.receipt.exit !== 0) {
    return { ...first, verdict: failedCheck(check, ran.receipt) };
  }
  return look(guard, attempt, signal);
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
