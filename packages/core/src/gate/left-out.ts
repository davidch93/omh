// What the commit being pushed lacks of the work tree (#58): the quest's own changes, such as a
// forgotten `git add`, apart from those that were there before it, such as the user's notes.
import { diffStat, type ReadOptions } from "../git";

/** Paths from the repo's root. A renamed file counts under both its paths. */
export interface LeftOut {
  /** Changed since the quest started, by the Conductor or by anyone else. */
  quest: string[];
  /** The same in the work tree as when the quest started. */
  earlier: string[];
}

export interface Trees {
  /** The work tree when the quest started. */
  start: string | undefined;
  /** The commit's. */
  head: string | undefined;
  work: string | undefined;
}

/** `undefined` when the commit has the work tree's content, a tree is missing or git fails. */
export async function readLeftOut(
  cwd: string,
  { start, head, work }: Trees,
  options: ReadOptions = {}
): Promise<LeftOut | undefined> {
  if (!start || !head || !work || head === work) return undefined;
  const [left, changed] = await Promise.all([
    pathsBetween(cwd, head, work, options),
    pathsBetween(cwd, start, work, options),
  ]);
  if (left === undefined || changed === undefined) return undefined;
  const byQuest = new Set(changed);
  return {
    quest: left.filter((path) => byQuest.has(path)),
    earlier: left.filter((path) => !byQuest.has(path)),
  };
}

async function pathsBetween(
  cwd: string,
  from: string,
  to: string,
  options: ReadOptions
): Promise<string[] | undefined> {
  const read = await diffStat(cwd, from, to, options);
  if (read.kind !== "ok") return undefined;
  return read.stat.files.flatMap((file) =>
    file.from === undefined ? [file.path] : [file.from, file.path]
  );
}
