// What the ship guard (#19) says of a push: let it run, refuse it or ask the user, and in which
// words. Pure: `judge.ts` reads what it judges.
import { nameOf, type Reader } from "@omh/assets";
import type { ResolvedCheck, UnnamedCheck } from "../gate/check";
import { keptNote } from "../gate/kept-check";
import { type QuestState, type Receipt, type Review, receiptOn } from "../graph/quest";
import type { Answer, Notice } from "../host/types";
import { bullets, defectLines, nothingBlocking } from "../review/notices";
import { COMMAND_CHARS, capital, checkOutput, cut, lastLines, plural, short } from "../text";
import type { EntryOf } from "../trace/rows";
import type { LeftOut } from "./left-out";
import type { Sent, Ship } from "./line";

/** What `shipCheck` judges, read before the push runs. */
export interface Push extends Omit<Ship, "intoTail" | "sends"> {
  /** What the line sends besides the commit with `headTree` (#98). */
  others: Sent[];
  /** What it sends by a name that git can't read, or not yet. */
  unread: Sent[];
  check: ResolvedCheck;
  /** The user lets this push go without a check, asked which one the project has. */
  once: boolean;
  /** The tree of the commit pushed, or `undefined` before the first commit. */
  headTree: string | undefined;
  /** `undefined` when git could not hash it. */
  workTree: string | undefined;
  /** What the commit lacks of the work tree. `undefined` when they match, or git could not compare them. */
  leftOut: LeftOut | undefined;
  /** In this quest, the guard has already refused this commit over the files it leaves out. */
  told: boolean;
  /** The host's permissions have just kept OMH from running the check for this push. */
  checkRefused: boolean;
  /** The work tree the session is in, the only one whose check runs give receipts. */
  root: string;
  /** The push runs in `root`, not in another worktree or repo. */
  inRoot: boolean;
  /** The top of the other worktree of `root`'s repo that the push runs in, if it runs in one. */
  worktree: string | undefined;
}

type Rule = NonNullable<EntryOf<"ship">["rule"]>;

export type ShipVerdict =
  /** `no-check`: the user said that the project has none. */
  | { kind: "ok"; rule?: "no-check" }
  | { kind: "refuse"; rule: Rule; reason: string }
  /**
   * `rule` is `undefined` only with no quest, where no row is written. `question` names no agent:
   * `questionFor` tells each reader what came of `review`, the commit's, before it.
   */
  | { kind: "ask"; rule: Rule | undefined; question: string; review?: Review }
  /** The user was asked before the review, so OMH doesn't ask again. */
  | { kind: "answered"; rule: Rule; question: string; answer: Answer };

/** The answers to a question about a push. Only this one lets it run. */
export const PUSH = { id: "push", label: "Push" };
export const CANCEL = { id: "cancel", label: "Don't push" };

export const WHICH_CHECK =
  "Which command checks this project? OMH runs it at the repo's root before each push, and keeps " +
  "your answer for this repo. Type it, or pick one.";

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
 * the tree, which the Conductor took for a commit that was not the one it pushed. Without "held", a
 * small model took the push for one that hadn't waited (#135).
 */
export function runningCheck(check: string, tree: string): Notice {
  const running = `running ${cut(check, COMMAND_CHARS)}`;
  return {
    label: `OMH ▸ ${running} on ${short(tree)} before the push`,
    text: `OMH held this push and started ${running}: the push runs only if it passes.`,
  };
}

/**
 * Posted when that run has passed. The review may still refuse the push, or the user say no, so it
 * doesn't say that the push went out. A failed run is told by the refusal (`failedCheck`).
 */
export function checkPassed({ command, tree }: Pick<Receipt, "command" | "tree">): Notice {
  const passed = `${cut(command, COMMAND_CHARS)} passed`;
  return {
    label: `OMH ✓ ${passed} on ${short(tree)}`,
    text: `OMH held this push while it ran the check. ${passed}.`,
  };
}

/**
 * The same for a push that waits for the Critic's review of the commit with `tree`, and for OMH's
 * run of `check` beside it when there is one to make.
 */
export function reviewing(tree: string, check: string | undefined): Notice {
  const critic = nameOf("critic", "user");
  const commit = short(tree);
  if (check === undefined) {
    return {
      label: `OMH ▸ ${critic} is reading ${commit} before the push`,
      text:
        "OMH held this push and started the Critic's review of its commit: the push runs only if " +
        "the review finds nothing that blocks it.",
    };
  }
  const running = `running ${cut(check, COMMAND_CHARS)}`;
  return {
    label: `OMH ▸ ${running} while ${critic} reads ${commit} before the push`,
    text:
      `OMH held this push and started ${running} and the Critic's review of its commit: the push ` +
      "runs only if the check passes and the review finds nothing that blocks it.",
  };
}

/**
 * Posted before the question about a push whose `check` the host's permissions kept OMH from running.
 * `runningCheck` and `reviewing` said that the push runs only if the check passes, so one the user lets
 * out would read as a pass.
 */
export function uncheckedPush(check: string): Notice {
  const refused = `not allowed to run ${cut(check, COMMAND_CHARS)}`;
  return {
    label: `OMH ! ${refused} before the push`,
    text: `OMH was ${refused}, so no check speaks for this push. It runs only if the user says so.`,
  };
}

/**
 * For a push whose check OMH ran, when it failed, beside the review that held it if one did. The
 * Conductor has not seen this failure, so it gets a turn to fix it. The same commit pushed again is a
 * question, and the refusal says so only for a user who has already said to push (#102), since the
 * user says yes to nearly every question. Beside a blocking defect, which is news to the user, it
 * leaves that out. `dir` is OMH's, where a check that the user named is kept: a wrong answer shows
 * here first.
 */
export function failedCheck(run: Receipt, dir: string, back?: Back): ShipVerdict {
  const failed =
    `OMH ran \`${run.command}\` on your working tree before the push, and it ` +
    `${ended(run, "fails")}. Fix it, or tell the user why not.`;
  const kept = run.check?.source === "kept" ? [keptNote(dir)] : [];
  const evidence = [checkOutput(run.tail), ...kept].join("\n\n");
  if (back?.review.verdict === "fix") {
    return afterReview(refuse("red", `${failed}\n\n${evidence}`), back);
  }
  return refuse(
    "red",
    `${failed} If the user has already told you to push in spite of it, push the same commit ` +
      `again: OMH then asks them.\n\n${evidence}`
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
export function shipCheck(state: QuestState | undefined, push: Push): ShipVerdict | UnnamedCheck {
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
  if (verdict.kind === "unnamed") return verdict;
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
  if (verdict.kind === "ask") return { ...verdict, review };
  const blocked = verdict.kind !== "refuse" && review.verdict === "fix";
  return blocked ? { kind: "ask", rule: "review", question: "Push anyway?", review } : verdict;
}

/**
 * The question in `reader`'s words: the user's for the form, a model's for the refusal after their no.
 * The trace keeps the model's, so its rows don't change with the cast.
 */
export function questionFor(
  verdict: Extract<ShipVerdict, { question: string }>,
  reader: Reader
): string {
  const review = verdict.kind === "ask" ? verdict.review : undefined;
  return review ? `${outcomeOf(review, reader)} ${verdict.question}` : verdict.question;
}

function outcomeOf(review: Review, reader: Reader): string {
  const critic = nameOf("critic", reader);
  if (review.verdict === "error") return `No review of this commit came back from ${critic}.`;
  if (review.verdict === "ship") {
    return `${capital(critic)} read this commit and found ${nothingBlocking(review)}.`;
  }
  const [first = "", ...others] = defectLines(review, "blocking");
  const defect = cut(first, DEFECT_CHARS).replace(/\.$/, "");
  const more = others.length > 0 ? ` (and ${others.length} more)` : "";
  return (
    `${capital(critic)} found ${plural(others.length + 1, "blocking defect")} in ` +
    `${commitOf(review.tree)}: ${defect}${more}.`
  );
}

/**
 * What the runs of the check say of the push: `state` holds those of `push.check` alone, so none when
 * there is no check. The user's word that there is none holds only in the session's own folder: this
 * repo's "no check" lets nothing out of another one. So a missing check comes last, for a push that an
 * answer can settle (#127).
 */
function onReceipts(
  state: QuestState | undefined,
  tree: string,
  push: Push
): ShipVerdict | UnnamedCheck {
  // The prompt that should have started one found no tree to start from.
  if (state === undefined) {
    return ask(
      undefined,
      "OMH has no quest in this session, so it recorded no check run. Push unverified?"
    );
  }
  const { check, once } = push;
  const receipt = receiptOn(state, tree);
  if (receipt?.exit === 0) return { kind: "ok" };
  if (receipt === undefined && !push.inRoot) return fromElsewhere(state, tree, push);
  if (check.kind === "command") return withNoPass(state, tree, check.command, push);
  if (check.kind === "none") return { kind: "ok", rule: "no-check" };
  return once ? saidOnce : check;
}

/**
 * For a commit that no run of the check and no review can reach from the session's folder. The session
 * can move to another worktree of its repo, where both can, so the Conductor is told so, once in a
 * quest (#128). A push from there after that is the user's to judge, as one from another repo is.
 */
function fromElsewhere(
  state: QuestState,
  tree: string,
  { root, dir, worktree }: Push
): ShipVerdict {
  // The same commit may have been reviewed in `root`, where OMH was not allowed to run the check. A
  // review that did not come back read nothing.
  const reviewed = state.reviews.some((held) => held.tree === tree && held.verdict !== "error");
  const lacks = reviewed ? "no check run" : "no check run and no review";
  if (worktree !== undefined && !state.elsewhereRefused) {
    return refuse(
      "elsewhere",
      `OMH: this push runs in \`${worktree}\`, and this session is in \`${root}\`, so OMH has ` +
        `${lacks} for the commit. Move this session into \`${worktree}\` with OpenCode's session ` +
        "move, then push again. If you can't, push again from here: OMH then asks the user."
    );
  }
  return ask(
    "elsewhere",
    `OMH checks only \`${root}\`, where this session is, so it has ${lacks} for the commit you're ` +
      `pushing from \`${dir}\`. Push unverified?`
  );
}

const saidOnce: ShipVerdict = {
  kind: "answered",
  rule: "no-check",
  question: WHICH_CHECK,
  answer: { kind: "option", id: PUSH.id },
};

/**
 * A run of the check reads the work tree, so it speaks for the commit only when the two match. What
 * the quest changed, the Conductor can commit, so that comes first. Then `no-receipt` means that a
 * run settles the push, or tells the user what they are asked about, so `judge.ts` makes that run.
 * The Conductor reads its refusal only when the run could not settle it. When the host's permissions
 * refuse that run, the push is the user's to judge at once, as with no check: the Conductor's own run
 * needs the same permission, so sending it to try would only ask the user again.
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

/** Nothing has a result for the commit, and OMH was not allowed to get one. */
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
