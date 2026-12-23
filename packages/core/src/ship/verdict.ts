// What the ship guard (#19) says of a push: let it run, refuse it or ask the user, and in which
// words. Pure: `judge.ts` reads what it judges.
import { type QuestState, type Receipt, type Review, receiptOn } from "../graph/quest";
import type { Notice } from "../host/types";
import { bullets, defectLines, nothingBlocking } from "../review/notices";
import { COMMAND_CHARS, cut, FAILURE_LINES, lastLines, plural, short } from "../text";
import type { EntryOf } from "../trace/rows";
import type { LeftOut } from "./left-out";
import type { Sent, Ship } from "./line";

/** What `shipCheck` judges, read before the push runs. */
export interface Push extends Omit<Ship, "intoTail" | "sends"> {
  /** What the line sends besides the commit with `headTree` (#98). */
  others: Sent[];
  /** What it sends by a name that git can't read, or not yet. */
  unread: Sent[];
  /** The project's check, or `undefined` when none resolves. */
  check: string | undefined;
  /** The tree of the commit pushed, or `undefined` before the first commit. */
  headTree: string | undefined;
  /** `undefined` when git could not hash it. */
  workTree: string | undefined;
  /** What the commit lacks of the work tree. `undefined` when they match, or git could not compare them. */
  leftOut: LeftOut | undefined;
  /** In this quest, the guard has already refused this commit over the files it leaves out. */
  told: boolean;
  /** In this quest, the host's permissions have already kept OMH from checking this commit. */
  checkRefused: boolean;
  /** The only work tree whose check runs give receipts. */
  root: string;
  /** The push runs in `root`, not in another worktree or repo. */
  inRoot: boolean;
}

type Rule = NonNullable<EntryOf<"ship">["rule"]>;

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
/** A defect has at most 400 characters of its own after its path. */
const DEFECT_CHARS = 500;

/** For a push from a directory whose commit git cannot read. */
export const unreadable = (dir: string, reason: string): ShipVerdict =>
  refuse(
    "unreadable",
    `OMH: git could not read the commit you're pushing in \`${dir}\`: ` +
      `${cut(reason, EVIDENCE_CHARS)}. Fix that, or name the directory in full, then push.`
  );

/**
 * Posted while the push waits for OMH's run of the check on `tree`, the work tree. The Conductor
 * reads it with the push's own result, so the text says what a push that ran proves. It leaves out
 * the tree, which the Conductor took for a commit that was not the one it pushed.
 */
export function runningCheck(check: string, tree: string): Notice {
  const running = `running ${cut(check, COMMAND_CHARS)}`;
  return {
    label: `OMH ▸ ${running} on ${short(tree)} before the push`,
    text: `OMH started ${running} before the push, which runs only if it passes.`,
  };
}

/**
 * The same for a push that waits for the Critic's review of the commit with `tree`, and for OMH's
 * run of `check` beside it when there is one to make.
 */
export function reviewing(tree: string, check: string | undefined): Notice {
  const run = check === undefined ? "" : `running ${cut(check, COMMAND_CHARS)} and `;
  const passes = check === undefined ? "" : "the check passes and ";
  return {
    label: `OMH ▸ ${run}the Critic's review of ${short(tree)} before the push`,
    text:
      `OMH started ${run}the Critic's review of the commit before the push, which runs only if ` +
      `${passes}the review finds nothing that blocks it.`,
  };
}

/**
 * For a push whose check OMH ran, when it failed, beside the review that held it if one did. The
 * Conductor has not seen this failure, so it gets a turn to fix it. The same commit pushed again is a
 * question, and the refusal says so only for a user who has already said to push (#102), since the
 * user says yes to nearly every question. Beside a blocking defect, which is news to the user, it
 * leaves that out.
 */
export function failedCheck(check: string, run: Receipt, back?: Back): ShipVerdict {
  const failed =
    `OMH ran \`${check}\` on your working tree before the push, and it ` +
    `${ended(run, "fails")}. Fix it, or tell the user why not.`;
  const output = lastLines(run.tail, FAILURE_LINES) || "(no output)";
  if (back?.review.verdict === "fix") {
    return afterReview(refuse("red", `${failed}\n\n${output}`), back);
  }
  return refuse(
    "red",
    `${failed} If the user has already told you to push in spite of it, push the same commit ` +
      `again: OMH then asks them.\n\n${output}`
  );
}

/**
 * For a push whose check OMH was not allowed to run, beside the review that held it if one did. The
 * host may still let the Conductor run it, or ask the user. The same commit pushed again is a question,
 * so a rule that denies the check leaves a way out. Beside a blocking defect, as in `failedCheck`,
 * the refusal leaves that out.
 */
export function refusedCheck(check: string, back?: Back): ShipVerdict {
  const refused =
    `OMH was not allowed to run \`${check}\` before the push: a permission rule or the user said no. ` +
    "Run it yourself, then push in a separate command.";
  if (back?.review.verdict === "fix") return afterReview(refuse("no-receipt", refused), back);
  return refuse(
    "no-receipt",
    `${refused} If you may not run it either, push the same commit again: OMH then asks the user.`
  );
}

/** The review that held a push, once it is back. */
export interface Back {
  review: Review;
  /** The quest gets no other, so nothing reviews the fix that it asks for. */
  last: boolean;
}

/** For a push that was dropped while the Critic read its commit, as when the user interrupts. */
export const unreviewed: ShipVerdict = refuse(
  "review",
  "OMH: the push was interrupted before the Critic's review of its commit came back."
);

/**
 * `verdict`, once the review that held the push is back. Its blocking defects refuse the push, since
 * the Conductor has seen none of them and gets a turn to fix them. It names no minor one, or the
 * Conductor fixes those too (#118): the review's notice has them. A push refused for another reason
 * says both at once. The same commit pushed again is a question. The next one goes out unread after
 * the last review, and the user has no other sign of that.
 */
export function afterReview(verdict: ShipVerdict, { review, last }: Back): ShipVerdict {
  if (review.verdict !== "fix") return verdict;
  const blocking = defectLines(review, "blocking");
  const reason =
    `OMH: the Critic read ${commitOf(review.tree)} and found ` +
    `${plural(blocking.length, "blocking defect")}:\n${bullets(blocking)}\n\n` +
    `Fix ${blocking.length === 1 ? "it" : "them"}, or tell the user why not, then push again.` +
    (last ? " OMH won't review the fix: tell the user that nothing reviewed it." : "");
  if (verdict.kind !== "refuse") return refuse("review", reason);
  return { ...verdict, reason: `${verdict.reason}\n\n${reason}` };
}

/**
 * The first rule that applies wins. It refuses when the Conductor can settle it, and the refusal
 * names the one action that does. It asks when only the user can. A commit whose check failed is
 * asked about too: the user can push it from their own terminal, so a refusal would protect nothing.
 */
export function shipCheck(state: QuestState | undefined, push: Push): ShipVerdict {
  const { movesHead, others, unread, headTree: tree } = push;
  // Before every question too: a yes would be to a commit that nobody could read yet.
  if (movesHead) return commitFirst;
  // Before the commit's own verdict, even that of one that went out: none of them speaks for another.
  if (others.length > 0) return otherCommit(push);
  if (unread.length > 0) return unreadName(push);
  if (tree === undefined) return { kind: "ok" };
  // It went out with a pass or the user's yes, so the PR opened for it asks nothing twice.
  if (tree === state?.shippedTree) return { kind: "ok" };
  const verdict = onReceipts(state, tree, push);
  const review = state?.reviews.findLast((held) => held.tree === tree);
  return review ? withReview(verdict, review) : verdict;
}

/** The guard reads `HEAD` before the line runs, so a commit the line makes has no tree yet. */
const commitFirst = refuse(
  "commit-first",
  "OMH judges the commit you push before your command runs. Commit first, then push in a " +
    "separate command once that one has finished."
);

/** A receipt, a review and the user's yes are for the checked-out commit alone. */
const otherCommit = ({ others, dir }: Push): ShipVerdict =>
  refuse(
    "other-commit",
    `OMH checks only the commit that is checked out, and this push can go beyond it: ` +
      `${sentAs(others, dir)}. Check out each branch or tag, then push it by its name in a separate ` +
      "command, or tell the user why you can't."
  );

/** For a name that the line itself makes, as in `git tag v1 && git push origin v1`, a `$BRANCH` or a typo. */
const unreadName = ({ unread, dir }: Push): ShipVerdict =>
  refuse(
    "unreadable",
    `OMH judges a push before your command runs, and git can't read ${sentAs(unread, dir)} at ` +
      "that point. Once the branch or tag exists, push it by its written-out name in a separate " +
      "command, or tell the user why you can't."
  );

/** Each once. A name from another directory than `dir` says which, as both may have a `main`. */
function sentAs(sent: Sent[], dir: string): string {
  const words = sent.map((one) => {
    if (one.kind === "every") return `every ${one.of}`;
    const name = one.ref === "HEAD" ? "the commit" : `\`${one.ref}\``;
    return one.dir === dir ? name : `${name} in \`${one.dir}\``;
  });
  return listed([...new Set(words)]);
}

/**
 * A question says what came of the commit's review, since the user's yes settles that too. Blocking
 * defects are a question of their own: the Conductor has read them, and pushes the same commit.
 */
function withReview(verdict: ShipVerdict, review: Review): ShipVerdict {
  const outcome = outcomeOf(review);
  if (verdict.kind === "ask") return { ...verdict, question: `${outcome} ${verdict.question}` };
  const blocked = verdict.kind === "ok" && review.verdict === "fix";
  return blocked ? ask("review", `${outcome} Push anyway?`) : verdict;
}

function outcomeOf(review: Review): string {
  if (review.verdict === "error") return "The Critic's review of this commit did not come back.";
  if (review.verdict === "ship") {
    return `The Critic read this commit and found ${nothingBlocking(review)}.`;
  }
  const [first = "", ...others] = defectLines(review, "blocking");
  const defect = cut(first, DEFECT_CHARS).replace(/\.$/, "");
  const more = others.length > 0 ? ` (and ${others.length} more)` : "";
  return (
    `The Critic found ${plural(others.length + 1, "blocking defect")} in ` +
    `${commitOf(review.tree)}: ${defect}${more}.`
  );
}

/** What the runs of the check say of the push. */
function onReceipts(state: QuestState | undefined, tree: string, push: Push): ShipVerdict {
  const { check } = push;
  if (check === undefined) {
    return ask(
      "no-check",
      "No check that OMH can run: set `check`, or give AGENTS.md a Checks section with one command in " +
        "a shell block, alone, as in `npm test`, or several joined by `&&`. Push unverified?"
    );
  }
  // The prompt that should have started one found no tree to start from.
  if (state === undefined) {
    return ask(
      undefined,
      "OMH has no quest in this session, so it recorded no check run. Push unverified?"
    );
  }
  const receipt = receiptOn(state, tree);
  if (receipt?.exit === 0) return { kind: "ok" };
  if (receipt === undefined && !push.inRoot) {
    return ask(
      "elsewhere",
      `OMH records check runs only in \`${push.root}\`, where OpenCode was opened, so it has none ` +
        `for the commit you're pushing from \`${push.dir}\`. Push unverified?`
    );
  }
  return withNoPass(state, tree, check, push);
}

/**
 * A run of the check reads the work tree, so it speaks for the commit only when the two match. What
 * the quest changed, the Conductor can commit, so that comes first. Then `no-receipt` means that a
 * run settles the push, or tells the user what they are asked about, so `judge.ts` makes that run.
 * The Conductor reads its refusal only when the run could not settle it. Where the host's permissions
 * refused that run, the commit pushed again is the user's to judge, as after a failed one.
 *
 * Not all that changed during the quest is the Conductor's: the user may have edited a file, or the
 * check written one. So a commit is refused over its files once, and pushed again it is a question.
 * A file that keeps changing, such as a dev server's log, outdates every run. The question then goes
 * by the quest's latest, since one more would be outdated too.
 */
function withNoPass(
  state: QuestState,
  tree: string,
  check: string,
  { workTree, leftOut, told, checkRefused }: Push
): ShipVerdict {
  const receipt = receiptOn(state, tree);
  const run = workTree === undefined ? undefined : receiptOn(state, workTree);
  const unsettled = leftOut !== undefined && leftOut.quest.length > 0;
  // A commit that failed on its own is the user's to judge, unless the fix is what it leaves out.
  if (unsettled && !told && (run?.exit === 0 || receipt === undefined)) {
    return refuse(
      "uncommitted",
      `OMH: ${commitOf(tree)} leaves out ${listed(leftOut.quest)}. Commit what this change needs, ` +
        "delete only files you made, then push in a separate command. If one is not part of this " +
        "change, leave it and push again: OMH then asks the user."
    );
  }
  if (receipt !== undefined) {
    return ask(
      "red",
      `The check ${ended(receipt, "fails")} on ${commitOf(tree)}: ${lastLine(receipt)}. Push anyway?`
    );
  }
  if (run !== undefined) return askBeside(run, leftOut);
  const latest = state.receipts.findLast(({ at }) => at >= state.stats.startedAt);
  if (unsettled && told && latest !== undefined) return askOutdated(latest, leftOut);
  if (checkRefused) return askUnchecked(tree, check, leftOut);
  return refuse(
    "no-receipt",
    `OMH: ${commitOf(tree)} has no passing check. Run \`${check}\` on it, then push in a ` +
      "separate command."
  );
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
    `The check ${ended(run, "fails")} on your working tree: ${lastLine(run)}. ${also}. Push anyway?`
  );
}

/** The check ran in this quest, but not on the work tree as it is now. */
function askOutdated(run: Receipt, { quest, earlier }: LeftOut): ShipVerdict {
  const result = run.exit === 0 ? "passed" : `${ended(run, "failed")} (${lastLine(run)})`;
  return ask(
    run.exit === 0 ? "uncommitted" : "red",
    `The last run of the check ${result}, and your working tree has changed since. This commit ` +
      `leaves out: ${listed([...quest, ...earlier])}. Push anyway?`
  );
}

/** Nothing has a result for the commit: OMH was not allowed to run the check, nor did another run. */
function askUnchecked(tree: string, check: string, leftOut: LeftOut | undefined): ShipVerdict {
  const also = leftOut ? ` It leaves out: ${listed([...leftOut.quest, ...leftOut.earlier])}.` : "";
  return ask(
    "no-receipt",
    `OMH was not allowed to run \`${check}\`, so it has no result for ${commitOf(tree)}.${also} ` +
      "Push unverified?"
  );
}

const changesIn = ({ quest, earlier }: LeftOut) =>
  quest.length > 0
    ? `changes that this commit leaves out: ${listed([...quest, ...earlier])}`
    : "changes that this commit leaves out and that were there before this quest: " +
      listed(earlier);

/** `failed`, unless the run had no exit code: it timed out, or a signal ended it. */
const ended = ({ exit }: Receipt, failed: string) => (exit === null ? "did not finish" : failed);

const lastLine = ({ tail }: Receipt) => cut(lastLines(tail, 1), EVIDENCE_CHARS) || "no output";

const listed = (paths: string[]) => cut(paths.join(", "), EVIDENCE_CHARS);

const commitOf = (tree: string) => `the commit you're pushing (tree \`${short(tree)}\`)`;
