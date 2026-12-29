// What OMH posts while it holds a push: what the push waits for, that OMH's run of the check passed or
// settled nothing, and that nothing reviewed the commit. Pure. The review's end is told by
// `review/notices.ts`.
//
// The Conductor reads each of them with the push's own result, so the texts say what a push that ran
// proves, and that OMH held it: without that, a small model took it for one that hadn't waited (#135).
// None says that the push went out, since a refusal or the user's no can still come.
import { nameOf } from "@omh/assets";
import type { Receipt } from "../graph/quest";
import type { Unsettled } from "../graph/types";
import type { Notice } from "../host/types";
import { COMMAND_CHARS, changedMeanwhile, cut, short } from "../text";

/**
 * Posted while the push waits for OMH's run of the check on `tree`, the work tree. The text leaves out
 * the tree, which the Conductor took for a commit that was not the one it pushed.
 */
export function runningCheck(check: string, tree: string): Notice {
  const running = `running ${cut(check, COMMAND_CHARS)}`;
  return {
    label: `OMH ▸ ${running} on ${short(tree)} before the push`,
    text: `OMH held this push and started ${running}: the push runs only if it passes.`,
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

/** Posted when OMH's run has passed. A refusal tells of one that failed (`failedCheck`). */
export function checkPassed({ command, tree }: Pick<Receipt, "command" | "tree">): Notice {
  const passed = `${cut(command, COMMAND_CHARS)} passed`;
  return {
    label: `OMH ✓ ${passed} on ${short(tree)}`,
    text: `OMH held this push while it ran the check. ${passed}.`,
  };
}

/**
 * Posted before the question about a push that OMH's run of its check settled nothing for.
 * `runningCheck` and `reviewing` said that the push runs only if the check passes, so one the user lets
 * out would read as a pass.
 */
export function uncheckedPush(unsettled: Unsettled): Notice {
  const name = cut(unsettled.check, COMMAND_CHARS);
  const so = "so no check speaks for this push. It runs only if the user says so.";
  if (unsettled.kind === "refused") {
    const refused = `not allowed to run ${name}`;
    return { label: `OMH ! ${refused} before the push`, text: `OMH was ${refused}, ${so}` };
  }
  const passed = `${name} passed, but ${changedMeanwhile(unsettled.files)}`;
  return { label: `OMH ! ${passed}`, text: `${passed}, ${so}` };
}

/**
 * Posted for a commit with `tree` that may go out once the quest has no review left for it. It says
 * nothing of the quest's earlier reviews, since one that never came back read nothing.
 */
export const unreviewedPush = (tree: string): Notice => ({
  label: `OMH ! nothing reviewed ${short(tree)}`,
  text:
    "OMH: nothing reviewed the commit you're pushing, and this task gets no other review. Tell the " +
    "user that nothing reviewed it.",
});
