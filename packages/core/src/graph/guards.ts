// The predicates the edge guards are built from. Pure: each reads only its arguments.
import type { Config } from "../config";
import { passing, type QuestState } from "./quest";
import type { Join, StopFacts } from "./types";

/**
 * The check did not fail and the Critic asked for no fix. A missing check, which the ship guard asks
 * the user about (#19), still counts, and so does a Critic `error`.
 */
export const green = (join: Pick<Join, "check" | "critic">): boolean =>
  join.check !== "fail" && join.critic !== "fix";

/**
 * The stop is not the end of the work: a question waits on its answer, a `/goal` drives another
 * round, or a report is still to come, whose end wakes the Conductor again. A shell left running
 * does not count: a dev server never ends and would hold `build` for good (#6).
 */
export const pending = (stop: Pick<StopFacts, "asking" | "goalActive" | "background">): boolean =>
  stop.asking || stop.goalActive || stop.background.reports > 0;

/**
 * Since the last join the Conductor has run no tool, and no shell it left running has ended. So a
 * tree that moved is not its work: a dev server's log, say. After a green, verifying that would
 * loop, as each notice continues the run.
 */
export const untouched = (s: QuestState, { shells }: StopFacts["background"]): boolean =>
  s.stats.toolCalls === s.lastJoin?.toolCalls && shells >= s.shells;

/**
 * The quest's latest push took all its work, and nothing has changed since. A file that was there
 * before the quest, such as the user's notes, stays in the work tree and is no work of its own.
 */
export const shipped = (s: QuestState, tree: string): boolean =>
  tree === s.shippedTree || tree === s.shippedWork;

/**
 * OMH has judged this very tree, and another verify would only repeat its verdict. Two things change
 * a verdict and no tree, and neither costs a run:
 * - The plan is done since a green that left steps: the ticks are in the plan file, and that tree
 *   still needs its review and `ready`.
 * - The check has passed since it failed: the fix was outside the tree, such as an install, or the
 *   failure was a flaky one. The Critic's defects stand until the tree changes.
 */
export function judged(s: QuestState, stop: StopFacts, cfg: Config): boolean {
  const last = s.lastJoin;
  if (last === undefined) return false;
  const same = last.tree === stop.tree;
  if (green(last)) return (same || untouched(s, stop.background)) && !planDone(s, cfg);
  // A red on a tree that moved is judged again even so: a fixer that fails leaves its fix behind.
  return same && (last.critic === "fix" || passing(s, stop.tree) === undefined);
}

/** The diff needs a review that no earlier one covers, and the plan is done. */
export const reviewDue = (s: QuestState, stop: StopFacts, cfg: Config): boolean =>
  stop.needsReview && stop.reviewCovers === false && planDone(s, cfg);

/** The streak's first red, or a failure unlike the last one. */
export const progressed = (s: QuestState, join: Join): boolean =>
  s.attempts.fix === 0 || join.failure !== s.attempts.lastFailure;

/**
 * No plan, every step ticked, or the stops cap reached, which bounds the steps loop when the
 * Conductor never ticks.
 */
export function planDone(s: QuestState, cfg: Config): boolean {
  if (s.plan === undefined) return true;
  const { steps, stops } = s.plan;
  return steps.every((step) => step.done) || stops >= cfg.plan.maxStopsPerStep * steps.length;
}
