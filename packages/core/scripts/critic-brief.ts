// `bun run critic-brief <repo> <from-commit> <ask-file>`: prints, as JSON, the first message the
// Critic would get for the change from that commit's tree to the repo's work tree, and its `submit`
// schema. The bench's Critic arm reads it, so it never re-implements the checklist.
import { resolve } from "node:path";
import { z } from "zod";
import { commitTree, topLevel, treeHash } from "../src/git";
import { firstQuest } from "../src/graph/new-quest";
import { NOTHING_SPENT, type QuestState } from "../src/graph/quest";
import { criticMessage, submitSchema } from "../src/review/brief";
import { changeBetween } from "../src/review/change";

function ok<T extends { kind: "ok" }>(result: T | { kind: "failed"; reason: string }): T {
  if (result.kind === "failed") throw new Error(result.reason);
  return result;
}

const [repo, from, askFile, ...rest] = process.argv.slice(2);
if (repo === undefined || from === undefined || askFile === undefined || rest.length > 0) {
  console.error("usage: bun run critic-brief <repo> <from-commit> <ask-file>");
  process.exit(1);
}

const ask = await Bun.file(resolve(askFile)).text();
const { dir } = ok(await topLevel(resolve(repo)));
const start = ok(await commitTree(dir, from));
const { tree } = ok(await treeHash(dir));
const state: QuestState = {
  ...firstQuest("critic-brief", {
    ask,
    tree: start.tree,
    node: "build",
    at: 0,
    spent: NOTHING_SPENT,
  }),
  // A push may ask for a review before the check has run. Here the check counts as passed.
  receipts: [{ command: "check", exit: 0, tree, tail: "", ms: 0, at: 0, by: "omh" }],
};
const change = ok(await changeBetween(dir, start.tree, tree));
const { text } = ok(await criticMessage(dir, state, change));
const schema = z.toJSONSchema(submitSchema(state));
console.log(JSON.stringify({ message: text, schema }, null, 2));
