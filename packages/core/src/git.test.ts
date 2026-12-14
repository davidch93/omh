import { expect, test } from "bun:test";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { baseRef, diff, diffStat, headTree, topLevel, treeHash } from "./git";
import { omhDir } from "./paths";
import { run } from "./proc";
import { type GitRepo, gitRepo, tempDir } from "./testing";

/** The result of a read that must succeed. */
function ok<T extends { kind: string }>(result: T): Extract<T, { kind: "ok" }> {
  if (result.kind !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { kind: "ok" }>;
}

async function write(root: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

async function commit(repo: GitRepo, files: Record<string, string | Uint8Array> = {}) {
  await write(repo.path, files);
  await repo.git("add", "-A");
  await repo.git("commit", "-q", "--allow-empty", "-m", "commit");
  return (await repo.git("rev-parse", "HEAD")).trim();
}

const FIRST = {
  ".gitignore": "*.log\n",
  "keep.txt": "a\nb\nc\n",
  "gone.txt": "x\n",
  "moved.txt": Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join(""),
  "image.bin": new Uint8Array([0, 1, 2]),
};

/** One of each change: modified, deleted, renamed, new, ignored and binary. */
async function changeEverything(root: string): Promise<void> {
  await write(root, {
    "keep.txt": "a\nB\nc\nd\n",
    "new.txt": "new\n",
    "debug.log": "ignored\n",
    "image.bin": new Uint8Array([3, 4]),
  });
  await rm(join(root, "gone.txt"));
  await mkdir(join(root, "sub"));
  await rename(join(root, "moved.txt"), join(root, "sub", "moved.txt"));
}

const indexOf = (repo: GitRepo) => readFile(join(repo.path, ".git", "index"));
const status = (repo: GitRepo) => repo.git("status", "--porcelain", "--untracked-files=all");

test("hashes the tree a commit of the whole work tree would record", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  await changeEverything(repo.path);

  const tree = ok(await treeHash(repo.path)).tree;

  expect((await repo.git("ls-tree", "-r", "--name-only", tree)).split("\n")).toEqual([
    ".gitignore",
    "image.bin",
    "keep.txt",
    "new.txt",
    "sub/moved.txt",
    "",
  ]);
  await commit(repo);
  expect(await headTree(repo.path)).toEqual({ kind: "ok", tree });
});

test("a clean tree hashes to HEAD's tree, also when HEAD tracks a file that is now ignored", async () => {
  await using repo = await gitRepo();
  await write(repo.path, FIRST);
  await write(repo.path, { "tracked.log": "kept\n" });
  await repo.git("add", "-A");
  await repo.git("add", "--force", "tracked.log");
  await commit(repo);

  const head = ok(await headTree(repo.path)).tree;

  expect(await treeHash(repo.path)).toEqual({ kind: "ok", tree: head });
});

test("an unchanged tree hashes the same each time, and a change of content changes it", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  await write(repo.path, { "new.txt": "one\n" });

  const before = ok(await treeHash(repo.path)).tree;
  const again = ok(await treeHash(repo.path)).tree;
  await write(repo.path, { "new.txt": "two\n" });
  const changed = ok(await treeHash(repo.path)).tree;
  await write(repo.path, { "new.txt": "one\n" });
  const restored = ok(await treeHash(repo.path)).tree;

  expect(again).toBe(before);
  expect(changed).not.toBe(before);
  expect(restored).toBe(before);
});

test("leaves the real index and git status as they were", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  await write(repo.path, { "keep.txt": "staged\n" });
  await repo.git("add", "keep.txt");
  await changeEverything(repo.path);
  const statusBefore = await status(repo);
  const indexBefore = await indexOf(repo);

  ok(await treeHash(repo.path));

  expect(await indexOf(repo)).toEqual(indexBefore);
  expect(await status(repo)).toBe(statusBefore);
  expect(await readdir(join(repo.path, ".git"))).not.toContain("index.lock");
});

test("sees a same-size edit made in the second the real index was written, as git status does", async () => {
  await using repo = await gitRepo();
  // As a git that compares whole seconds: `minimal` also skips ctime and inode, so the test can
  // set the times itself.
  await repo.git("config", "core.checkStat", "minimal");
  const second = new Date("2026-01-01T00:00:00Z");
  const file = join(repo.path, "keep.txt");
  await write(repo.path, { "keep.txt": "value = 1\n" });
  await utimes(file, second, second);
  await commit(repo);
  await utimes(join(repo.path, ".git", "index"), second, second);
  await write(repo.path, { "keep.txt": "value = 2\n" });
  await utimes(file, second, second);

  const tree = ok(await treeHash(repo.path)).tree;

  expect(await status(repo)).toBe(" M keep.txt\n");
  await commit(repo);
  expect(await headTree(repo.path)).toEqual({ kind: "ok", tree });
});

test("hashes a fresh repo with no index yet, and creates none", async () => {
  await using repo = await gitRepo();
  await write(repo.path, FIRST);

  const tree = ok(await treeHash(repo.path)).tree;

  expect(await readdir(join(repo.path, ".git"))).not.toContain("index");
  await commit(repo);
  expect(await headTree(repo.path)).toEqual({ kind: "ok", tree });
});

test("hashes the whole work tree from a directory inside it", async () => {
  await using repo = await gitRepo();
  await commit(repo, { "src/a.ts": "a\n" });
  await write(repo.path, { "top.txt": "outside src\n" });

  expect(await treeHash(join(repo.path, "src"))).toEqual(await treeHash(repo.path));
});

test("in a linked worktree, hashes that worktree and leaves the main one's index alone", async () => {
  await using repo = await gitRepo();
  await using elsewhere = await tempDir();
  await commit(repo, FIRST);
  const linked = join(elsewhere.path, "linked");
  await repo.git("worktree", "add", "-q", linked, "-b", "linked");
  const mainTree = ok(await headTree(repo.path)).tree;
  const mainIndex = await indexOf(repo);

  const clean = ok(await treeHash(linked)).tree;
  await write(linked, { "keep.txt": "changed in the linked worktree\n" });
  const changed = ok(await treeHash(linked)).tree;

  expect(clean).toBe(mainTree);
  expect(changed).not.toBe(mainTree);
  expect(await treeHash(repo.path)).toEqual({ kind: "ok", tree: mainTree });
  expect(await indexOf(repo)).toEqual(mainIndex);
  expect(await topLevel(linked)).toEqual({ kind: "ok", dir: await realpath(linked) });
});

test("with a split index, reads the shared index and writes no new one", async () => {
  await using repo = await gitRepo();
  await repo.git("config", "core.splitIndex", "true");
  await commit(repo, FIRST);
  const shared = async () =>
    (await readdir(join(repo.path, ".git"))).filter((name) => name.startsWith("sharedindex."));
  const before = await shared();
  const head = ok(await headTree(repo.path)).tree;

  const clean = await treeHash(repo.path);
  await changeEverything(repo.path);
  ok(await treeHash(repo.path));

  expect(before).toHaveLength(1);
  expect(clean).toEqual({ kind: "ok", tree: head });
  expect(await shared()).toEqual(before);
});

test("asks no file-system monitor, whose daemon would die with every hash", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  const asked = join(repo.path, ".git", "asked");
  const monitor = join(repo.path, ".git", "monitor");
  await writeFile(monitor, `#!/bin/sh\ntouch "${asked}"\nexit 1\n`, { mode: 0o755 });
  await repo.git("config", "core.fsmonitor", monitor);
  await changeEverything(repo.path);

  ok(await treeHash(repo.path));
  const afterHash = await readdir(join(repo.path, ".git"));
  await status(repo);

  expect(afterHash).not.toContain("asked");
  expect(await readdir(join(repo.path, ".git"))).toContain("asked");
});

/**
 * Runs `body` in a child that inherits `env`, the way OpenCode passes its environment on, and
 * returns what it returns. `body` sees `cwd` and the modules' exports.
 */
async function inChild(cwd: string, env: Record<string, string>, body: string): Promise<unknown> {
  const script = `
    const { diff, diffStat, treeHash } = await import(${JSON.stringify(join(import.meta.dir, "git.ts"))});
    const { omhDir } = await import(${JSON.stringify(join(import.meta.dir, "paths.ts"))});
    const cwd = ${JSON.stringify(cwd)};
    process.stdout.write(JSON.stringify(await (async () => { ${body} })()));
  `;
  const child = await run([process.execPath, "-e", script], { cwd, timeoutMs: 30_000, env });
  expect(child).toMatchObject({ exitCode: 0, stderr: "" });
  return JSON.parse(child.stdout);
}

test("an inherited GIT_DIR and GIT_INDEX_FILE never point a read at another repo", async () => {
  await using repo = await gitRepo();
  await using other = await gitRepo();
  await commit(repo, FIRST);
  await changeEverything(repo.path);
  await commit(other, { "other.txt": "other\n" });
  await write(other.path, { "other.txt": "dirty\n" });
  const head = ok(await headTree(repo.path)).tree;
  const tree = ok(await treeHash(repo.path)).tree;
  const expected = {
    tree,
    stat: await diffStat(repo.path, head, tree),
    dir: await omhDir(repo.path),
  };
  const otherStatus = await status(other);
  const otherIndex = await indexOf(other);

  const answer = await inChild(
    repo.path,
    { GIT_DIR: join(other.path, ".git"), GIT_INDEX_FILE: join(other.path, ".git", "index") },
    `const { tree } = await treeHash(cwd);
     return { tree, stat: await diffStat(cwd, ${JSON.stringify(head)}, tree), dir: await omhDir(cwd) };`
  );

  expect(answer).toEqual(expected);
  expect(await indexOf(other)).toEqual(otherIndex);
  expect(await status(other)).toBe(otherStatus);
});

test("config the environment sets still applies, as git passes it on to a submodule", async () => {
  await using repo = await gitRepo();
  await using elsewhere = await tempDir();
  await commit(repo, FIRST);
  const excludes = join(elsewhere.path, "ignore");
  await writeFile(excludes, "*.tmp\n");
  await write(repo.path, { "scratch.tmp": "left out by the config\n" });
  const head = ok(await headTree(repo.path));
  const forms = [
    { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.excludesFile", GIT_CONFIG_VALUE_0: excludes },
    { GIT_CONFIG_PARAMETERS: `'core.excludesfile'='${excludes}'` },
  ];

  const hashes: unknown[] = [];
  for (const env of forms) hashes.push(await inChild(repo.path, env, "return treeHash(cwd);"));

  expect(await treeHash(repo.path)).not.toEqual(head);
  expect(hashes).toEqual([head, head]);
});

test("settings the environment carries never change a diff", async () => {
  await using repo = await gitRepo();
  const lines = Array.from({ length: 9 }, (_, i) => `${i}\n`).join("");
  const before = await commit(repo, { "keep.txt": lines });
  await write(repo.path, { "keep.txt": lines.replace("4\n", "changed\n") });
  const after = ok(await treeHash(repo.path)).tree;
  const options = { paths: ["keep.txt"], context: 1 };
  const expected = ok(await diff(repo.path, before, after, options));
  const call = `diff(cwd, "${before}", "${after}", ${JSON.stringify(options)})`;
  const settings = [
    { GIT_DIFF_OPTS: "--unified=0" },
    { GIT_GLOB_PATHSPECS: "1" },
    { GIT_ICASE_PATHSPECS: "1" },
  ];

  const answers: unknown[] = [];
  for (const env of settings) answers.push(await inChild(repo.path, env, `return ${call};`));

  expect(expected.text).toContain("@@ -4,3 +4,3 @@");
  expect(answers).toEqual([expected, expected, expected]);
});

test("before the first commit there is no head, and outside a repo git's reason comes back", async () => {
  await using repo = await gitRepo();
  await using outside = await tempDir();
  // Compared with what git says here, since git words it in the user's locale.
  const said = await run(["git", "rev-parse", "HEAD"], { cwd: outside.path, timeoutMs: 10_000 });

  expect(await headTree(repo.path)).toEqual({ kind: "no-head" });
  expect(await headTree(outside.path)).toEqual({ kind: "failed", reason: said.stderr.trim() });
  expect(await baseRef(outside.path)).toEqual({ kind: "failed", reason: said.stderr.trim() });
});

test("once the signal aborts, every read fails rather than fall back", async () => {
  await using repo = await gitRepo();
  const head = await commit(repo, FIRST);
  const signal = AbortSignal.abort();

  const reads = await Promise.all([
    treeHash(repo.path, { signal }),
    headTree(repo.path, { signal }),
    topLevel(repo.path, { signal }),
    baseRef(repo.path, { signal }),
    baseRef(repo.path, { base: head, signal }),
    diffStat(repo.path, head, head, { signal }),
    diff(repo.path, head, head, { signal }),
  ]);

  expect(new Set(reads.map((read) => read.kind))).toEqual(new Set(["failed"]));
});

test("the top level is the work tree's root from any directory in it, resolved through links", async () => {
  await using repo = await gitRepo();
  await mkdir(join(repo.path, "deep", "er"), { recursive: true });
  // The temp dir is a link on macOS (`/var` → `/private/var`), so this path is not the real one.
  const viaLink = `${repo.path}-link`;
  await symlink(repo.path, viaLink);

  try {
    expect(await topLevel(join(viaLink, "deep", "er"))).toEqual({
      kind: "ok",
      dir: await realpath(repo.path),
    });
  } finally {
    await rm(viaLink);
  }
});

test("diffStat lists each changed file with its lines, and a binary file with none", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  const before = ok(await treeHash(repo.path)).tree;
  await changeEverything(repo.path);
  const after = ok(await treeHash(repo.path)).tree;

  expect(await diffStat(repo.path, before, after)).toEqual({
    kind: "ok",
    stat: {
      files: [
        { path: "gone.txt", status: "deleted", added: 0, deleted: 1 },
        { path: "image.bin", status: "modified", added: 0, deleted: 0 },
        { path: "keep.txt", status: "modified", added: 2, deleted: 1 },
        { path: "new.txt", status: "added", added: 1, deleted: 0 },
        { path: "sub/moved.txt", from: "moved.txt", status: "renamed", added: 0, deleted: 0 },
      ],
      totalAdded: 3,
      totalDeleted: 2,
    },
  });
  expect(await diffStat(repo.path, after, after)).toEqual({
    kind: "ok",
    stat: { files: [], totalAdded: 0, totalDeleted: 0 },
  });
});

test("diffStat keeps unusual paths whole", async () => {
  await using repo = await gitRepo();
  const before = await commit(repo, { "plain.txt": "x\n" });
  await write(repo.path, { "tab\there.txt": "1\n", "café.txt": "2\n", "with space.txt": "3\n" });
  await rename(join(repo.path, "plain.txt"), join(repo.path, "new\nline.txt"));
  const after = ok(await treeHash(repo.path)).tree;

  const { files } = ok(await diffStat(repo.path, before, after)).stat;

  expect(files.map(({ path, from }) => ({ path, from }))).toEqual([
    { path: "café.txt", from: undefined },
    { path: "new\nline.txt", from: "plain.txt" },
    { path: "tab\there.txt", from: undefined },
    { path: "with space.txt", from: undefined },
  ]);
});

test("a ref git does not know is a failure with git's reason", async () => {
  await using repo = await gitRepo();
  const head = await commit(repo, FIRST);

  expect(await diffStat(repo.path, "no-such-ref", head)).toEqual({
    kind: "failed",
    reason: expect.stringContaining("no-such-ref"),
  });
});

test("diff is git's default unified format, whatever the user's diff settings", async () => {
  await using repo = await gitRepo();
  const settings = {
    "color.ui": "always",
    "diff.noprefix": "true",
    "diff.mnemonicPrefix": "true",
    "diff.external": "false",
    "core.quotePath": "true",
  };
  for (const [key, value] of Object.entries(settings)) await repo.git("config", key, value);
  const before = await commit(repo, FIRST);
  await write(repo.path, { "keep.txt": "a\nB\nc\nd\n", "café.txt": "é\n" });
  const after = ok(await treeHash(repo.path)).tree;

  const { text } = ok(await diff(repo.path, before, after));

  expect(text.split("\n").filter((line) => !line.startsWith("index "))).toEqual([
    "diff --git a/café.txt b/café.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/café.txt",
    "@@ -0,0 +1 @@",
    "+é",
    "diff --git a/keep.txt b/keep.txt",
    "--- a/keep.txt",
    "+++ b/keep.txt",
    "@@ -1,3 +1,4 @@",
    " a",
    "-b",
    "+B",
    " c",
    "+d",
    "",
  ]);
});

test("diff limits to the paths given, each as written, and to the context asked for", async () => {
  await using repo = await gitRepo();
  const lines = (changed: number) =>
    Array.from({ length: 9 }, (_, i) => (i === changed ? "changed\n" : `${i}\n`)).join("");
  const before = await commit(repo, { "app/[id].ts": lines(-1), "app/i.ts": lines(-1) });
  await write(repo.path, { "app/[id].ts": lines(4), "app/i.ts": lines(4) });
  const after = ok(await treeHash(repo.path)).tree;

  const { text } = ok(await diff(repo.path, before, after, { paths: ["app/[id].ts"], context: 0 }));

  expect(text.split("\n").filter((line) => !line.startsWith("index "))).toEqual([
    "diff --git a/app/[id].ts b/app/[id].ts",
    "--- a/app/[id].ts",
    "+++ b/app/[id].ts",
    "@@ -5 +5 @@",
    "-4",
    "+changed",
    "",
  ]);
  expect(await diff(repo.path, before, after, { paths: [] })).toEqual({ kind: "ok", text: "" });
});

test("a diff longer than the output cap is too large, never cut", async () => {
  await using repo = await gitRepo();
  const before = await commit(repo, { "keep.txt": "a\n" });
  await write(repo.path, { "huge.txt": "x".repeat(99).concat("\n").repeat(50_000) });
  const after = ok(await treeHash(repo.path)).tree;

  expect(await diff(repo.path, before, after)).toEqual({ kind: "too-large" });
});

test("with no remote, the base is HEAD", async () => {
  await using repo = await gitRepo();
  await commit(repo, FIRST);
  const head = await commit(repo, { "keep.txt": "second\n" });

  expect(await baseRef(repo.path)).toEqual({ kind: "ok", ref: head });
});

test("before the first commit, the base is the empty tree, so every file is added", async () => {
  await using repo = await gitRepo();
  await write(repo.path, { "a.txt": "a\n", "b.txt": "b\n" });

  const { ref } = ok(await baseRef(repo.path));
  const { stat } = ok(await diffStat(repo.path, ref, ok(await treeHash(repo.path)).tree));

  expect(stat.files.map((file) => [file.path, file.status])).toEqual([
    ["a.txt", "added"],
    ["b.txt", "added"],
  ]);
});

/**
 * `fork` is HEAD's parent. HEAD has one commit of its own, and `ahead` is a commit on top of `fork`
 * that HEAD lacks, as a default branch that moved on would be.
 */
async function forked(repo: GitRepo): Promise<{ fork: string; ahead: string }> {
  const fork = await commit(repo, FIRST);
  const tree = (await repo.git("rev-parse", "HEAD^{tree}")).trim();
  const ahead = (await repo.git("commit-tree", tree, "-p", fork, "-m", "upstream")).trim();
  await commit(repo, { "keep.txt": "local work\n" });
  return { fork, ahead };
}

test("the base is where HEAD forked from the remote's default branch, whatever its name", async () => {
  await using repo = await gitRepo();
  const { fork, ahead } = await forked(repo);
  await repo.git("update-ref", "refs/remotes/origin/trunk", ahead);
  await repo.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");

  expect(await baseRef(repo.path)).toEqual({ kind: "ok", ref: fork });
});

test("with no remote HEAD, the base forks from origin/main, else origin/master", async () => {
  await using repo = await gitRepo();
  const { fork, ahead } = await forked(repo);
  const head = (await repo.git("rev-parse", "HEAD")).trim();
  await repo.git("update-ref", "refs/remotes/origin/master", ahead);
  const fromMaster = await baseRef(repo.path);
  await repo.git("update-ref", "refs/remotes/origin/main", head);
  const fromMain = await baseRef(repo.path);

  expect(fromMaster).toEqual({ kind: "ok", ref: fork });
  expect(fromMain).toEqual({ kind: "ok", ref: head });
});

test("a configured base counts from where HEAD forked from it, and an unknown one stays as given", async () => {
  await using repo = await gitRepo();
  const { fork, ahead } = await forked(repo);
  await repo.git("update-ref", "refs/remotes/origin/develop", ahead);
  await repo.git("update-ref", "refs/remotes/origin/main", ahead);

  expect(await baseRef(repo.path, { base: "origin/develop" })).toEqual({ kind: "ok", ref: fork });
  expect(await baseRef(repo.path, { base: "no-such-base" })).toEqual({
    kind: "ok",
    ref: "no-such-base",
  });
});
