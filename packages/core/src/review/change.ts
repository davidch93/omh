// The change a review reads: what the push would publish.
import type { Config } from "../config";
import { type DiffStat, diffStat, type GitFailed, publishedTree, type ReadOptions } from "../git";

export interface Change {
  /** What a remote already has of it. */
  from: string;
  /** The commit's. */
  tree: string;
  stat: DiffStat;
}

export type ChangeRead = ({ kind: "ok" } & Change) | GitFailed;

/**
 * The change that a push of `HEAD`, whose tree is `tree`, would publish. It isn't measured from the
 * quest's start tree: a quest may leave the branch it started on, pull what others merged, or follow
 * one whose work was never pushed.
 */
export async function unpublished(
  root: string,
  tree: string,
  options: ReadOptions = {}
): Promise<ChangeRead> {
  const base = await publishedTree(root, options);
  if (base.kind === "failed") return base;
  const from = base.tree;
  const read = await diffStat(root, from, tree, options);
  if (read.kind === "too-large") return { kind: "failed", reason: "the diffstat is too large" };
  return read.kind === "failed" ? read : { kind: "ok", from, tree, stat: read.stat };
}

/** Too small to be worth a review's time: within both limits. */
export const isSmall = (stat: DiffStat, { files, lines }: Config["small"]): boolean =>
  stat.files.length <= files && stat.totalAdded + stat.totalDeleted <= lines;
