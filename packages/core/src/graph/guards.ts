// The predicates the edge guards are built from. Pure: each reads only its arguments.
import type { Config } from "../config";
import { openRefusal, passing, type QuestState, reviewLeft } from "./quest";
import type { Join, StopFacts } from "./types";

/** Work that no check speaks for counts too: the ship guard stands between it and a push (#19). */
export const green = (join: Pick<Join, "check">): boolean => join.check !== "fail";

/**
 * The stop is not the end of the work: a question waits on its answer, a `/goal` drives another
 * round, or a report is still to come, whose end wakes the Conductor again. A shell left running
 * does not count: a dev server never ends and would hold `build` for good (#6).
 */
export const pending = (stop: Pick<StopFacts, "asking" | "goalActive" | "background">): boolean =>
  stop.asking || stop.goalActive || stop.background.reports > 0;

/**
 * The Conductor's own run of the check goes on in the background, and OMH's would be a second one beside
 * it. Its end brings another stop (#164). No stop waits when the tree has its pass, since OMH would run
 * nothing, or once the quest has had its review: held at `build`, it would take in the next prompt, whose
 * work would then go out unread.
 */
export const awaitsRun = (
  s: QuestState,
  { checking, needsCheck }: Pick<StopFacts, "checking" | "needsCheck">,
  { review }: Pick<Config, "review">
): boolean =>
  checking && needsCheck && (s.reviews.length === 0 || reviewLeft(s, review.maxPerQuest));

/**
 * The Critic refused the quest's last push, and the user has not settled it. Ended by a stop with no
 * change, the quest would take the defects with it, and "push it anyway" would only get the same commit
 * read and refused again (#176). With no review left it may end: the next prompt's work would otherwise
 * join it, and go out unread.
 */
export const refused = (s: QuestState, { review }: Pick<Config, "review">): boolean =>
  openRefusal(s) !== undefined && reviewLeft(s, review.maxPerQuest);

/**
 * Since the last join the Conductor has run no tool, and no shell it left running has ended. So a
 * tree that moved is not its work: a dev server's log, say. After a green, verifying that would
 * loop, as each notice continues the run.
 */
export const untouched = (s: QuestState, shells: number): boolean =>
  s.stats.toolCalls === s.lastJoin?.toolCalls && shells >= s.shells;

/**
 * The quest's latest push took all its work, and nothing has changed since. A file that was there
 * before the quest, such as the user's notes, stays in the work tree and is no work of its own.
 */
export const shipped = (s: QuestState, tree: string): boolean =>
  tree === s.shippedTree || tree === s.shippedWork;

/**
 * `tree` holds work from after the quest's green, and once it is `done`, from after its push. A rebase
 * counts too, since a tree doesn't say whose work it holds.
 */
export const newWork = (s: QuestState, tree: string): boolean =>
  tree !== s.readyTree && !(s.node === "done" && shipped(s, tree));

/**
 * OMH has judged this very tree red, and another verify would only repeat the failure. Unless the
 * check has passed on it since: the fix was outside the tree, such as an install, or the failure was
 * a flaky one.
 *
 * A green holds no stop back: the quest is at `build` after one only on an edit at `ready`, and the
 * tree of that edit is due its own `ready`.
 */
export function judged(s: QuestState, stop: StopFacts): boolean {
  const last = s.lastJoin;
  if (last === undefined || green(last)) return false;
  // On a tree that moved it is verified again, even with no tool run since: a check that fixes what
  // it can and then fails leaves its fix behind.
  return last.tree === stop.tree && passing(s, stop.tree) === undefined;
}

/** The streak's first red, or a failure unlike the last one. */
export const progressed = (s: QuestState, join: Join): boolean =>
  s.attempts.fix === 0 || join.failure !== s.attempts.lastFailure;
