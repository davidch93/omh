import { expect, test } from "bun:test";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { type OmhDir, omhDir } from "./paths";
import { run } from "./proc";
import { gitRepo, tempDir } from "./testing";

test("every worktree of a repo, and every directory in one, shares one directory", async () => {
  await using repo = await gitRepo();
  await using elsewhere = await tempDir();
  await repo.git("commit", "-q", "--allow-empty", "-m", "init");
  const linked = join(elsewhere.path, "linked");
  await repo.git("worktree", "add", "-q", linked, "-b", "linked");
  await mkdir(join(repo.path, "src"));
  await mkdir(join(linked, "src"));
  const expected: OmhDir = {
    kind: "ok",
    dir: join(await realpath(join(repo.path, ".git")), "omh"),
  };

  expect(await omhDir(repo.path)).toEqual(expected);
  expect(await omhDir(join(repo.path, "src"))).toEqual(expected);
  expect(await omhDir(linked)).toEqual(expected);
  expect(await omhDir(join(linked, "src"))).toEqual(expected);
});

test("a path git answers relative to the directory resolves against it, through links", async () => {
  await using repo = await gitRepo();
  await using elsewhere = await tempDir();
  await mkdir(join(repo.path, "deep", "er"), { recursive: true });
  // The temp dir is a link on macOS (`/var` → `/private/var`), so this path is not the real one.
  const viaLink = join(elsewhere.path, "via-link");
  await symlink(repo.path, viaLink);

  const result = await omhDir(join(viaLink, "deep", "er"));

  expect(result).toEqual({ kind: "ok", dir: join(await realpath(join(repo.path, ".git")), "omh") });
});

test("outside a repo there is no directory, and git's reason comes back", async () => {
  await using dir = await tempDir();
  // Compared with what git says here, since git words it in the user's locale.
  const said = await run(["git", "rev-parse", "--git-dir"], { cwd: dir.path, timeoutMs: 10_000 });
  expect(said.exitCode).not.toBe(0);

  expect(await omhDir(dir.path)).toEqual({ kind: "no-repo", reason: said.stderr.trim() });
});
