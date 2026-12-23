import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { commonDir } from "./git";

export type OmhDir = { kind: "ok"; dir: string } | { kind: "no-repo"; reason: string };

/**
 * Where OMH keeps its files for the repo holding `cwd`: `<git-common-dir>/omh`. Every worktree of
 * the repo shares it, and no diff, tree hash or commit sees it. The directory may not exist yet.
 */
export async function omhDir(cwd: string): Promise<OmhDir> {
  const common = await commonDir(cwd);
  return common.kind === "ok"
    ? { kind: "ok", dir: join(common.dir, "omh") }
    : { kind: "no-repo", reason: common.reason };
}

/** The user's account alone: another can open nothing in a directory it can't enter. */
const PRIVATE = 0o700;

/** Makes `dir`, and each parent it lacks, private. A directory that is there keeps its mode. */
export async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: PRIVATE });
}

/**
 * Makes a directory private that an earlier version left open. Never throws: there may be none yet,
 * and a file system without modes refuses.
 */
export async function closeDir(dir: string): Promise<void> {
  await chmod(dir, PRIVATE).catch(() => undefined);
}
