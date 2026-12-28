// The facts of a stop at `build`, read before `step` decides where the quest goes.
import { resolveCheck } from "../gate/check";
import { endsInCheck } from "../gate/check-line";
import { heldFor } from "../gate/record";
import { headTree, onRemote, type ReadOptions, treeHash, treeIn } from "../git";
import { pending } from "../graph/guards";
import { passing, type QuestState } from "../graph/quest";
import type { FeatureContext, RunnerParts } from "../runtime/module";
import { readLeftOut } from "../ship/left-out";
import { unhashable } from "./notices";

/**
 * The runner's `facts`. With no tree there is nothing to verify, and in some repos every stop has
 * none, so the Conductor is told once per quest: each notice continues its run, and one per stop
 * would never let it stop.
 */
export function createFacts(ctx: FeatureContext): RunnerParts["facts"] {
  /** By session, the quest whose Conductor was told. In memory, so a reload may tell it again. */
  const told = new Map<string, number>();
  return async (state, { session, cwd, background }, signal) => {
    const [hashed, check, asking, goal] = await Promise.all([
      treeHash(ctx.root, { signal }),
      resolveCheck(ctx),
      ctx.host.hasOpenQuestion(session),
      ctx.host.activeGoal(session),
    ]);
    const { reports, shells } = background;
    const match = { cwd, root: ctx.root, checkMatch: ctx.config.checkMatch };
    const waits = {
      asking,
      goalActive: goal !== undefined,
      background: { reports, shells: shells.length },
      checking:
        check.kind === "command" && shells.some((line) => endsInCheck(line, check.command, match)),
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
    const changed =
      tree !== state.startTree &&
      (holdsWork(state) || !(await isPublished(ctx.root, state.startTree, tree, { signal })));
    return {
      kind: "ok",
      stop: {
        tree,
        changed,
        needsCheck: check.kind === "command" && passing(held, tree) === undefined,
        ...waits,
      },
    };
  };
}

/**
 * The quest edited files, or OMH has checked it before, and the ship guard saw no push of it. Its work
 * may have gone out by a command the guard can't read, such as `gt submit`, and then this stop is the
 * only check it gets.
 */
const holdsWork = ({ stats, lastJoin, shippedTree }: QuestState): boolean =>
  shippedTree === undefined && (stats.editCalls > 0 || lastJoin !== undefined);

/**
 * `HEAD` is a commit that a remote already has, as after a pull, and the work tree, whose hash is `work`,
 * holds no more than that and what was there at `start`, such as the user's notes.
 */
async function isPublished(
  root: string,
  start: string,
  work: string,
  options: ReadOptions
): Promise<boolean> {
  if (!(await onRemote(root, options))) return false;
  const head = treeIn(await headTree(root, options));
  if (head === work) return true;
  const leftOut = await readLeftOut(root, { start, head, work }, options);
  return leftOut?.quest.length === 0;
}
