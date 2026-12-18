// The facts of a stop at `build`, read before `step` decides where the quest goes.
import { treeHash } from "../git";
import { pending } from "../graph/guards";
import type { FeatureContext } from "../runtime/module";
import type { RunnerParts } from "../runtime/runner";
import { unhashable } from "./notices";

/**
 * The runner's `facts`. With no tree there is nothing to verify, and in some repos every stop has
 * none, so the Conductor is told once per quest: each notice continues its run, and one per stop
 * would never let it stop.
 */
export function createFacts(ctx: FeatureContext): RunnerParts["facts"] {
  /** By session, the quest whose Conductor was told. In memory, so a reload may tell it again. */
  const told = new Map<string, number>();
  return async (state, { session, background }, signal) => {
    const [hashed, asking, goal] = await Promise.all([
      treeHash(ctx.root, { signal }),
      ctx.host.hasOpenQuestion(session),
      ctx.host.activeGoal(session),
    ]);
    const waits = { asking, goalActive: goal !== undefined, background };
    if (hashed.kind === "failed") {
      // A pending stop verifies nothing anyway. An interrupt fails the hash too, and a notice would
      // restart the run the user stopped.
      if (!pending(waits) && !signal.aborted && told.get(session.id) !== state.quest) {
        await ctx.host.postNotice(session, unhashable(hashed.reason));
        told.set(session.id, state.quest);
      }
      return { kind: "no-tree", reason: hashed.reason };
    }
    const { tree } = hashed;
    return {
      kind: "ok",
      stop: {
        tree,
        changed: tree !== state.startTree,
        // No stop asks for a review: the quest's one comes before its first push (#20). #17 would
        // wire in the Sorting Hat's rules, and #18 its guards.
        guardFlags: [],
        needsReview: false,
        reviewCovers: false,
        ...waits,
      },
    };
  };
}
