// Real directories and git repos for a test, each gone when its `await using` binding ends.
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeHash } from "../git";
import { run } from "../proc";

/** A new empty directory, removed with its contents when its `await using` binding ends. */
export async function tempDir(): Promise<AsyncDisposable & { path: string }> {
  const path = await mkdtemp(join(tmpdir(), "omh-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

/** The hash of the work tree in `dir`. Throws if git can't hash it. */
export async function treeOf(dir: string): Promise<string> {
  const hashed = await treeHash(dir);
  if (hashed.kind === "failed") throw new Error(hashed.reason);
  return hashed.tree;
}

/** What the mode of `path` lets the group and other accounts do: 0 is nothing, under any umask. */
export async function openBits(path: string): Promise<number> {
  return (await stat(path)).mode & 0o077;
}

export interface GitRepo extends AsyncDisposable {
  path: string;
  /** Runs git in the repo with an author set and commit signing off. Throws on a non-zero exit. */
  git: (...args: string[]) => Promise<string>;
}

/** A new empty git repo, removed with its contents when its `await using` binding ends. */
export async function gitRepo(): Promise<GitRepo> {
  const dir = await tempDir();
  const git = gitIn(dir.path);
  try {
    await git("init", "-q");
  } catch (failure) {
    await dir[Symbol.asyncDispose]();
    throw failure;
  }
  return { path: dir.path, git, [Symbol.asyncDispose]: dir[Symbol.asyncDispose] };
}

/**
 * A new worktree of `repo`, which must have a commit, removed when its `await using` binding ends. It
 * is on a new branch at `HEAD`, unless `args` for `git worktree add` say otherwise. Its path is
 * resolved through links, as OMH names one.
 */
export async function linkedWorktree(repo: GitRepo, ...args: string[]): Promise<GitRepo> {
  const dir = await tempDir();
  const path = await realpath(dir.path);
  try {
    await repo.git("worktree", "add", "-q", path, ...args);
  } catch (failure) {
    await dir[Symbol.asyncDispose]();
    throw failure;
  }
  return {
    path,
    git: gitIn(path),
    [Symbol.asyncDispose]: async () => {
      await repo.git("worktree", "remove", "--force", path);
    },
  };
}

function gitIn(cwd: string): GitRepo["git"] {
  const identity = ["-c", "user.name=OMH", "-c", "user.email=omh@example.com"];
  return async (...args) => {
    const argv = ["git", ...identity, "-c", "commit.gpgsign=false", ...args];
    const result = await run(argv, { cwd, timeoutMs: 10_000 });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout;
  };
}
