// The change a review reads: what a commit's tree holds that the quest's start tree did not.
import type { Config } from "../config";
import {
  type DiffStat,
  diffStat,
  type GitFailed,
  pathsOf,
  type ReadOptions,
  type TooLarge,
} from "../git";

export interface ChangeOptions extends ReadOptions {
  /**
   * The files that were uncommitted before the quest, and that the commit leaves out. The start tree
   * holds them and the commit does not, so the diff would show the user's own work as undone.
   */
  leaveOut?: readonly string[] | undefined;
}

export async function changeStat(
  root: string,
  from: string,
  to: string,
  { leaveOut = [], signal }: ChangeOptions = {}
): Promise<{ kind: "ok"; stat: DiffStat } | GitFailed | TooLarge> {
  const read = await diffStat(root, from, to, { signal });
  if (read.kind !== "ok") return read;
  const apart = new Set(leaveOut);
  const all = read.stat.files.flatMap(pathsOf);
  const paths = all.filter((path) => !apart.has(path));
  // Read again rather than filtered: git may have paired a file left out with one that is new.
  return paths.length === all.length ? read : diffStat(root, from, to, { paths, signal });
}

/** Too small to be worth a review's time: within both limits. */
export const isSmall = (stat: DiffStat, { files, lines }: Config["small"]): boolean =>
  stat.files.length <= files && stat.totalAdded + stat.totalDeleted <= lines;
