import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../src/git";
import { run } from "../src/proc";
import { criticMessage } from "../src/review/brief";
import { changeBetween } from "../src/review/change";
import { gitRepo, questState, tempDir } from "../src/testing";

const ROOT = join(import.meta.dir, "..", "..", "..");

test("critic-brief prints the message a push would send for the same state, and the schema", async () => {
  await using repo = await gitRepo();
  await using dir = await tempDir();
  await writeFile(join(repo.path, "a.txt"), "one\n");
  await repo.git("add", "-A");
  await repo.git("commit", "-q", "-m", "one");
  const startTree = (await repo.git("rev-parse", "HEAD^{tree}")).trim();
  // Uncommitted and untracked work is part of the change.
  await writeFile(join(repo.path, "a.txt"), "two\n");
  await writeFile(join(repo.path, "b.txt"), "new\n");
  const ask = 'Say "two",\nand add `b.txt`.\n';
  const askFile = join(dir.path, "ask.md");
  await writeFile(askFile, ask);

  const argv = [process.execPath, "run", "critic-brief", repo.path, "HEAD", askFile];
  const printed = await run(argv, { cwd: ROOT, timeoutMs: 30_000 });
  const hashed = await treeHash(repo.path);
  if (hashed.kind !== "ok") throw new Error(hashed.reason);
  const { tree } = hashed;
  const receipt = { command: "check", exit: 0, tree, tail: "", ms: 0, at: 0, by: "omh" } as const;
  const state = questState({ ask, startTree, receipts: [receipt] });
  const change = await changeBetween(repo.path, startTree, tree);
  if (change.kind !== "ok") throw new Error(change.reason);
  const expected = await criticMessage(repo.path, state, change);

  expect(printed.exitCode).toBe(0);
  const { message, schema } = JSON.parse(printed.stdout);
  expect(expected).toEqual({ kind: "ok", text: message });
  expect(message).toContain("+++ b/b.txt");
  expect(schema.properties.defects.maxItems).toBe(20);
  expect(schema.properties.defects.items.properties.why.maxLength).toBe(400);
});
