// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. It guides the Conductor and is no security boundary: a line can hide a push
// from it, and the user can always push from their own terminal.
import { headTree, topLevel, treeHash } from "../git";
import { passing, type QuestState } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import { cut, short } from "../text";
import type { TraceEntry } from "../trace";
import { createCalls } from "./calls";
import { resolveCheck } from "./check";
import { receiptOn } from "./receipts";
import { type Ship, shipIn } from "./ship-line";

/** What `shipCheck` judges, read before the push runs. */
export interface Push extends Ship {
  /** The project's check, or `undefined` when none resolves. */
  check: string | undefined;
  /** The tree of the commit pushed, or `undefined` before the first commit. */
  headTree: string | undefined;
  /** `undefined` when git could not hash it. */
  workTree: string | undefined;
  /** The only work tree whose check runs give receipts. */
  root: string;
  /** The push runs in `root`, not in another worktree or repo. */
  inRoot: boolean;
}

export type ShipVerdict =
  { kind: "ok" } | { kind: "refuse"; reason: string } | { kind: "ask"; question: string };

const refuse = (reason: string): ShipVerdict => ({ kind: "refuse", reason });
const ask = (question: string): ShipVerdict => ({ kind: "ask", question });

const EVIDENCE_CHARS = 200;

/**
 * The first rule that applies wins. A refusal names the one action that settles it. A commit whose
 * check failed is asked about instead: the user can push it from their own terminal, so a refusal
 * would protect nothing.
 */
export function shipCheck(state: QuestState | undefined, push: Push): ShipVerdict {
  const { check, headTree: tree, workTree, movesHead } = push;
  if (tree === undefined && !movesHead) return { kind: "ok" };
  // It went out with a pass or the user's yes, so the PR opened for it asks nothing twice.
  if (tree !== undefined && tree === state?.shippedTree && !movesHead) return { kind: "ok" };
  if (check === undefined) {
    return ask(
      "No project check found (set `check`, or add a Checks section to AGENTS.md). Push unverified?"
    );
  }
  // The guard reads `HEAD` before the line runs, so it would judge the commit before this one.
  if (tree === undefined || movesHead) {
    return refuse(
      "OMH checks the commit you push before your command runs. Commit first, then push in a " +
        "separate command."
    );
  }
  const commit = `the commit you're pushing (tree \`${short(tree)}\`)`;
  // The prompt that should have started one found no tree to start from, so no run was recorded.
  if (state === undefined) {
    return ask(
      `OMH has no quest in this session, so it holds no check run for ${commit}. Push unverified?`
    );
  }
  const receipt = receiptOn(state, tree);
  if (receipt?.exit === 0) return { kind: "ok" };
  if (workTree !== undefined && passing(state, workTree)) {
    return refuse(
      "OMH: the check passed on your working tree, but it differs from the commit you're pushing. " +
        "Commit or remove those changes (`git status` lists them), then push."
    );
  }
  if (receipt !== undefined) {
    const last = cut(receipt.tail.trimEnd().split("\n").at(-1) ?? "", EVIDENCE_CHARS);
    return ask(`The check fails on ${commit}: ${last || "no output"}. Push anyway?`);
  }
  if (!push.inRoot) {
    return refuse(
      `OMH: ${commit} has no passing check, and a run in \`${push.dir}\` gives none: OMH records ` +
        `only those in \`${push.root}\`. Ask the user to push it, or to open OpenCode there.`
    );
  }
  return refuse(
    `OMH: ${commit} has no passing check. Run \`${check}\` on it, then push in a separate command.`
  );
}

/** Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest. */
export const shipGuard: OmhModule = {
  name: "ship",
  register: async (ctx) => {
    /** The pushes that may run. */
    const passed = createCalls<Passed>();
    await ctx.host.onToolBefore(async (call, signal) => {
      const attempt = attemptOf(ctx, call);
      if (attempt === undefined) return undefined;
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const { refusal, tree } = await guard(ctx, attempt, signal).catch((failure: unknown) => ({
        refusal: `OMH could not judge this push: ${messageOf(failure)}. Ask the user to push it.`,
        tree: undefined,
      }));
      if (refusal !== undefined) throw new ToolRefusal(refusal);
      passed.set(call, { dir: attempt.dir, tree: attempt.movesHead ? undefined : tree });
      return undefined;
    });
    await ctx.host.onToolAfter(async (call, result) => {
      const push = passed.take(call);
      if (push === undefined || result.exitCode !== 0) return;
      const tree = push.tree ?? treeIn(await headTree(push.dir, { signal: ctx.signal }));
      if (tree !== undefined) await ctx.runner.dispatch(call.session.id, { on: "shipped", tree });
    });
  },
};

interface Passed {
  dir: string;
  /**
   * The tree the guard judged, since a command after the push may move `HEAD` to one nobody checked.
   * `undefined` when one before it could, with the user's yes: then `HEAD` names it once it ran.
   */
  tree: string | undefined;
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

type ShipRow = Extract<TraceEntry, { kind: "ship" }>;

/** Judges the push, writes its row, and resolves to the refusal, if any, and the tree it judged. */
async function guard(
  ctx: ModuleContext,
  attempt: Attempt,
  signal: AbortSignal
): Promise<{ refusal: string | undefined; tree: string | undefined }> {
  const { session, command, dir } = attempt;
  const state = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  const tree = treeIn(head);
  const verdict =
    head.kind === "failed"
      ? refuse(
          `OMH: git could not read the commit you're pushing in \`${dir}\`: ` +
            `${cut(head.reason, EVIDENCE_CHARS)}. Fix that, or name the directory in full, then push.`
        )
      : shipCheck(state, await pushOf(ctx, attempt, tree, signal));
  const { refusal, ...ruling } = await settle(verdict, (question) =>
    ctx.host.ask({ id: session }, question, { signal })
  );
  if (state !== undefined) {
    const { quest } = state;
    const row: ShipRow = { kind: "ship", ts: ctx.now(), session, quest, command, ...ruling };
    if (tree !== undefined) row.tree = tree;
    await ctx.trace.append(row);
  }
  return { refusal, tree };
}

const treeIn = (head: Awaited<ReturnType<typeof headTree>>) =>
  head.kind === "ok" ? head.tree : undefined;

async function pushOf(
  ctx: ModuleContext,
  ship: Ship,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Push> {
  const [work, top, check] = await Promise.all([
    treeHash(ship.dir, { signal }),
    topLevel(ship.dir, { signal }),
    resolveCheck(ctx.root, ctx.config),
  ]);
  return {
    dir: ship.dir,
    movesHead: ship.movesHead,
    check,
    headTree,
    workTree: work.kind === "ok" ? work.tree : undefined,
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
