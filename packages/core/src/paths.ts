// Finds OMH's own directory for a repo.
import { join } from "node:path";
import { commonDir, type ReadOptions } from "./git";

export type OmhDir = { kind: "ok"; dir: string } | { kind: "no-repo"; reason: string };

/**
 * Where OMH keeps its files for the repo holding `cwd`: `<git-common-dir>/omh`. Every worktree of
 * the repo shares it, and no diff, tree hash or commit sees it. The directory may not exist yet.
 */
export async function omhDir(cwd: string, options: ReadOptions = {}): Promise<OmhDir> {
  const common = await commonDir(cwd, options);
  return common.kind === "ok"
    ? { kind: "ok", dir: join(common.dir, "omh") }
    : { kind: "no-repo", reason: common.reason };
}
