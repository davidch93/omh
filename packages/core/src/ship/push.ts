// Reads a push for the ship guard (#19): the commit it sends, what the line sends besides, the work
// tree beside it, and the check that has to have passed.
import { type ResolvedCheck, resolveCheck } from "../gate/check";
import { commitTree, type ReadOptions, topLevel, treeHash, treeIn } from "../git";
import { omhDir } from "../paths";
import type { ModuleContext } from "../runtime/module";
import { type LeftOut, readLeftOut } from "./left-out";
import type { Sent, Ship } from "./line";

export interface PushFacts extends Omit<Ship, "intoTail" | "sends"> {
  /** What the line sends besides the commit with `headTree` (#98). */
  others: Sent[];
  /** What it sends by a name that git can't read, or not yet. */
  unread: Sent[];
  check: ResolvedCheck;
  /** The tree of the commit pushed, or `undefined` before the first commit. */
  headTree: string | undefined;
  /** `undefined` when git could not hash it. */
  workTree: string | undefined;
  /** Why git could not hash it, in the user's locale. */
  unhashed: string | undefined;
  /** What the commit lacks of the work tree. `undefined` when they match, or git could not compare them. */
  leftOut: LeftOut | undefined;
  /** The work tree the session is in, the only one whose check runs give receipts. */
  root: string;
  /** The push runs in `root`, not in another worktree or repo. */
  inRoot: boolean;
  /** The top of the other worktree of `root`'s repo that the push runs in, if it runs in one. */
  worktree: string | undefined;
}

/** Read before the push runs. The trees are the quest's first, and the pushed commit's. */
export async function readPush(
  ctx: ModuleContext,
  ship: Ship,
  startTree: string | undefined,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<PushFacts> {
  const [work, place, check, beyond] = await Promise.all([
    treeHash(ship.dir, { signal }),
    placeOf(ctx, ship.dir, { signal }),
    resolveCheck(ctx),
    beyondHead(ship, headTree, signal),
  ]);
  const workTree = treeIn(work);
  const trees = { start: startTree, head: headTree, work: workTree };
  return {
    dir: ship.dir,
    movesHead: ship.movesHead,
    ...beyond,
    check,
    headTree,
    workTree,
    unhashed: work.kind === "failed" ? work.reason : undefined,
    leftOut: await readLeftOut(ship.dir, trees, { signal }),
    root: ctx.root,
    ...place,
  };
}

/** Every worktree of a repo shares OMH's directory, which tells one from another repo. */
export async function placeOf(
  { root, dir: own }: ModuleContext,
  dir: string,
  options: ReadOptions
): Promise<Pick<PushFacts, "inRoot" | "worktree">> {
  const top = await topLevel(dir, options);
  if (top.kind !== "ok") return { inRoot: false, worktree: undefined };
  if (top.dir === root) return { inRoot: true, worktree: undefined };
  const shared = await omhDir(dir, options);
  const sameRepo = shared.kind === "ok" && shared.dir === own;
  return { inRoot: false, worktree: sameRepo ? top.dir : undefined };
}

/** What the line sends that is not known to be the commit with `headTree`. */
async function beyondHead(
  { dir, sends }: Ship,
  headTree: string | undefined,
  signal: AbortSignal
): Promise<Pick<PushFacts, "others" | "unread">> {
  const others: Sent[] = [];
  const unread: Sent[] = [];
  for (const sent of sends) {
    if (sent.kind === "every") {
      others.push(sent);
      continue;
    }
    if (sent.ref === "HEAD" && sent.dir === dir) continue;
    const tree = treeIn(await commitTree(sent.dir, sent.ref, { signal }));
    if (tree === undefined) unread.push(sent);
    else if (tree !== headTree) others.push(sent);
  }
  return { others, unread };
}
