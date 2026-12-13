import { expect, test } from "bun:test";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { type OmhDir, omhDir } from "./paths";
import { run } from "./proc";
import { tempDir } from "./testing";

async function git(cwd: string, ...args: string[]): Promise<void> {
  const result = await run(["git", ...args], { cwd, timeoutMs: 10_000 });
  expect(result.exitCode).toBe(0);
}

/** A repo with one commit, so a linked worktree can check it out. */
async function repo(dir: string): Promise<string> {
  const main = join(dir, "main");
  await mkdir(main);
  await git(main, "init", "-q");
  const identity = ["-c", "user.name=OMH", "-c", "user.email=omh@example.com"];
  await git(
    main,
    ...identity,
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init"
  );
  return main;
}

test("every worktree of a repo, and every directory in one, shares one directory", async () => {
  await using dir = await tempDir();
  const main = await repo(dir.path);
  const linked = join(dir.path, "linked");
  await git(main, "worktree", "add", "-q", linked, "-b", "linked");
  await mkdir(join(main, "src"));
  await mkdir(join(linked, "src"));
  const expected: OmhDir = { kind: "ok", dir: join(await realpath(join(main, ".git")), "omh") };

  expect(await omhDir(main)).toEqual(expected);
  expect(await omhDir(join(main, "src"))).toEqual(expected);
  expect(await omhDir(linked)).toEqual(expected);
  expect(await omhDir(join(linked, "src"))).toEqual(expected);
});

test("a path git answers relative to the directory resolves against it, through links", async () => {
  await using dir = await tempDir();
  const main = await repo(dir.path);
  await mkdir(join(main, "deep", "er"), { recursive: true });
  // The temp dir is a link on macOS (`/var` → `/private/var`), so this path is not the real one.
  const linkedPath = join(dir.path, "via-link");
  await symlink(main, linkedPath);

  const result = await omhDir(join(linkedPath, "deep", "er"));

  expect(result).toEqual({ kind: "ok", dir: join(await realpath(join(main, ".git")), "omh") });
});

test("outside a repo there is no directory, and git's reason comes back", async () => {
  await using dir = await tempDir();
  // Compared with what git says here, since git words it in the user's locale.
  const said = await run(["git", "rev-parse", "--git-dir"], { cwd: dir.path, timeoutMs: 10_000 });
  expect(said.exitCode).not.toBe(0);

  expect(await omhDir(dir.path)).toEqual({ kind: "no-repo", reason: said.stderr.trim() });
});
