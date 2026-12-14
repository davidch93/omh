// The predicates the edge guards are built from. Pure: each reads only its arguments.
import type { Config } from "../config";
import type { QuestState } from "./quest";
import type { Join, StopFacts } from "./types";

/**
 * The check did not fail and the Critic asked for no fix. A missing check or a Critic `error`
 * still counts, and the ship guard asks the user before such a push (#19).
 */
export const green = (join: Join): boolean => join.check !== "fail" && join.critic !== "fix";

/**
 * The stop is not the end of the work: a question waits on its answer, a `/goal` drives another
 * round, or a report is still to come, whose end wakes the Conductor again. A shell left running
 * does not count: a dev server never ends and would hold `build` for good (#6).
 */
export const pending = (stop: StopFacts): boolean =>
  stop.asking || stop.goalActive || stop.background.reports > 0;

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
