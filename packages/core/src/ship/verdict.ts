// What the ship guard (#19) says of a push: let it run, refuse it or ask the user, and in which
// words. Pure: `push.ts` reads what it judges.
import { nameOf, type Reader } from "@omh/assets";
import type { UnnamedCheck } from "../gate/check";
import { keptNote } from "../gate/kept-check";
import { type QuestState, type Receipt, type Review, receiptOn } from "../graph/quest";
import { refuses, reviewOn } from "../graph/reviews";
import type { Unsettled } from "../graph/types";
import type { Answer } from "../host/types";
import { bullets, defectLines, nothingBlocking } from "../review/notices";
import {
  capital,
  changedMeanwhile,
  checkOutput,
  cut,
  lastLines,
  plural,
  short,
  shortPaths,
} from "../text";
import type { EntryOf } from "../trace/rows";
import type { LeftOut } from "./left-out";
import type { Sent } from "./line";
import type { PushFacts } from "./push";

/** What `shipCheck` judges: the push as it was read, and what the judge knows of it besides. */
export interface Push extends PushFacts {
  /** The user lets this push go without a check, asked which one the project has. */
  once: boolean;
  /** In this quest, the guard has already refused this commit over the files it leaves out. */
  told: boolean;
  /** The same, over a work tree that git could not hash. */
  toldUnhashed: boolean;
  /** OMH's run of the check, made for this push, when it gave no receipt. */
  unsettled: Unsettled | undefined;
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

export type Refusal = Extract<ShipVerdict, { kind: "refuse" }>;

/** The answers to a question about a push. Only this one lets it run. */
export const PUSH = { id: "push", label: "Push" };
export const CANCEL = { id: "cancel", label: "Don't push" };

export const WHICH_CHECK =
  "Which command checks this project? OMH runs it at the repo's root before each push, and keeps " +
  "your answer for this repo. Type it, or pick one.";

const refuse = (rule: Rule, reason: string): Refusal => ({ kind: "refuse", rule, reason });
const ask = (rule: Rule | undefined, question: string): ShipVerdict => ({
  kind: "ask",
  rule,
  question,
});

const EVIDENCE_CHARS = 200;
/** git names the file that it can't add in the last lines of its error, after any warnings. */
const GIT_ERROR_LINES = 3;
/** A defect has at most 400 characters of its own after its path. */
const DEFECT_CHARS = 500;

/**
 * OpenCode's terminal doesn't scroll a question: in one that is too long the answers are out of sight,
 * while Enter still picks `Push`. In a window of 80 by 24, this many rows are left for the blocking
 * defects and what is asked after them.
 */
const QUESTION_ROWS = 7;
/** What such a row holds for sure, since it breaks between words. */
const ROW_CHARS = 60;
/** The fewest that say what a defect is. */
const DEFECT_ROWS = 2;
/** Three rows, with the words before it. Told of the limit, a model fits a reason for each defect in. */
const REASON_CHARS = 160;

/** For a push from a directory whose commit git cannot read. */
export const unreadable = (dir: string, reason: string): Refusal =>
  refuse(
    "unreadable",
    `OMH: git could not read the commit you're pushing in \`${dir}\`: ` +
      `${cut(reason, EVIDENCE_CHARS)}. Fix that, or name the directory in full, then push.`
  );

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
  const again =
    back?.review.verdict === "fix"
      ? ""
      : " If the user has already told you to push in spite of it, push the same commit again: OMH " +
        "then asks them.";
  const kept = run.check?.source === "kept" ? [keptNote(dir)] : [];
  const red = refuse("red", [failed + again, checkOutput(run.tail), ...kept].join("\n\n"));
  return back ? afterReview(red, back) : red;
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
 * Conductor fixes those too (#118): the review's notice has them, and says what to do with them. A push
 * refused for another reason says both at once. The same commit pushed again is a question. After the
 * last review it says that nothing will read the fix, while the Conductor can still weigh that. The
 * notice at that push (`unreviewedPush`) comes too late for it.
 *
 * It asks for the reason to leave a defect on the push itself, where `reasonIn` finds it (#213): told
 * to say it first, a strong model pushed again without a word. So does a refusal over the files that
 * the commit leaves out, since the same commit is a question there too. Beside any other it doesn't: a
 * new commit comes first, and a failed check is no question unless the user has said to push.
 */
export function afterReview(verdict: ShipVerdict, { review, last }: Back): ShipVerdict {
  if (!refuses(review)) return verdict;
  if (review.verdict !== "fix") return overMinors(verdict, review);
  const unread = last ? " OMH won't review the fix: tell the user that nothing reviewed it." : "";
  const blocking = defectLines(review, "blocking");
  const [them, one] = blocking.length === 1 ? ["it", "it"] : ["them", "a defect"];
  const asksNext = verdict.kind !== "refuse" || verdict.rule === "uncommitted";
  const next = asksNext
    ? `Fix ${them}, then push again.${unread} To leave ${one}, push the same commit again with your ` +
      `reason on the line. OMH shows the user its first ${REASON_CHARS} characters as it asks them: ` +
      "`git push  # leaves <path:line>: <why>`."
    : `Fix ${them}, or tell the user why not, then push again.${unread}`;
  const reason =
    `OMH: the Critic read ${commitOf(review.tree)} and found ` +
    `${plural(blocking.length, "blocking defect")}:\n${bullets(blocking)}\n\n${next}`;
  if (verdict.kind !== "refuse") return refuse("review", reason);
  return { ...verdict, reason: `${verdict.reason}\n\n${reason}` };
}

/**
 * Minor defects to fix first refuse a push that nothing else does (#201). The Conductor may find none
 * worth it, so the same commit pushed again goes on to its own verdict, and this says which. Beside
 * another refusal the review's notice is enough. A review is always left for the fix (`reviewFor` in
 * `judge.ts`).
 */
function overMinors(verdict: ShipVerdict, review: Review): ShipVerdict {
  if (verdict.kind === "refuse") return verdict;
  const again = verdict.kind === "ask" ? "OMH then asks the user" : "it goes out";
  return refuse(
    "minors",
    `OMH: the Critic read ${commitOf(review.tree)} and found ${nothingBlocking(review)}, which OMH's ` +
      "message lists. Once you have fixed what is worth it, commit and push again. With nothing to " +
      `fix, push the same commit again: ${again}.`
  );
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
  const review = state && reviewOn(state, tree);
  return review ? withReview(verdict, review) : verdict;
}

/** The guard reads `HEAD` before the line runs, so a commit the line makes has no tree yet. */
const commitFirst = refuse(
  "commit-first",
  "OMH judges the commit you push before your command runs. Commit first, then push in a " +
    "separate command once that one has finished."
);

/**
 * For a push that the user let out, when another commit has landed since they were asked (#225). It
 * doesn't ask about that one at once: a second question right after a yes reads like the first.
 */
export const movedSinceAsked = refuse(
  "commit-first",
  "OMH: `HEAD` has moved since the user was asked about this push, and their yes was for the " +
    "commit before. Push again: OMH then judges the new one."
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
 * The trace keeps the model's, so its rows don't change with the cast. `reason` is the Conductor's, to
 * leave the blocking defects, and only the user reads it there.
 */
export function questionFor(
  verdict: Extract<ShipVerdict, { question: string }>,
  reader: Reader,
  reason?: string
): string {
  const { question } = verdict;
  const review = verdict.kind === "ask" ? verdict.review : undefined;
  if (review === undefined) return question;
  if (reader === "user" && review.verdict === "fix") return overDefects(review, question, reason);
  return `${outcomeOf(review, reader)} ${question}`;
}

/**
 * What the user needs for a yes over blocking defects: the first ones, a line each, and why the
 * Conductor leaves them. The terminal folds the refusal away, which has them all, and the Conductor
 * often pushes again with no word to the user (#213).
 */
function overDefects(review: Review, question: string, reason: string | undefined): string {
  const blocking = defectLines(review, "blocking").map(shortPaths);
  const rows = Math.max(DEFECT_ROWS, QUESTION_ROWS - Math.ceil(question.length / ROW_CHARS));
  const first = blocking.slice(0, Math.floor(rows / DEFECT_ROWS));
  const chars = Math.floor(rows / first.length) * ROW_CHARS;
  const listed = first.map((line) => cut(line, chars));
  // A bullet too: the web app reads Markdown, where a plain line would join the last defect's.
  if (blocking.length > first.length) listed.push(`and ${blocking.length - first.length} more`);
  const conductor = capital(nameOf("conductor", "user"));
  const them = blocking.length === 1 ? "it" : "them";
  return [
    `${capital(nameOf("critic", "user"))} found ${plural(blocking.length, "blocking defect")} in ` +
      `this commit:\n${bullets(listed)}`,
    reason === undefined
      ? `${conductor} gave no reason with this push.`
      : `${conductor} leaves ${them}: ${cut(shortPaths(reason), REASON_CHARS)}`,
    question,
  ].join("\n\n");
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
  const review = reviewOn(state, tree);
  const reviewed = review !== undefined && review.verdict !== "error";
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
 * The Conductor reads its refusal only when the run could not settle it. When that run gave no receipt,
 * the push is the user's to judge at once, as with no check, since the Conductor's own would do no
 * better: it needs the permission that the host refused, or runs beside what moved the tree.
 *
 * Not all that changed during the quest is the Conductor's: the user may have edited a file, or the
 * check written one. So a commit is refused over its files once, and pushed again it is a question.
 * A file that keeps changing, such as a dev server's log, outdates every run. The question then goes
 * by the quest's latest, since one more would be outdated too.
 *
 * While git can't hash the work tree, no run counts, whoever makes it, and nothing says what the commit
 * leaves out.
 */
function withNoPass(
  state: QuestState,
  tree: string,
  check: string,
  { workTree, unhashed, leftOut, told, toldUnhashed, unsettled }: Push
): ShipVerdict {
  const receipt = receiptOn(state, tree);
  const run = workTree === undefined ? undefined : receiptOn(state, workTree);
  const unfinished = leftOut !== undefined && leftOut.quest.length > 0;
  // A commit that failed on its own is the user's to judge, unless the fix is what it leaves out.
  if (unfinished && !told && (run?.exit === 0 || receipt === undefined)) {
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
  // A pass of OMH's on files that moved is newer than that.
  if (unsettled?.kind !== "moved" && unfinished && latest !== undefined) {
    return askOutdated(latest, leftOut);
  }
  if (unsettled !== undefined) return askUnchecked(unsettled, tree, leftOut);
  if (unhashed !== undefined) return withNoWorkTree(tree, unhashed, toldUnhashed);
  return refuse(
    "no-receipt",
    `OMH: ${commitOf(tree)} has no passing check. Run \`${check}\` on it, then push in a ` +
      "separate command."
  );
}

/**
 * What git can't add may be the Conductor's, such as a folder where it ran `git init`, or the user's. So
 * the commit is refused over it once, and pushed again it is a question (#232).
 */
function withNoWorkTree(tree: string, reason: string, told: boolean): ShipVerdict {
  const error = cut(lastLines(reason, GIT_ERROR_LINES), EVIDENCE_CHARS);
  if (told) {
    return ask(
      "no-receipt",
      `Git can't read your working tree, so OMH has no result for ${commitOf(tree)}: ${error}. ` +
        "Push unverified?"
    );
  }
  return refuse(
    "no-receipt",
    `OMH: git can't read your working tree, so no run of the check counts for ${commitOf(tree)}: ` +
      `${error}. Fix that, but delete only files you made, then push in a separate command. An ` +
      "untracked file that is not part of this change can go in `.git/info/exclude`. If you can't " +
      "fix it, push the same commit again: OMH then asks the user."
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

/** Nothing has a result for the commit, and OMH's own run gave none. */
function askUnchecked(
  unsettled: Unsettled,
  tree: string,
  leftOut: LeftOut | undefined
): ShipVerdict {
  const ran =
    unsettled.kind === "refused"
      ? `OMH was not allowed to run \`${unsettled.check}\`, so it`
      : `\`${unsettled.check}\` passed, but ${changedMeanwhile(unsettled.files)}, so OMH`;
  const also = leftOut ? ` It leaves out: ${listed([...leftOut.quest, ...leftOut.earlier])}.` : "";
  return ask("no-receipt", `${ran} has no result for ${commitOf(tree)}.${also} Push unverified?`);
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
