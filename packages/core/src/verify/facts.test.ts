import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck } from "../gate/kept-check";
import type { Receipt } from "../graph/quest";
import { wire } from "../plugin";
import {
  conductorIdle,
  type GitRepo,
  questState,
  type Started,
  startOnFake,
  treeOf,
  userPrompt,
} from "../testing";
import { createFacts } from "./facts";

const live = () => new AbortController().signal;
const posted = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1].label] : []));

/** An untracked repo with no commit inside the work tree, which git refuses to add. */
async function breakTree(repo: GitRepo): Promise<void> {
  await mkdir(join(repo.path, "nested"));
  await repo.git("init", "-q", "nested");
}

test("a stop's facts hold the tree as it is, changed since the quest started", async () => {
  await using omh = await startOnFake({ options: { check: "bun run check" } });
  const facts = createFacts(omh.ctx);
  const startTree = await treeOf(omh.repo.path);
  const background = { reports: 1, shells: ["npm run dev", "npm run codegen"] };
  const still = await facts(questState({ startTree }), conductorIdle({ background }), live());
  await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");

  expect(still).toEqual({
    kind: "ok",
    stop: {
      tree: startTree,
      changed: false,
      needsCheck: true,
      asking: false,
      goalActive: false,
      background: { reports: 1, shells: 2 },
      checking: false,
    },
  });
  expect(await facts(questState({ startTree }), conductorIdle(), live())).toMatchObject({
    stop: { tree: await treeOf(omh.repo.path), changed: true },
  });
});

test("a stop needs its check once something names one, until that very check passes on the tree", async () => {
  await using omh = await startOnFake();
  const facts = createFacts(omh.ctx);
  const tree = await treeOf(omh.repo.path);
  const run = (command: string, overrides: Partial<Receipt> = {}): Receipt => ({
    ...{ command, exit: 0, tree, tail: "", ms: 1, at: 0, by: "omh" },
    check: { command, source: "kept" },
    ...overrides,
  });
  const needsCheck = async (...receipts: Receipt[]) => {
    const read = await facts(questState({ receipts }), conductorIdle(), live());
    return read.kind === "ok" && read.stop.needsCheck;
  };

  expect(await needsCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, null, 0);
  expect(await needsCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, "npm test", 0);
  expect(await needsCheck()).toBe(true);
  expect(await needsCheck(run("npm test", { exit: 1 }))).toBe(true);
  expect(await needsCheck(run("npm test", { tree: "another" }))).toBe(true);
  expect(await needsCheck(run("make"))).toBe(true);
  expect(await needsCheck(run("npm test"))).toBe(false);
});

test("a shell left running is the Conductor's own run of the check by its line, for as long as something names that check", async () => {
  await using omh = await startOnFake({ options: { checkMatch: "npm test --shard \\d" } });
  const facts = createFacts(omh.ctx);
  const checking = async (...shells: string[]) => {
    const idle = conductorIdle({ cwd: "/link/to/root", background: { reports: 0, shells } });
    const read = await facts(questState(), idle, live());
    return read.kind === "ok" && read.stop.checking;
  };

  expect(await checking("npm test")).toBe(false);
  await keepCheck(omh.ctx.dir, "npm test", 0);
  expect(await checking()).toBe(false);
  expect(await checking("npm run dev", "")).toBe(false);
  expect(await checking("npm run dev", "npm test")).toBe(true);
  expect(await checking(`cd ${omh.ctx.root} && npm test | tail -5`)).toBe(true);
  expect(await checking("cd /link/to/root && npm test")).toBe(true);
  expect(await checking("cd web && npm test")).toBe(false);
  expect(await checking("npm test --shard 2")).toBe(true);
  await keepCheck(omh.ctx.dir, null, 0);
  expect(await checking("npm test")).toBe(false);
});

test("an open form and a running goal are read from the host at each stop", async () => {
  await using omh = await startOnFake();
  const facts = createFacts(omh.ctx);
  const pending = async () => {
    const read = await facts(questState(), conductorIdle(), live());
    return read.kind === "ok" && [read.stop.asking, read.stop.goalActive];
  };

  omh.driver.setOpenQuestion({ id: "s1" }, true);
  expect(await pending()).toEqual([true, false]);
  omh.driver.setOpenQuestion({ id: "s1" }, false);
  omh.driver.setGoal({ id: "s1" }, { text: "Make the suite pass" });
  expect(await pending()).toEqual([false, true]);
  omh.driver.setGoal({ id: "s1" }, undefined);
  expect(await pending()).toEqual([false, false]);
});

test("stops whose tree cannot be hashed stay at build, and tell the Conductor once per quest", async () => {
  await using omh = await startOnFake({ parts: wire });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  await breakTree(omh.repo);

  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitIdle(conductorIdle());

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ node: "build" });
  expect(posted(omh)).toEqual(["OMH ! no tree hash: this stop is unverified"]);
  const rows = await omh.rows();
  expect(rows.map((row) => row.kind)).toEqual(["start", "fault", "fault"]);
  expect(rows.at(-1)).toMatchObject({ during: "facts", reason: expect.stringContaining("nested") });
});

test("a stop that waits, and would verify nothing anyway, posts nothing, and the next one tells", async () => {
  await using omh = await startOnFake({ options: { check: "npm test" } });
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);
  const session = { id: "s1" };

  await facts(questState(), conductorIdle({ background: { reports: 1, shells: [] } }), live());
  const checking = conductorIdle({ background: { reports: 0, shells: ["npm test"] } });
  await facts(questState(), checking, live());
  omh.driver.setGoal(session, { text: "Make the suite pass" });
  await facts(questState(), conductorIdle(), live());
  omh.driver.setGoal(session, undefined);
  omh.driver.setOpenQuestion(session, true);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toEqual([]);

  omh.driver.setOpenQuestion(session, false);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toHaveLength(1);
});

test("the next quest, or another session, is told again", async () => {
  await using omh = await startOnFake();
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);
  const other = conductorIdle({ session: { id: "s2" } });

  await facts(questState({ quest: 1 }), conductorIdle(), live());
  await facts(questState({ quest: 2 }), conductorIdle(), live());
  await facts(questState({ quest: 2 }), conductorIdle(), live());
  await facts(questState({ session: "s2", quest: 2 }), other, live());

  expect(posted(omh)).toHaveLength(3);
});

test("a hash that an interrupt cut short posts nothing, and the next stop still tells", async () => {
  await using omh = await startOnFake();
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);

  expect(await facts(questState(), conductorIdle(), AbortSignal.abort())).toMatchObject({
    kind: "no-tree",
  });
  expect(posted(omh)).toEqual([]);
  await facts(questState(), conductorIdle(), live());
  expect(posted(omh)).toHaveLength(1);
});
