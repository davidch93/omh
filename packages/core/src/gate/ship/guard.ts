// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. When nothing has run the check, OMH runs it while the push waits (#60), and
// with `flags.critic` on, the Critic reviews what a quest's first push would publish (#20). The guard
// guides the Conductor and is no security boundary: a line can hide a push from it, and the user can
// always push from their own terminal.
import { messageOf } from "../../errors";
import { headTree } from "../../git";
import { ToolRefusal } from "../../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../../host/types";
import type { ModuleContext, OmhModule } from "../../runtime/module";
import type { TraceEntry } from "../../trace/rows";
import { createCalls } from "../calls";
import { createHeadMoves, type HeadMoves } from "./head-moves";
import { type Attempt, createJudge, type Judge, treeIn } from "./judge";
import { movesHead, shipIn } from "./line";
import type { ShipVerdict } from "./verdict";

type ShipRow = Extract<TraceEntry, { kind: "ship" }>;

/** Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest. */
export const shipGuard: OmhModule = {
  name: "ship",
  register: async (ctx) => {
    /** The pushes that may run. */
    const passed = createCalls<Passed>();
    const moves = createHeadMoves();
    const judge = createJudge(ctx);
    /** Refuses the push, or says how it runs. */
    const letThrough = async (call: ShellCall, attempt: Attempt, signal: AbortSignal) => {
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const { refusal, ...judged } = await decide(ctx, judge, attempt, signal).catch(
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
async function decide(
  ctx: ModuleContext,
  judge: Judge,
  attempt: Attempt,
  signal: AbortSignal
): Promise<Judged> {
  const { session, command } = attempt;
  const { state, verdict, push } = await judge(attempt, signal);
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
