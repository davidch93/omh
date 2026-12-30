// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. When nothing has run the check, OMH runs it while the push waits (#60), and
// with `flags.critic` on, the Critic reviews what a quest's first push would publish (#20), and once
// more after a refusal (#17). A subagent of the Conductor's pushes nothing: its commit goes out with
// the Conductor's push, judged like any other (#152). The guard guides them and is no security
// boundary: a line can hide a push from it, and the user can always push from their own terminal.
import { createCalls } from "../calls";
import { isUnderConductor } from "../conductor";
import { messageOf } from "../errors";
import { headTree, treeIn } from "../git";
import { overrule } from "../graph/reviews";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import type { EntryOf } from "../trace/rows";
import { createHeadMoves, type HeadMoves } from "./head-moves";
import { type Attempt, createJudge, type Judge } from "./judge";
import { movesHead, reasonIn, shipIn } from "./line";
import {
  CANCEL,
  movedSinceAsked,
  PUSH,
  questionFor,
  type Refusal,
  type ShipVerdict,
  unreadable,
} from "./verdict";

const SUBAGENT_REFUSAL =
  "OMH: a subagent may not push, because OMH checks and reviews what the Conductor pushes. " +
  "Commit your work, and say in your report that it is ready to push.";

/**
 * Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest.
 * Refuses every push of its subagents.
 */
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
      if (call.kind !== "shell") return undefined;
      if (call.agent !== AGENT.conductor) return refuseUnderConductor(ctx, call);
      // Before anything is awaited, since a push sent beside this call must find it.
      if (movesHead(call.command)) moves.start(call);
      const attempt = attemptOf(ctx, moves, call);
      return attempt && letThrough(call, attempt, signal);
    });
    await ctx.host.onToolAfter(async (call, result) => {
      moves.end(call, result);
      const push = passed.take(call);
      if (push?.tree === undefined || result.exitCode !== 0) return;
      const { tree, work, elsewhere } = push;
      await ctx.runner.dispatch(call.session.id, { on: "shipped", tree, work, elsewhere });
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
  /** It ran in another folder than the session's. */
  elsewhere?: boolean | undefined;
}

/** What the guard made of a push, with the refusal if it may not run. */
interface Judged extends Passed {
  refusal?: string | undefined;
}

type ShellCall = Extract<ToolCall, { kind: "shell" }>;

/** The host is asked who a subagent works for only when it pushes, so no other call waits for that. */
async function refuseUnderConductor(
  { host, config }: ModuleContext,
  call: ShellCall
): Promise<undefined> {
  const pushes = shipIn(call.command, call.cwd, config.ship.patterns) !== undefined;
  if (pushes && (await isUnderConductor(host, call.session)))
    throw new ToolRefusal(SUBAGENT_REFUSAL);
}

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
  const settled = await settle(verdict, reasonIn(command), (question) =>
    ctx.host.ask({ id: session }, question, { signal })
  );
  const late =
    settled.verdict === "confirmed" ? await outdated(attempt.dir, tree, signal) : undefined;
  const { refusal, ...ruling } = late ? refusedFor(late) : settled;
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
    // Not the question's, or the report would count one more refusal over a review or a red check.
    const { rule } = late ?? verdict;
    if (rule !== undefined) row.rule = rule;
    await ctx.trace.append(row);
  }
  const work = push?.leftOut?.quest.length === 0 ? push.workTree : undefined;
  return { refusal, tree, work, elsewhere: push?.inRoot === false };
}

/**
 * Why the user's yes lets nothing out any more. It was for the commit with `tree`, and a question can
 * stay open for long. `undefined` while `HEAD` still names that commit, or one reworded.
 */
async function outdated(
  dir: string,
  tree: string | undefined,
  signal: AbortSignal
): Promise<Refusal | undefined> {
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") return unreadable(dir, head.reason);
  return treeIn(head) === tree ? undefined : movedSinceAsked;
}

interface Ruling extends Pick<EntryOf<"ship">, "verdict" | "reason"> {
  /** What the Conductor reads when the push may not run. */
  refusal?: string;
}

/**
 * Asks the user if the verdict says so and nobody has yet. Only `Push` lets it run: the Conductor reads
 * any text. `reason` is the Conductor's, to leave what the Critic found.
 */
async function settle(
  verdict: ShipVerdict,
  reason: string | undefined,
  asks: (question: Question) => Promise<Answer>
): Promise<Ruling> {
  if (verdict.kind === "ok") return { verdict: "ok" };
  if (verdict.kind === "refuse") return refusedFor(verdict);
  const question = questionFor(verdict, "model");
  const answer =
    verdict.kind === "answered"
      ? verdict.answer
      : await asks({
          title: "a push needs your answer",
          text: questionFor(verdict, "user", reason),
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

const refusedFor = ({ reason }: Refusal): Ruling => ({
  verdict: "refused",
  reason,
  refusal: reason,
});

function saidOf(answer: Answer): string {
  if (answer.kind === "dismissed") return "They gave no answer.";
  return answer.kind === "text"
    ? `They answered: "${answer.text.trim()}".`
    : "They chose not to push.";
}
