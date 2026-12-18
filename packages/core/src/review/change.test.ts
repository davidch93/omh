import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type DiffStat, treeHash } from "../git";
import { configOf, gitRepo } from "../testing";
import { changeStat, isSmall } from "./change";

const change = (files: number, totalAdded: number, totalDeleted: number): DiffStat => ({
  files: Array.from({ length: files }, (_, i) => ({
    path: `${i}.ts`,
    status: "modified",
    added: 0,
    deleted: 0,
  })),
  totalAdded,
  totalDeleted,
});

test("a change is small up to 3 files and 100 lines, the added and the deleted ones together", () => {
  const { small } = configOf();

  expect(isSmall(change(3, 60, 40), small)).toBe(true);
  expect(isSmall(change(4, 0, 0), small)).toBe(false);
  expect(isSmall(change(1, 60, 41), small)).toBe(false);
});

test("a file left out is in no rename, so a new file that resembles it shows as added", async () => {
  await using repo = await gitRepo();
  const hash = async () => {
    const hashed = await treeHash(repo.path);
    return hashed.kind === "ok" ? hashed.tree : "";
  };
  const text = "one\ntwo\nthree\nfour\n";
  await writeFile(join(repo.path, "notes.md"), text);
  const from = await hash();
  await writeFile(join(repo.path, "guide.md"), text);
  await repo.git("rm", "-q", "--ignore-unmatch", "notes.md");
  await repo.git("clean", "-fq", "notes.md");
  const to = await hash();

  const whole = await changeStat(repo.path, from, to);
  const apart = await changeStat(repo.path, from, to, { leaveOut: ["notes.md"] });

  expect(whole).toMatchObject({ stat: { files: [{ from: "notes.md", path: "guide.md" }] } });
  expect(apart).toMatchObject({
    stat: { files: [{ path: "guide.md", status: "added", added: 4 }], totalAdded: 4 },
  });
});

test("a change of nothing but files left out is empty", async () => {
  await using repo = await gitRepo();
  await writeFile(join(repo.path, "notes.md"), "mine\n");
  const hashed = await treeHash(repo.path);
  const from = hashed.kind === "ok" ? hashed.tree : "";
  const empty = (await repo.git("hash-object", "-t", "tree", "-w", "/dev/null")).trim();

  expect(await changeStat(repo.path, from, empty, { leaveOut: ["notes.md"] })).toEqual({
    kind: "ok",
    stat: { files: [], totalAdded: 0, totalDeleted: 0 },
  });
});
