import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PROMPTS } from "@omh/assets";
import { treeHash } from "../git";
import { READ_ONLY_SHELL, withShell } from "../readonly";
import { type GitRepo, gitRepo, questState } from "../testing";
import { criticMessage } from "./brief";

/** The Critic's message for the change `edit` makes to a repo that holds `before`. */
async function briefOf(before: Record<string, string>, edit: Record<string, string>) {
  await using repo = await gitRepo();
  const startTree = await commit(repo, before);
  const tree = await commit(repo, edit);
  const message = await criticMessage(repo.path, questState({ startTree }), tree);
  if (message.kind !== "ok") throw new Error(message.reason);
  return { text: message.text, startTree };
}

async function commit(repo: GitRepo, files: Record<string, string>): Promise<string> {
  for (const [path, text] of Object.entries(files)) await writeFile(join(repo.path, path), text);
  const hashed = await treeHash(repo.path);
  if (hashed.kind !== "ok") throw new Error(hashed.reason);
  return hashed.tree;
}

test("the message starts with the prompt, its shell filled, and the checklist follows", async () => {
  const { text } = await briefOf({ "a.ts": "1\n" }, { "a.ts": "2\n" });

  expect(text).toStartWith(`${withShell(PROMPTS.critic).trimEnd()}\n\n# Review the change`);
  for (const command of READ_ONLY_SHELL.allow) expect(text).toContain(`\`${command}\``);
  expect(text).not.toContain("{{");
});

test("the Critic's prompt stays under 80 lines", () => {
  expect(PROMPTS.critic.trimEnd().split("\n").length).toBeLessThan(80);
});

test("a regenerated lockfile shows in the diffstat only, beside the diff of the fix", async () => {
  const lock = (version: number) => `{ "version": ${version} }\n`;
  const { text } = await briefOf(
    { "sum.ts": "a\nb\n", "package-lock.json": lock(1) },
    { "sum.ts": "a\nc\n", "package-lock.json": lock(2) }
  );

  expect(text).toContain("- modified package-lock.json (+1 -1)");
  expect(text).toContain("diff --git a/sum.ts b/sum.ts");
  expect(text).toContain("\n-b\n+c\n</diff>");
  expect(text).not.toContain('"version"');
  expect(text).not.toContain("diff --git a/package-lock.json");
});

test("a diff over 60 KB is left out, with how to read it", async () => {
  const { text, startTree } = await briefOf({}, { "big.txt": `${"x".repeat(80)}\n`.repeat(800) });

  expect(text).not.toContain("<diff>");
  expect(text).toContain("- added big.txt (+800 -0)");
  expect(text).toContain(`git diff ${startTree} -- <path>`);
});

test("a renamed file shows as a rename in the diff, not as added in full", async () => {
  await using repo = await gitRepo();
  const startTree = await commit(repo, { "old.ts": "a\nb\nc\n" });
  await repo.git("add", "-A");
  await repo.git("mv", "old.ts", "new.ts");
  const tree = await commit(repo, {});

  const message = await criticMessage(repo.path, questState({ startTree }), tree);

  expect(message.kind === "ok" && message.text).toContain("rename from old.ts\nrename to new.ts");
});
