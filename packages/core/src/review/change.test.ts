import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DiffStat } from "../git";
import { configOf, gitRepo } from "../testing";
import { isSmall, unpublished } from "./change";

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

/** A repo whose `main` a remote has, with `a.ts` in it. */
async function cloned() {
  const repo = await gitRepo();
  const commit = async (...files: string[]) => {
    for (const file of files) await writeFile(join(repo.path, file), `${file}\n`);
    await repo.git("add", "--", ...files);
    await repo.git("commit", "-qm", files.join(" "));
  };
  /** As a push or a fetch leaves it. */
  const publish = (branch: string) =>
    repo.git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  const stat = async () => {
    const tree = (await repo.git("rev-parse", "HEAD^{tree}")).trim();
    const change = await unpublished(repo.path, tree);
    if (change.kind === "failed") throw new Error(change.reason);
    return change.stat;
  };
  const read = async () => (await stat()).files.map(({ path, status }) => `${status} ${path}`);
  const lines = async () => {
    const { totalAdded, totalDeleted } = await stat();
    return totalAdded + totalDeleted;
  };
  await commit("a.ts");
  await repo.git("branch", "-M", "main");
  await publish("main");
  return { ...repo, commit, publish, read, lines };
}

test("a change is every commit that no remote has, with no uncommitted file", async () => {
  await using repo = await cloned();
  await repo.git("switch", "-qc", "feat");
  await repo.commit("b.ts");
  await repo.commit("c.ts");
  await writeFile(join(repo.path, "notes.md"), "mine\n");

  expect(await repo.read()).toEqual(["added b.ts", "added c.ts"]);
  await repo.publish("feat");
  expect(await repo.read()).toEqual([]);
  await repo.commit("d.ts");
  expect(await repo.read()).toEqual(["added d.ts"]);
});

test("what others merged is no part of it, pulled before the work or merged into it", async () => {
  await using repo = await cloned();
  await repo.git("switch", "-qc", "feat");
  await repo.commit("b.ts");
  await repo.git("switch", "-q", "main");
  await repo.commit("theirs.ts");
  await repo.publish("main");
  await repo.git("switch", "-q", "feat");

  await repo.git("merge", "-q", "--no-edit", "main");
  expect(await repo.read()).toEqual(["added b.ts"]);
  await repo.commit("c.ts");
  expect(await repo.read()).toEqual(["added b.ts", "added c.ts"]);
});

test("after a merge of two published branches, it is what neither of them has", async () => {
  await using repo = await cloned();
  const edit = async (file: string, text: string) => {
    await writeFile(join(repo.path, file), text);
    await repo.git("add", "--", file);
    await repo.git("commit", "-qm", file);
  };
  await edit("both.ts", "1\n2\n3\n4\n5\n");
  await repo.git("switch", "-qc", "feat");
  await repo.commit("b.ts");
  await edit("both.ts", "one\n2\n3\n4\n5\n");
  await repo.publish("feat");
  await repo.git("switch", "-q", "main");
  await repo.commit("theirs.ts");
  await edit("both.ts", "1\n2\n3\n4\nfive\n");
  await repo.publish("main");
  await repo.git("switch", "-q", "feat");
  await repo.git("merge", "-q", "--no-edit", "main");
  await repo.commit("c.ts");

  expect(await repo.read()).toEqual(["modified both.ts", "added c.ts"]);
  expect(await repo.lines()).toBe(3);
});

test("in a repo no remote has anything of, it is the whole commit", async () => {
  await using repo = await cloned();
  await repo.git("update-ref", "-d", "refs/remotes/origin/main");
  await repo.commit("b.ts");

  expect(await repo.read()).toEqual(["added a.ts", "added b.ts"]);
});

test("a tree git does not know is a failure with git's reason", async () => {
  await using repo = await cloned();

  expect(await unpublished(repo.path, "0".repeat(40))).toEqual({
    kind: "failed",
    reason: expect.any(String),
  });
});
