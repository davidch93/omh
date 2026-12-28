// Where OMH last looked at a quest that rests at `ready` or `done`, and so what has come since. Work
// that no stop has judged yet begins there, and not on the tree that a next quest happens to find.
import type { QuestState } from "./quest";
import type { StopFacts } from "./types";

/**
 * Since OMH last looked, the Conductor has run no tool, and no shell it left running has ended. So a
 * tree that moved is not its work: a dev server's log, say. After a green, verifying that would
 * loop, as each notice continues the run.
 */
export const untouched = (s: QuestState, shells: number): boolean =>
  s.stats.toolCalls === s.looked?.toolCalls && shells >= s.shells;

/**
 * Where the quest of a prompt starts when the Conductor has run a tool since OMH last looked: what has
 * changed may be its work. `undefined` when it has run none, so what has changed is the user's own.
 */
export const unseenFrom = (s: QuestState): string | undefined =>
  s.stats.toolCalls === s.looked?.toolCalls ? undefined : s.looked?.tree;

/**
 * `s` for a session in `root`. What OMH saw in another folder says nothing of this one, which may hold
 * the user's own unfinished work, as after a move back from a worktree.
 */
export const lookedIn = (s: QuestState, root: string): QuestState =>
  s.looked === undefined || s.root === root ? s : { ...s, looked: undefined };

/**
 * For a stop that found no new work on `tree`, so what the user then edits is not taken for the
 * Conductor's. Not while a report is still to come, since the job behind it may be about to edit.
 */
export function lookedAgain(
  s: QuestState,
  { tree, background }: Pick<StopFacts, "tree" | "background">
): QuestState {
  if (background.reports > 0) return s;
  const { toolCalls } = s.stats;
  return { ...s, shells: background.shells, looked: { tree, toolCalls } };
}
