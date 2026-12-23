// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. When nothing has run the check, OMH runs it while the push waits (#60), and
// with `flags.critic` on, the Critic reviews what a quest's first push would publish (#20), and once
// more after a refusal (#17). The guard guides the Conductor and is no security boundary: a line can
// hide a push from it, and the user can always push from their own terminal.
import { messageOf } from "../errors";
import { createCalls } from "../gate/calls";
import { overrule } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import type { EntryOf } from "../trace/rows";
import { createHeadMoves, type HeadMoves } from "./head-moves";
import { type Attempt, createJudge, type Judge } from "./judge";
import { movesHead, shipIn } from "./line";
import { CANCEL, PUSH, questionFor, type ShipVerdict } from "./verdict";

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
      const { refusal, ...push } = await decide(ctx, judge, attempt, signal).catch(
        (failure: unknown): Judged => ({
          refusal: `OMH could not judge this push: ${messageOf(failure)}. Ask the user to push it.`,
        })
      );
      if (refusal !== undefined) {
        moves.end(call);
        throw new ToolRefusal(refusal);
      }
      passed.set(call, push);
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
      if (push?.tree === undefined || result.exitCode !== 0) return;
      const { tree, work } = push;
      await ctx.runner.dispatch(call.session.id, { on: "shipped", tree, work });
    });
  },
};

interface Passed {
  /**
   * The tree the guard judged, since a command after the push may move `HEAD` to one nobody checked.
   * `undefined` before the first commit.
   */
  tree?: string | undefined;
  /** The work tree then, when the commit leaves out nothing that the quest changed. */
  work?: string | undefined;
}

/** What the guard made of a push, with the refusal if it may not run. */
interface Judged extends Passed {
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
  if (tree !== undefined && ruling.verdict === "confirmed") {
    await ctx.runner.update(session, (s) => overrule(s, tree));
  }
  if (state !== undefined) {
    const { quest } = state;
    const row: EntryOf<"ship"> = {
      kind: "ship",
      ts: ctx.now(),
      session,
      quest,
      command,
      ...ruling,
    };
    if (tree !== undefined) row.tree = tree;
    if (verdict.rule !== undefined) row.rule = verdict.rule;
    await ctx.trace.append(row);
  }
  return { refusal, tree, work: push?.leftOut?.quest.length === 0 ? push.workTree : undefined };
}

interface Ruling extends Pick<EntryOf<"ship">, "verdict" | "reason"> {
  /** What the Conductor reads when the push may not run. */
  refusal?: string;
}

/**
 * Asks the user if the verdict says so and nobody has yet. Only `Push` lets it run: the Conductor reads
 * any text.
 */
async function settle(
  verdict: ShipVerdict,
  asks: (question: Question) => Promise<Answer>
): Promise<Ruling> {
  if (verdict.kind === "ok") return { verdict: "ok" };
  if (verdict.kind === "refuse") {
    const { reason } = verdict;
    return { verdict: "refused", reason, refusal: reason };
  }
  const question = questionFor(verdict, "model");
  const answer =
    verdict.kind === "answered"
      ? verdict.answer
      : await asks({
          title: "a push needs your answer",
          text: questionFor(verdict, "user"),
          options: [PUSH, CANCEL],
        });
  if (answer.kind === "option" && answer.id === PUSH.id) {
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
  return answer.kind === "text"
    ? `They answered: "${answer.text.trim()}".`
    : "They chose not to push.";
}
