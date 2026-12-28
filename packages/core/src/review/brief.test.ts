import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PROMPTS } from "@omh/assets";
import { z } from "zod";
import type { Defect } from "../graph/quest";
import { READ_ONLY_SHELL, withShell } from "../readonly";
import { type GitRepo, gitRepo, questState, treeOf } from "../testing";
import { criticMessage, submitSchema } from "./brief";
import { changeBetween } from "./change";

/** The Critic's message for the change `edit` makes to a repo that holds `before`. */
async function briefOf(before: Record<string, string>, edit: Record<string, string>) {
  await using repo = await gitRepo();
  const from = await commit(repo, before);
  const tree = await commit(repo, edit);
  return { text: await textOf(repo, from, tree), from, tree };
}

async function textOf(repo: GitRepo, from: string, tree: string): Promise<string> {
  const change = await changeBetween(repo.path, from, tree);
  if (change.kind !== "ok") throw new Error(change.reason);
  const message = await criticMessage(repo.path, questState({ startTree: from }), change);
  if (message.kind !== "ok") throw new Error(message.reason);
  return message.text;
}

async function commit(repo: GitRepo, files: Record<string, string>): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo.path, path)), { recursive: true });
    await writeFile(join(repo.path, path), text);
  }
  return treeOf(repo.path);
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
    { "sum.ts": "a\nb\n", "web/package-lock.json": lock(1) },
    { "sum.ts": "a\nc\n", "web/package-lock.json": lock(2) }
  );

  expect(text).toContain("- modified web/package-lock.json (+1 -1)");
  expect(text).toContain("diff --git a/sum.ts b/sum.ts");
  expect(text).toContain("\n-b\n+c\n</diff>");
  expect(text).not.toContain('"version"');
  expect(text).not.toContain("diff --git a/web/package-lock.json");
});

test("a change of nothing but lockfiles says so, and sends no diff", async () => {
  const { text } = await briefOf({ "go.sum": "a\n" }, { "go.sum": "b\n" });

  expect(text).toContain("- modified go.sum (+1 -1)");
  expect(text).toEndWith("## Diff\n\nOnly lockfiles changed.\n");
});

/** 82 bytes of diff a line. */
const bigFile = (lines: number) => ({ "big.txt": `${"x".repeat(80)}\n`.repeat(lines) });

test("a diff just under 200 KB is sent whole", async () => {
  const { text } = await briefOf({}, bigFile(2400));

  expect(text).toContain("<diff>");
});

test("a diff over 200 KB is left out, with how to read it", async () => {
  const { text, from, tree } = await briefOf({}, bigFile(2600));

  expect(text).not.toContain("<diff>");
  expect(text).toContain("- added big.txt (+2600 -0)");
  expect(text).toContain(`git diff ${from} ${tree} -- <path>`);
});

test("a renamed file shows as a rename in the diff, not as added in full", async () => {
  await using repo = await gitRepo();
  const from = await commit(repo, { "old.ts": "a\nb\nc\n" });
  await repo.git("add", "-A");
  await repo.git("mv", "old.ts", "new.ts");
  const tree = await commit(repo, {});

  expect(await textOf(repo, from, tree)).toContain("rename from old.ts\nrename to new.ts");
});

const defect = { path: "a.ts", line: 1, severity: "blocking", why: "Loses a row" } as const;

/** The `why` that a submit of one defect ends up with, or `undefined` when it is refused. */
const submitted = (why: string): string | undefined =>
  submitSchema(questState()).safeParse({ defects: [{ ...defect, why }] }).data?.defects[0]?.why;

test("a why over 400 characters is cut to 400, with an ellipsis and between characters", () => {
  expect(submitted("x".repeat(401))).toBe(`${"x".repeat(399)}…`);
  expect(submitted("🧪".repeat(401))).toBe(`${"🧪".repeat(399)}…`);
});

test("a why of at most 400 characters stays as the Critic wrote it", () => {
  for (const why of ["x".repeat(400), "🧪".repeat(400), " Loses a row:\n\n  `a  b`\n"]) {
    expect(submitted(why)).toBe(why);
  }
});

const { why: _, ...unexplained } = defect;
test.each<[string, unknown[]]>([
  ["an empty why", [{ ...defect, why: "" }]],
  ["no why", [unexplained]],
  ["more than 20 defects", Array(21).fill(defect)],
])("a submit with %s is refused", (_, defects) => {
  expect(submitSchema(questState()).safeParse({ defects }).success).toBe(false);
});

test("a submit has room for a number only with a list of settled defects, and never has to give one", () => {
  const shown = (settled: Defect[]) =>
    z.toJSONSchema(submitSchema(questState({ settled }))).properties?.defects;
  const required = ["path", "line", "severity", "why"];

  expect(JSON.stringify(shown([]))).not.toContain("settled");
  expect(shown([defect])).toMatchObject({
    items: {
      properties: {
        settled: {
          type: "integer",
          minimum: 1,
          description: 'Its number under "Settled by the user", when it is one of those.',
        },
      },
      required,
    },
  });
});
