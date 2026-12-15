// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. It guides the Conductor and is no security boundary: a line can hide a push
// from it, and the user can always push from their own terminal.
import { headTree, topLevel, treeHash } from "../git";
import type { QuestState, Receipt } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import { cut, short } from "../text";
import type { TraceEntry } from "../trace";
import { createCalls } from "./calls";
import { resolveCheck } from "./check";
import { type LeftOut, readLeftOut } from "./left-out";
import { receiptOn } from "./receipts";
import { type Ship, shipIn } from "./ship-line";

/** What `shipCheck` judges, read before the push runs. */
export interface Push extends Omit<Ship, "intoTail"> {
  /** The project's check, or `undefined` when none resolves. */
  check: string | undefined;
  /** The tree of the commit pushed, or `undefined` before the first commit. */
  headTree: string | undefined;
  /** `undefined` when git could not hash it. */
  workTree: string | undefined;
  /** What the commit lacks of the work tree. `undefined` when they match, or git could not compare them. */
  leftOut: LeftOut | undefined;
  /** The guard has already refused this commit over the files it leaves out. */
  told: boolean;
  /** The only work tree whose check runs give receipts. */
  root: string;
  /** The push runs in `root`, not in another worktree or repo. */
  inRoot: boolean;
}

type ShipRow = Extract<TraceEntry, { kind: "ship" }>;
type Rule = NonNullable<ShipRow["rule"]>;

export type ShipVerdict =
  | { kind: "ok" }
  | { kind: "refuse"; rule: Rule; reason: string }
  /** `rule` is `undefined` only with no quest, where no row is written. */
  | { kind: "ask"; rule: Rule | undefined; question: string };

const refuse = (rule: Rule, reason: string): ShipVerdict => ({ kind: "refuse", rule, reason });
const ask = (rule: Rule | undefined, question: string): ShipVerdict => ({
  kind: "ask",
  rule,
  question,
});

const EVIDENCE_CHARS = 200;

/**
 * The first rule that applies wins. It refuses when the Conductor can settle it, and the refusal
 * names the one action that does. It asks when only the user can. A commit whose check failed is
 * asked about too: the user can push it from their own terminal, so a refusal would protect nothing.
 */
export function shipCheck(state: QuestState | undefined, push: Push): ShipVerdict {
  const { check, movesHead } = push;
  if (push.headTree === undefined && !movesHead) return { kind: "ok" };
  // The guard reads `HEAD` before the line runs, so a commit the line makes has no tree yet.
  const tree = movesHead ? undefined : push.headTree;
  // It went out with a pass or the user's yes, so the PR opened for it asks nothing twice.
  if (tree !== undefined && tree === state?.shippedTree) return { kind: "ok" };
  if (check === undefined) {
    return ask(
      "no-check",
      "No project check found (set `check`, or add a Checks section to AGENTS.md). Push unverified?"
    );
  }
  // The prompt that should have started one found no tree to start from.
  if (state === undefined) {
    return ask(
      undefined,
      "OMH has no quest in this session, so it recorded no check run. Push unverified?"
    );
  }
  const receipt = tree === undefined ? undefined : receiptOn(state, tree);
  if (receipt?.exit === 0) return { kind: "ok" };
  if (receipt === undefined && !push.inRoot) {
    return ask(
      "elsewhere",
      `OMH records check runs only in \`${push.root}\`, where OpenCode was opened, so it has none ` +
        `for the commit you're pushing from \`${push.dir}\`. Push unverified?`
    );
  }
  if (tree === undefined) {
    return refuse(
      "commit-first",
      "OMH checks the commit you push before your command runs. Commit first, then push in a " +
        "separate command."
    );
  }
  return withNoPass(state, tree, check, push);
}

/**
 * A run of the check reads the work tree, so it speaks for the commit only when the two match. What
 * the quest changed, the Conductor can commit, so that comes first. Then `no-receipt` means that a
 * run settles the push, or tells the user what they are asked about.
 *
 * Not all that changed during the quest is the Conductor's: the user may have edited a file, or the
 * check written one. So a commit is refused over its files once, and pushed again it is a question.
 */
function withNoPass(
  state: QuestState,
  tree: string,
  check: string,
  { workTree, leftOut, told }: Push
): ShipVerdict {
  const receipt = receiptOn(state, tree);
  const run = workTree === undefined ? undefined : receiptOn(state, workTree);
  const passed = run?.exit === 0;
  const forgot = !told && leftOut !== undefined && leftOut.quest.length > 0;
  // A commit that failed on its own is the user's to judge, unless the fix is what it leaves out.
  if (forgot && (passed || receipt === undefined)) {
    const files = listed(leftOut.quest);
    const exit =
      "If one is not part of this change, leave it and push again: OMH then asks the user.";
    return refuse(
      "uncommitted",
      passed
        ? "OMH: the check passed on your working tree, but the commit you're pushing leaves out " +
            `${files}. Commit what this change needs, delete only files you made, then push. ${exit}`
        : `OMH: ${commitOf(tree)} has no passing check and leaves out ${files}. Commit what this ` +
            `change needs, delete only files you made, run \`${check}\`, then push in a separate ` +
            `command. ${exit}`
    );
  }
  if (receipt !== undefined) {
    return ask("red", `The check fails on ${commitOf(tree)}: ${lastLine(receipt)}. Push anyway?`);
  }
  if (run === undefined) {
    return refuse(
      "no-receipt",
      `OMH: ${commitOf(tree)} has no passing check. Run \`${check}\` on it, then push in a ` +
        "separate command."
    );
  }
  return askBeside(run, leftOut);
}

/** The check ran on the work tree, and what the commit leaves out of it is the user's to settle. */
function askBeside(run: Receipt, leftOut: LeftOut | undefined): ShipVerdict {
  const changes = leftOut && changesIn(leftOut);
  if (run.exit === 0) {
    const passed = changes
      ? `The check passed with ${changes}`
      : "The check passed on your working tree, but it differs from the commit you're pushing";
    return ask("uncommitted", `${passed}. Push anyway?`);
  }
  const also = changes ? `It has ${changes}` : "It differs from the commit you're pushing";
  return ask(
    "red",
    `The check fails on your working tree: ${lastLine(run)}. ${also}. Push anyway?`
  );
}

const changesIn = ({ quest, earlier }: LeftOut) =>
  quest.length > 0
    ? `changes that this commit leaves out: ${listed([...quest, ...earlier])}`
    : "changes that this commit leaves out and that were there before this quest: " +
      listed(earlier);

const lastLine = ({ tail }: Receipt) =>
  cut(tail.trimEnd().split("\n").at(-1) ?? "", EVIDENCE_CHARS) || "no output";

const listed = (paths: string[]) => cut(paths.join(", "), EVIDENCE_CHARS);

const commitOf = (tree: string) => `the commit you're pushing (tree \`${short(tree)}\`)`;

/** Refuses the Conductor's pushes that `shipCheck` does not pass, and raises `shipped` for the rest. */
export const shipGuard: OmhModule = {
  name: "ship",
  register: async (ctx) => {
    /** The pushes that may run. */
    const passed = createCalls<Passed>();
    /**
     * By session, the tree of the commit last refused over the files it leaves out. In memory, so
     * after a reload it may be refused once more.
     */
    const told = new Map<string, string>();
    await ctx.host.onToolBefore(async (call, signal) => {
      const attempt = attemptOf(ctx, call);
      if (attempt === undefined) return undefined;
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const { refusal, ...judged } = await guard(ctx, attempt, told, signal).catch(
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
async function guard(
  ctx: ModuleContext,
  attempt: Attempt,
  told: Map<string, string>,
  signal: AbortSignal
): Promise<Judged> {
  const { session, command } = attempt;
  const state = await ctx.runner.read(session);
  const { verdict, tree, work } = await judge(ctx, attempt, state, told, signal);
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
  return { refusal, tree, work };
}

/** Reads what the push would send, and what is there beside it, and gives the verdict. */
async function judge(
  ctx: ModuleContext,
  attempt: Attempt,
  state: QuestState | undefined,
  told: Map<string, string>,
  signal: AbortSignal
): Promise<Omit<Passed, "dir"> & { verdict: ShipVerdict }> {
  const { session, dir } = attempt;
  const head = await headTree(dir, { signal });
  if (head.kind === "failed") {
    const verdict = refuse(
      "unreadable",
      `OMH: git could not read the commit you're pushing in \`${dir}\`: ` +
        `${cut(head.reason, EVIDENCE_CHARS)}. Fix that, or name the directory in full, then push.`
    );
    return { verdict };
  }
  const tree = treeIn(head);
  const read = await pushOf(ctx, attempt, state?.startTree, tree, signal);
  const verdict = shipCheck(state, {
    ...read,
    told: tree !== undefined && told.get(session) === tree,
  });
  if (verdict.kind === "refuse" && verdict.rule === "uncommitted" && tree !== undefined) {
    told.set(session, tree);
  }
  return { verdict, tree, work: read.leftOut?.quest.length === 0 ? read.workTree : undefined };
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
