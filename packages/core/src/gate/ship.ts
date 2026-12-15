// The ship guard (#19): nothing the Conductor pushes leaves without a passing receipt on the tree of
// the commit it pushes, unless the user says yes. It reads `HEAD^{tree}`, not the work tree, since a
// push sends commits. It guides the Conductor and is no security boundary: a line can hide a push
// from it, and the user can always push from their own terminal.
import { resolve } from "node:path";
import { headTree, topLevel, treeHash } from "../git";
import { passing, type QuestState } from "../graph/quest";
import { ToolRefusal } from "../host/port";
import { AGENT, type Answer, type Question, type ToolCall } from "../host/types";
import type { ModuleContext, OmhModule } from "../runtime/module";
import { cut, short } from "../text";
import type { TraceEntry } from "../trace";
import { resolveCheck } from "./check";
import { splitCommands, wordsOf } from "./commands";
import { receiptOn } from "./receipts";

/** The commands that ship, by their first words. `ship.patterns` adds more. */
const SHIPS = ["git push", "gh pr create", "glab mr create"] as const;
/** A `git push` with one of these sends no commit. */
const SENDS_NOTHING: ReadonlySet<string> = new Set(["--delete", "-d", "--dry-run", "-n"]);
/** git's own options, before its subcommand, whose value is the next word. */
const TAKES_VALUE: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const MOVES_HEAD: ReadonlySet<string> = new Set([
  "commit",
  "merge",
  "rebase",
  "pull",
  "cherry-pick",
  "revert",
  "am",
  "reset",
  "checkout",
  "switch",
]);

export interface Ship {
  /** Where it runs. */
  dir: string;
  /** A command before it can move `HEAD`, so the commit it pushes may not exist yet. */
  movesHead: boolean;
}

/**
 * The push or PR command in `line`, the last when it has several, or `undefined`. It runs in `cwd`,
 * or where a `cd` before it or its own `git -C` leads.
 */
export function shipIn(
  line: string,
  cwd: string,
  patterns: readonly string[] = []
): Ship | undefined {
  const names = [...SHIPS, ...patterns].map(wordsOf).filter((words) => words.length > 0);
  let ship: Ship | undefined;
  let dir = cwd;
  let movesHead = false;
  /** Where each open subshell started: its `cd` ends with it. */
  const outer: string[] = [];
  for (const command of splitCommands(line)) {
    if (command.startsWith("(")) outer.push(dir);
    const { words, runsIn } = withoutGitOptions(wordsOf(command), dir);
    const [name, sub = ""] = words;
    if (isShip(words, names)) ship = { dir: runsIn, movesHead };
    if (name === "git" && MOVES_HEAD.has(sub)) movesHead = true;
    if (name === "cd") dir = resolve(dir, sub);
    if (endsSubshell(command)) dir = outer.pop() ?? dir;
  }
  return ship;
}

function isShip(words: readonly string[], names: readonly string[][]): boolean {
  const [name, sub, ...args] = words;
  if (name === "git" && sub === "push" && args.some((arg) => SENDS_NOTHING.has(arg))) return false;
  return names.some((named) => named.every((word, i) => words[i] === word));
}

/** It closes a `(` that an earlier command, or its own start, opened: `x=$(pwd)` closes its own. */
function endsSubshell(command: string): boolean {
  const inside = command.replace(/^\(/, "");
  return inside.split(")").length > inside.split("(").length;
}

/** `git -C repo -c x=y push` as `git push`, and where its `-C` takes it from `dir`. */
function withoutGitOptions(words: string[], dir: string): { words: string[]; runsIn: string } {
  if (words[0] !== "git") return { words, runsIn: dir };
  let [at, runsIn] = [1, dir];
  // A variable there holds options too: `git "${ID[@]}" commit`.
  for (let word = words[at]; word !== undefined && /^[-$]/.test(word); word = words[at]) {
    if (word === "-C") runsIn = resolve(runsIn, words[at + 1] ?? "");
    at += TAKES_VALUE.has(word) ? 2 : 1;
  }
  return { words: ["git", ...words.slice(at)], runsIn };
}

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
    await ctx.host.onToolBefore(async (call, signal) => {
      const attempt = attemptOf(ctx, call);
      if (attempt === undefined) return undefined;
      // The adapter lets a call run when its handler throws anything but a refusal (rule 7), so a
      // guard that fails refuses.
      const refusal = await guard(ctx, attempt, signal).catch(
        (failure: unknown) =>
          `OMH could not judge this push: ${messageOf(failure)}. Ask the user to push it.`
      );
      if (refusal !== undefined) throw new ToolRefusal(refusal);
      return undefined;
    });
    await ctx.host.onToolAfter(async (call, result) => {
      const attempt = result.exitCode === 0 ? attemptOf(ctx, call) : undefined;
      if (attempt === undefined) return;
      // A push moves no `HEAD`, so this is the tree the guard judged. With no check and the user's
      // yes, a commit earlier in the line may have moved it since, and then this is the one pushed.
      const head = await headTree(attempt.dir, { signal: ctx.signal });
      if (head.kind !== "ok") return;
      await ctx.runner.dispatch(attempt.session, { on: "shipped", tree: head.tree });
    });
  },
};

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

/** Judges the push, writes its row, and resolves to the refusal, if any. */
async function guard(
  ctx: ModuleContext,
  attempt: Attempt,
  signal: AbortSignal
): Promise<string | undefined> {
  const { session, command, dir } = attempt;
  const state = await ctx.runner.read(session);
  const head = await headTree(dir, { signal });
  const tree = head.kind === "ok" ? head.tree : undefined;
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
  return refusal;
}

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
