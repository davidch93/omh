import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { run } from "./proc";

/** git answers in milliseconds. The bound only keeps a hung git from holding the plugin's start. */
const GIT_TIMEOUT_MS = 10_000;

export type OmhDir = { kind: "ok"; dir: string } | { kind: "no-repo"; reason: string };

/**
 * Where OMH keeps its files for the repo holding `cwd`: `<git-common-dir>/omh`. Every worktree of
 * the repo shares it, and no diff, tree hash or commit sees it. The directory may not exist yet.
 */
export async function omhDir(cwd: string): Promise<OmhDir> {
  // No `--path-format=absolute`: a git before 2.31 echoes an option it does not know and exits 0,
  // so the answer would be two lines, read as one relative path.
  const result = await run(["git", "rev-parse", "--git-common-dir"], {
    cwd,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  const common = result.stdout.trim();
  if (result.exitCode !== 0 || common === "") {
    const reason = result.timedOut ? "git rev-parse timed out" : result.stderr.trim();
    return { kind: "no-repo", reason: reason || `git rev-parse exited ${result.exitCode}` };
  }
  try {
    // Inside the main worktree git answers relative to `cwd`. Resolved through links, so every
    // worktree names the directory with the same string.
    return { kind: "ok", dir: join(await realpath(resolve(cwd, common)), "omh") };
  } catch (failure) {
    return {
      kind: "no-repo",
      reason: failure instanceof Error ? failure.message : String(failure),
    };
  }
}
