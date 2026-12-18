// The change a review reads: what the push would publish.
import type { Config } from "../config";
import {
  type DiffStat,
  diffStat,
  type GitFailed,
  publishedTrees,
  type ReadOptions,
  statOf,
} from "../git";

export interface Change {
  /** What a remote already has of it. */
  from: string;
  /** The commit's. */
  tree: string;
  stat: DiffStat;
}

export type ChangeRead = ({ kind: "ok" } & Change) | GitFailed;

export async function changeBetween(
  root: string,
  from: string,
  tree: string,
  options: ReadOptions = {}
): Promise<ChangeRead> {
  const read = await diffStat(root, from, tree, options);
  if (read.kind === "too-large") return { kind: "failed", reason: "the diffstat is too large" };
  return read.kind === "failed" ? read : { kind: "ok", from, tree, stat: read.stat };
}

/**
 * The change that a push of `HEAD`, whose tree is `tree`, would publish. It isn't measured from the
 * quest's start tree: a quest may leave the branch it started on, pull what others merged, or follow
 * one whose work was never pushed. After a merge of two published branches, a file that is as one of
 * them has it is left out.
 */
export async function unpublished(
  root: string,
  tree: string,
  options: ReadOptions = {}
): Promise<ChangeRead> {
  const published = await publishedTrees(root, options);
  if (published.kind === "failed") return published;
  let change = await changeBetween(root, published.tree, tree, options);
  for (const other of published.others) {
    if (change.kind === "failed") return change;
    const beside = await changeBetween(root, other, tree, options);
    if (beside.kind === "failed") return beside;
    const differs = new Set(beside.stat.files.map(({ path }) => path));
    change = { ...change, stat: statOf(change.stat.files.filter(({ path }) => differs.has(path))) };
  }
  return change;
}

/** Too small to be worth a review's time: within both limits. */
export const isSmall = (stat: DiffStat, { files, lines }: Config["small"]): boolean =>
  stat.files.length <= files && stat.totalAdded + stat.totalDeleted <= lines;
