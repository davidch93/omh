import { expect, test } from "bun:test";
import { chmod, mkdir, readdir, realpath, symlink } from "node:fs/promises";
import { join } from "node:path";
import { closeDir, type OmhDir, omhDir, privateDir } from "./paths";
import { run } from "./proc";
import { gitRepo, openBits, tempDir } from "./testing";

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

test("every directory privateDir makes is the user's alone, and one that is there keeps its mode", async () => {
  await using dir = await tempDir();
  const git = join(dir.path, ".git");
  await mkdir(git);
  await chmod(git, 0o755);

  await privateDir(join(git, "omh", "runs"));

  expect(await openBits(join(git, "omh", "runs"))).toBe(0);
  expect(await openBits(join(git, "omh"))).toBe(0);
  expect(await openBits(git)).toBe(0o055);
});

test("closeDir closes an open directory, and one that isn't there is no failure", async () => {
  await using dir = await tempDir();
  const open = join(dir.path, "open");
  await mkdir(open);
  await chmod(open, 0o755);

  await closeDir(open);
  await closeDir(join(dir.path, "missing"));

  expect(await openBits(open)).toBe(0);
  expect(await readdir(dir.path)).toEqual(["open"]);
});
