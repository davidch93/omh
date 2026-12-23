import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keepCheck } from "../gate/kept-check";
import { treeHash } from "../git";
import { wire } from "../plugin";
import {
  conductorIdle,
  type GitRepo,
  questState,
  type Started,
  startOnFake,
  userPrompt,
} from "../testing";
import { createFacts } from "./facts";

const live = () => new AbortController().signal;
const posted = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1].label] : []));

async function treeOf(dir: string): Promise<string> {
  const hashed = await treeHash(dir);
  if (hashed.kind === "failed") throw new Error(hashed.reason);
  return hashed.tree;
}

/** An untracked repo with no commit inside the work tree, which git refuses to add. */
async function breakTree(repo: GitRepo): Promise<void> {
  await mkdir(join(repo.path, "nested"));
  await repo.git("init", "-q", "nested");
}

test("a stop's facts hold the tree as it is, changed since the quest started", async () => {
  await using omh = await startOnFake({ options: { check: "bun run check" } });
  const facts = createFacts(omh.ctx);
  const startTree = await treeOf(omh.repo.path);
  const background = { reports: 1, shells: 2 };
  const still = await facts(questState({ startTree }), conductorIdle({ background }), live());
  await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");

  expect(still).toEqual({
    kind: "ok",
    stop: {
      tree: startTree,
      changed: false,
      hasCheck: true,
      asking: false,
      goalActive: false,
      background,
    },
  });
  expect(await facts(questState({ startTree }), conductorIdle(), live())).toMatchObject({
    stop: { tree: await treeOf(omh.repo.path), changed: true },
  });
});

test("a stop has a check once something names one, the user's answer included", async () => {
  await using omh = await startOnFake();
  const facts = createFacts(omh.ctx);
  const hasCheck = async () => {
    const read = await facts(questState(), conductorIdle(), live());
    return read.kind === "ok" && read.stop.hasCheck;
  };

  expect(await hasCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, null, 0);
  expect(await hasCheck()).toBe(false);
  await keepCheck(omh.ctx.dir, "npm test", 0);
  expect(await hasCheck()).toBe(true);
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

test("a pending stop, which would verify nothing anyway, posts nothing, and the next one tells", async () => {
  await using omh = await startOnFake();
  await breakTree(omh.repo);
  const facts = createFacts(omh.ctx);
  const session = { id: "s1" };

  await facts(questState(), conductorIdle({ background: { reports: 1, shells: 0 } }), live());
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
