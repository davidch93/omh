import { expect, test } from "bun:test";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../git";
import { type GitRepo, gitRepo } from "../testing";
import { readLeftOut } from "./left-out";

const write = (repo: GitRepo, file: string, text: string) => writeFile(join(repo.path, file), text);

async function workTree(repo: GitRepo): Promise<string> {
  const hashed = await treeHash(repo.path);
  if (hashed.kind === "failed") throw new Error(hashed.reason);
  return hashed.tree;
}

/** Commits `files`, all of the work tree when left out, and resolves to the commit's tree. */
async function commit(repo: GitRepo, ...files: string[]): Promise<string> {
  await repo.git("add", "--all", ...files);
  await repo.git("commit", "-qm", "work");
  return (await repo.git("rev-parse", "HEAD^{tree}")).trim();
}

test("parts what the quest changed from what was there before it", async () => {
  await using repo = await gitRepo();
  for (const file of ["config.json", "gone.ts", "kept.ts"]) await write(repo, file, `${file}\n`);
  await commit(repo);
  await write(repo, "config.json", "the user's\n");
  await write(repo, "notes.md", "the user's\n");
  const start = await workTree(repo);
  await write(repo, "committed.ts", "1\n");
  await write(repo, "kept.ts", "changed\n");
  await write(repo, "new.ts", "2\n");
  await rm(join(repo.path, "gone.ts"));
  const head = await commit(repo, "committed.ts");

  expect(await readLeftOut(repo.path, { start, head, work: await workTree(repo) })).toEqual({
    quest: ["gone.ts", "kept.ts", "new.ts"],
    earlier: ["config.json", "notes.md"],
  });
});

test("a file the quest renamed counts under both its paths", async () => {
  await using repo = await gitRepo();
  await write(repo, "old.ts", "export const a = 1;\n");
  const head = await commit(repo);
  const start = await workTree(repo);
  await rename(join(repo.path, "old.ts"), join(repo.path, "new.ts"));

  expect(await readLeftOut(repo.path, { start, head, work: await workTree(repo) })).toEqual({
    quest: ["old.ts", "new.ts"],
    earlier: [],
  });
});

test("a file the quest deleted is its own, though git pairs it with the user's copy", async () => {
  await using repo = await gitRepo();
  await write(repo, "a.ts", "export const a = 1;\n");
  const head = await commit(repo);
  await write(repo, "a-copy.ts", "export const a = 1;\n");
  const start = await workTree(repo);
  await rm(join(repo.path, "a.ts"));

  expect(await readLeftOut(repo.path, { start, head, work: await workTree(repo) })).toEqual({
    quest: ["a.ts"],
    earlier: ["a-copy.ts"],
  });
});

test("says nothing when the trees match, one is missing or git cannot read either side", async () => {
  await using repo = await gitRepo();
  await mkdir(join(repo.path, "sub"));
  await write(repo, "sub/a.ts", "1\n");
  const head = await commit(repo);
  await write(repo, "notes.md", "the user's\n");
  const work = await workTree(repo);
  const lost = "0123456789012345678901234567890123456789";

  for (const trees of [
    { start: head, head, work: head },
    { start: undefined, head, work },
    { start: work, head: undefined, work },
    { start: work, head, work: undefined },
    { start: lost, head, work },
    { start: work, head: lost, work },
  ]) {
    expect(await readLeftOut(repo.path, trees)).toBeUndefined();
  }
  const aborted = { signal: AbortSignal.abort() };
  expect(await readLeftOut(repo.path, { start: work, head, work }, aborted)).toBeUndefined();
});
