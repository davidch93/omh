// The facts of a stop at `build`, read before `step` decides where the quest goes.
import { resolveCheck } from "../gate/check";
import { endsInCheck } from "../gate/check-line";
import { heldFor } from "../gate/record";
import { treeHash } from "../git";
import { pending } from "../graph/guards";
import { passing } from "../graph/quest";
import type { FeatureContext, RunnerParts } from "../runtime/module";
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
    const [hashed, check, asking, goal] = await Promise.all([
      treeHash(ctx.root, { signal }),
      resolveCheck(ctx),
      ctx.host.hasOpenQuestion(session),
      ctx.host.activeGoal(session),
    ]);
    const { reports, shells } = background;
    const waits = {
      asking,
      goalActive: goal !== undefined,
      background: { reports, shells: shells.length },
      checking: check.kind === "command" && shells.some((line) => runs(ctx, line, check.command)),
    };
    if (hashed.kind === "failed") {
      // A stop that waits verifies nothing anyway. An interrupt fails the hash too, and a notice would
      // restart the run the user stopped.
      const idle = !pending(waits) && !waits.checking;
      if (idle && !signal.aborted && told.get(session.id) !== state.quest) {
        await ctx.host.postNotice(session, unhashable(hashed.reason));
        told.set(session.id, state.quest);
      }
      return { kind: "no-tree", reason: hashed.reason };
    }
    const { tree } = hashed;
    const held = heldFor(state, check);
    return {
      kind: "ok",
      stop: {
        tree,
        changed: tree !== state.startTree,
        needsCheck: check.kind === "command" && passing(held, tree) === undefined,
        ...waits,
      },
    };
  };
}

/** The host doesn't say in which folder a shell runs, so a run in another one counts too, until it ends. */
const runs = ({ root, config }: FeatureContext, line: string, check: string) =>
  endsInCheck(line, check, { cwd: root, root, checkMatch: config.checkMatch });
