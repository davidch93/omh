import { expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QUEST_LIMITS } from "../graph/quest";
import { AGENT, type ToolCall } from "../host/types";
import {
  asked,
  conductorIdle,
  joinFacts,
  type Started,
  startOnFake,
  stopFacts,
  stubParts,
  treeOf,
  userPrompt,
} from "../testing";
import type { TraceRow } from "../trace/rows";
import type { RunnerParts } from "./module";

const s1 = { id: "s1" };
const quest = (omh: Started) => omh.ctx.runner.read("s1");

/** Facts read from the repo's real tree, so a stop at `ready` and one at `build` agree. */
function treeFacts(root: () => string): RunnerParts["facts"] {
  return async (state) => {
    const tree = await treeOf(root());
    return { kind: "ok", stop: stopFacts({ tree, changed: tree !== state.startTree }) };
  };
}

/** Stub pieces whose facts and joins use the real tree, so a green join lands on it. */
function onRealTree(root: () => string): RunnerParts {
  return {
    ...stubParts(),
    facts: treeFacts(root),
    effects: {
      ...stubParts().effects,
      verify: async () => joinFacts({ tree: await treeOf(root()) }),
    },
  };
}

const edit = (id: string): ToolCall => ({
  id,
  step: `m-${id}`,
  session: s1,
  tool: "edit",
  agent: AGENT.conductor,
  kind: "edit",
  paths: ["/repo/a.ts"],
});
const shell = (id: string, agent: string = AGENT.conductor): ToolCall => ({
  id,
  step: `m-${id}`,
  session: s1,
  tool: "bash",
  agent,
  kind: "shell",
  command: "ls",
  cwd: "/repo",
});

test("a prompt to the Conductor with no quest starts one at build, on the tree as it is", async () => {
  await using omh = await startOnFake({ now: () => 5_000 });
  await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
  const tree = await treeOf(omh.repo.path);

  await omh.driver.emitUserPrompt(userPrompt("Add a logout button"));

  expect(await quest(omh)).toMatchObject({
    quest: 1,
    ask: "Add a logout button",
    node: "build",
    startTree: tree,
    stats: { startedAt: 5_000, toolMs: 0, steps: 0 },
  });
  expect(await omh.rows()).toEqual([
    { v: 1, kind: "start", ts: 5_000, session: "s1", quest: 1, node: "build", tree },
  ]);
});

test("a prompt to the plan agent with no quest starts one at plan", async () => {
  await using omh = await startOnFake();

  await omh.driver.emitUserPrompt(userPrompt("Plan the migration", { agent: AGENT.plan }));

  expect(await quest(omh)).toMatchObject({ node: "plan" });
  expect(await omh.rows()).toMatchObject([{ kind: "start", node: "plan" }]);
});

test("a prompt at done starts the next quest, and keeps the receipts", async () => {
  const parts: RunnerParts = {
    ...stubParts(),
    facts: async () => ({ kind: "ok", stop: stopFacts({ changed: false }) }),
  };
  await using omh = await startOnFake({ parts: () => parts });
  await omh.driver.emitUserPrompt(userPrompt("Explain the build"));
  const receipt = {
    command: "bun test",
    exit: 0,
    tree: "t0",
    tail: "",
    ms: 5,
    at: 1,
    by: "agent",
  } as const;
  await omh.ctx.runner.update("s1", (s) => ({ ...s, receipts: [receipt] }));
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "done", outcome: "no-change" });

  await omh.driver.emitUserPrompt(userPrompt("Now fix it"));

  expect(await quest(omh)).toMatchObject({
    quest: 2,
    ask: "Now fix it",
    node: "build",
    receipts: [receipt],
  });
  expect((await omh.rows()).slice(-2).map(summary)).toEqual(["1: done", "2: start"]);
  const kinds = (await omh.rows()).map((row) => row.kind);
  expect(kinds).toEqual(["start", "transition", "done", "start"]);
});

/** OMH with a quest that went green at `ready` on the repo's real tree, `green`. */
async function atReady(now: () => number = () => 0): Promise<Started & { green: string }> {
  const root = { path: "" };
  const omh = await startOnFake({ now, parts: () => onRealTree(() => root.path) });
  root.path = omh.repo.path;
  await omh.driver.emitUserPrompt(userPrompt("Fix the typo"));
  await writeFile(join(omh.repo.path, "a.ts"), "fixed\n");
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "ready" });
  return { ...omh, green: await treeOf(omh.repo.path) };
}

const summary = (row: TraceRow) =>
  row.kind === "transition"
    ? `${row.quest}: ${row.from} -${row.on}-> ${row.to}`
    : `${row.quest}: ${row.kind}`;

test("a prompt at ready is held, and a push then ships the quest it came in", async () => {
  await using omh = await atReady(() => 5);
  const { green } = omh;

  await omh.driver.emitUserPrompt(userPrompt("Looks good, push it"));
  expect(await quest(omh)).toMatchObject({
    quest: 1,
    node: "ready",
    held: { ask: "Looks good, push it", tree: green, at: 5 },
  });
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 900 });
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: green });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ quest: 1, node: "done", outcome: "shipped" });
  expect((await omh.rows()).map(summary)).toEqual([
    "1: start",
    "1: build -idle-> verify",
    "1: verify -joined-> ready",
    "1: prompt",
    "1: ready -shipped-> done",
    "1: done",
  ]);
});

test("the first edit after that push starts the next quest from the same prompt", async () => {
  await using omh = await atReady();
  const { green } = omh;
  await omh.driver.emitUserPrompt(userPrompt("Push it, then add a footer"));
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: green });

  await omh.driver.emitToolAfter(edit("c2"), { exitCode: null, output: "", ms: null });

  expect(await quest(omh)).toMatchObject({
    quest: 2,
    ask: "Push it, then add a footer",
    node: "build",
    startTree: green,
  });
});

test("a stop on a tree changed after that push starts the next quest, which verifies it", async () => {
  await using omh = await atReady();
  await omh.driver.emitUserPrompt(userPrompt("Push it, then regenerate the client"));
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: omh.green });
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");
  await omh.driver.emitToolAfter(shell("c2"), { exitCode: 0, output: "", ms: 10 });

  await omh.driver.emitIdle(conductorIdle());

  expect((await omh.rows()).slice(3).map(summary)).toEqual([
    "1: prompt",
    "1: ready -shipped-> done",
    "1: done",
    "2: start",
    "2: build -idle-> verify",
    "2: verify -joined-> ready",
  ]);
});

test("a stop on a tree changed and pushed after a prompt at ready starts no quest", async () => {
  await using omh = await atReady();
  await omh.driver.emitUserPrompt(userPrompt("Regenerate the client and push it"));
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });
  const pushed = await treeOf(omh.repo.path);
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: pushed });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ quest: 1, node: "done", shippedTree: pushed });
});

test("a stop after a push at ready that left only the user's files starts no quest", async () => {
  await using omh = await atReady();
  await omh.driver.emitUserPrompt(userPrompt("Regenerate the client and push it"));
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });
  const work = await treeOf(omh.repo.path);
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: "the commit's", work });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ quest: 1, node: "done", shippedWork: work });
});

test("the first edit after a prompt held at ready closes the quest there, and starts the next from the prompt", async () => {
  let now = 0;
  await using omh = await atReady(() => now);
  const { green } = omh;

  now = 3_600_000;
  await omh.driver.emitUserPrompt(userPrompt("Now add a footer"));
  now = 3_660_000;
  // A read before the first edit still counts in the quest at `ready`.
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 40 });
  expect(await quest(omh)).toMatchObject({ quest: 1, node: "ready" });
  now = 3_700_000;
  await omh.driver.emitToolAfter(edit("c2"), { exitCode: null, output: "", ms: null });

  expect(await quest(omh)).toMatchObject({
    quest: 2,
    ask: "Now add a footer",
    node: "build",
    startTree: green,
    stats: { startedAt: 3_600_000, toolCalls: 1, editCalls: 1, firstEditAt: 3_700_000 },
  });
  expect((await omh.rows()).slice(-2)).toMatchObject([
    { kind: "done", ts: 3_700_000, quest: 1, outcome: "ready", tool_calls: 1 },
    { kind: "start", ts: 3_600_000, quest: 2, node: "build", tree: green },
  ]);
});

test("a stop on a changed tree after a prompt held at ready starts the next quest, which verifies it", async () => {
  await using omh = await atReady();
  await omh.driver.emitUserPrompt(userPrompt("Regenerate the client"));
  // Written by a shell command, so no edit call reports it.
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({ quest: 2, ask: "Regenerate the client", node: "ready" });
  expect((await omh.rows()).map(summary)).toEqual([
    "1: start",
    "1: build -idle-> verify",
    "1: verify -joined-> ready",
    "1: prompt",
    "1: done",
    "2: start",
    "2: build -idle-> verify",
    "2: verify -joined-> ready",
  ]);
});

test("a second prompt at ready, sent once a script has begun the work, leaves that work in the next quest", async () => {
  let now = 1_000;
  await using omh = await atReady(() => now);
  await omh.driver.emitUserPrompt(userPrompt("Regenerate the client"));
  await writeFile(join(omh.repo.path, "client.ts"), "generated\n");
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });
  now = 2_000;
  await omh.driver.emitUserPrompt(userPrompt("Keep the old name"));

  await omh.driver.emitIdle(conductorIdle());

  expect(await quest(omh)).toMatchObject({
    quest: 2,
    ask: "Regenerate the client",
    followUps: ["Keep the old name"],
    node: "ready",
    startTree: omh.green,
    stats: { startedAt: 2_000 },
  });
});

test("a quest closed at ready ends its wall time at its move into ready", async () => {
  let now = 1_000;
  const root = { path: "" };
  await using omh = await startOnFake({ now: () => now, parts: () => onRealTree(() => root.path) });
  root.path = omh.repo.path;
  await omh.driver.emitUserPrompt(userPrompt("Fix the typo"));
  await writeFile(join(omh.repo.path, "a.ts"), "fixed\n");
  now = 61_000;
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "ready", stats: { readyAt: 61_000 } });

  now = 3_600_000;
  await omh.driver.emitUserPrompt(userPrompt("Plan the next part", { agent: AGENT.plan }));

  const rows = await omh.rows();
  expect(rows.find((row) => row.kind === "done")).toMatchObject({
    ts: 3_600_000,
    quest: 1,
    outcome: "ready",
    wall_ms: 60_000,
  });
  expect(rows.at(-1)).toMatchObject({ kind: "start", quest: 2, node: "plan", ts: 3_600_000 });
});

test("a prompt to the plan agent outside plan closes the quest as replanned, and starts at plan", async () => {
  await using omh = await startOnFake({ now: () => 9 });
  await omh.driver.emitUserPrompt(userPrompt("Fix the login"));

  await omh.driver.emitUserPrompt(userPrompt("Plan it properly", { agent: AGENT.plan }));

  expect(await quest(omh)).toMatchObject({ quest: 2, ask: "Plan it properly", node: "plan" });
  expect(await omh.rows()).toMatchObject([
    { kind: "start", quest: 1, node: "build" },
    { kind: "prompt", quest: 1, node: "build" },
    { kind: "done", quest: 1, outcome: "replanned" },
    { kind: "start", quest: 2, node: "plan" },
  ]);
});

test("a prompt to the Conductor at plan dispatches approved, and is a follow-up", async () => {
  await using omh = await startOnFake();
  await omh.driver.emitUserPrompt(userPrompt("Plan the migration", { agent: AGENT.plan }));
  await omh.driver.emitUserPrompt(userPrompt("Looks good", { agent: AGENT.plan }));

  await omh.driver.emitUserPrompt(userPrompt("Go ahead, but leave CSV out"));

  expect(await quest(omh)).toMatchObject({
    node: "build",
    followUps: ["Looks good", "Go ahead, but leave CSV out"],
  });
  expect((await omh.rows()).at(-1)).toMatchObject({ from: "plan", on: "approved", to: "build" });
});

/** OMH with the quest at `ask` and its question open. `stopped` settles with the stop that asked. */
async function atOpenQuestion(): Promise<{ started: Started; stopped: Promise<void> }> {
  const asked = Promise.withResolvers<void>();
  const red = joinFacts({ check: "fail", failure: "f1" });
  const parts = { ...stubParts(), effects: { ...stubParts().effects, verify: async () => red } };
  const started = await startOnFake({
    options: { fix: { maxRounds: 0 } },
    parts: () => parts,
    script: {
      ask: () => {
        asked.resolve();
        return new Promise(() => {});
      },
    },
  });
  await started.driver.emitUserPrompt(userPrompt("Fix the test"));
  const stopped = started.driver.emitIdle(conductorIdle());
  await asked.promise;
  return { started, stopped };
}

test("a prompt to the Conductor at ask closes OMH's open question, answers continue and is a follow-up", async () => {
  const { started, stopped } = await atOpenQuestion();
  await using omh = started;
  expect(await omh.ctx.host.hasOpenQuestion(s1)).toBe(true);

  await omh.driver.emitUserPrompt(userPrompt("Keep going, try the other fix"));
  await stopped;

  expect(await omh.ctx.host.hasOpenQuestion(s1)).toBe(false);
  const state = await quest(omh);
  expect(state).toMatchObject({
    node: "build",
    attempts: { fix: 0 },
    followUps: ["Keep going, try the other fix"],
  });
  expect(state?.question).toBeUndefined();
  expect((await omh.rows()).slice(-2)).toMatchObject([
    { kind: "prompt", node: "ask" },
    { from: "ask", on: "answered", to: "build" },
  ]);
  expect(omh.driver.calls.filter((c) => c.method === "postNotice")).toHaveLength(1);
});

test("a prompt to the plan agent at ask closes OMH's open question with the quest", async () => {
  const { started, stopped } = await atOpenQuestion();
  await using omh = started;

  await omh.driver.emitUserPrompt(userPrompt("Plan another way", { agent: AGENT.plan }));

  // Left open, it would count as a question the next quest waits on, and hold each of its stops.
  expect(await omh.ctx.host.hasOpenQuestion(s1)).toBe(false);
  await stopped;
  expect(await quest(omh)).toMatchObject({ quest: 2, ask: "Plan another way", node: "plan" });
  expect((await omh.rows()).slice(-3)).toMatchObject([
    { kind: "prompt", quest: 1, node: "ask" },
    { kind: "done", quest: 1, outcome: "replanned" },
    { kind: "start", quest: 2, node: "plan" },
  ]);
});

test("a prompt to an open quest writes one row, with the node it found and not its text", async () => {
  let now = 1;
  await using omh = await startOnFake({ now: () => now });
  await omh.driver.emitUserPrompt(userPrompt("Fix the test"));
  expect((await omh.rows()).map(summary)).toEqual(["1: start"]);

  now = 2;
  await omh.driver.emitUserPrompt(userPrompt("Keep the old name"));

  expect((await omh.rows()).slice(1)).toEqual([
    { v: 1, kind: "prompt", ts: 2, session: "s1", quest: 1, node: "build" },
  ]);
});

test("any other prompt is a follow-up, cut to its cap", async () => {
  await using omh = await startOnFake();
  await omh.driver.emitUserPrompt(userPrompt("Fix the test"));
  const long = "🔥".repeat(QUEST_LIMITS.followUpChars);

  await omh.driver.emitUserPrompt(userPrompt("Use tabs"));
  await omh.driver.emitUserPrompt(userPrompt(`${long}🔥`));

  const followUps = ["Use tabs", long];
  expect(await quest(omh)).toMatchObject({ quest: 1, node: "build", followUps });
});

const EDITED = { exitCode: null, output: "", ms: null };

test("what the user answers the Conductor is kept with its question, and moves nothing", async () => {
  await using omh = await startOnFake();
  await omh.driver.emitUserPrompt(userPrompt("Rename the option"));
  await omh.ctx.runner.update("s1", (s) => ({ ...s, reopened: 1 }));
  const before = await quest(omh);

  await asked(omh, "Keep the old name too?", "Leave it out");

  const followUps = [{ question: "Keep the old name too?", answer: "Leave it out" }];
  const { toolCalls = 0 } = before?.stats ?? {};
  const stats = { ...before?.stats, toolCalls: toolCalls + 1 };
  expect<unknown>(await quest(omh)).toEqual({ ...before, followUps, stats });
  expect((await omh.rows()).map(summary)).toEqual(["1: start"]);
});

test("a question of another agent's or a helper's, and one with no open quest, add nothing", async () => {
  await using omh = await atReady();

  await asked(omh, "Which way?", "Left", { agent: AGENT.plan });
  await asked(omh, "Which way?", "Left", { agent: AGENT.explore });
  await asked(omh, "Which way?", "Left", { session: { id: "h1", parentID: "s1" } });
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: omh.green });
  await asked(omh, "Which way?", "Left");
  await asked(omh, "Which way?", "Left", { session: { id: "s2" } });

  expect(await quest(omh)).toMatchObject({ node: "done", followUps: [] });
  expect(await omh.ctx.runner.read("s2")).toBeUndefined();
});

test("what the user says while a prompt is held goes with it into the quest that it starts", async () => {
  await using omh = await atReady();
  await asked(omh, "Shorten it?", "No");
  await omh.driver.emitUserPrompt(userPrompt("Now add a footer"));

  await asked(omh, "With the year?", "Yes");
  await omh.driver.emitUserPrompt(userPrompt("Go on"));

  const held = {
    ask: "Now add a footer",
    followUps: [{ question: "With the year?", answer: "Yes" }, "Go on"],
  };
  const followUps = [{ question: "Shorten it?", answer: "No" }];
  expect(await quest(omh)).toMatchObject({ quest: 1, followUps, held });
  await omh.driver.emitToolAfter(edit("c1"), EDITED);
  expect(await quest(omh)).toMatchObject({ quest: 2, ...held });
});

test("an answer given after a push that a held prompt asked for goes into the quest of the rest", async () => {
  await using omh = await atReady();
  await omh.driver.emitUserPrompt(userPrompt("Push it, then fix the docs"));
  await omh.ctx.runner.dispatch("s1", { on: "shipped", tree: omh.green });

  await asked(omh, "Which page?", "The guide");
  await omh.driver.emitToolAfter(edit("c1"), EDITED);

  expect(await quest(omh)).toMatchObject({
    quest: 2,
    ask: "Push it, then fix the docs",
    followUps: [{ question: "Which page?", answer: "The guide" }],
  });
});

test("a stop at ready verifies again once the Conductor changed the tree since its green, and not before", async () => {
  const root = { path: "" };
  let facts = 0;
  const parts = onRealTree(() => root.path);
  const counting: RunnerParts = {
    ...parts,
    facts: async (...args) => {
      facts += 1;
      return parts.facts(...args);
    },
  };
  await using omh = await startOnFake({ parts: () => counting });
  root.path = omh.repo.path;
  await omh.driver.emitUserPrompt(userPrompt("Fix the typo"));
  await writeFile(join(omh.repo.path, "a.ts"), "fixed\n");
  await omh.driver.emitIdle(conductorIdle());
  expect(await quest(omh)).toMatchObject({ node: "ready" });

  await omh.driver.emitIdle(conductorIdle());
  expect(facts).toBe(1);
  expect(await quest(omh)).toMatchObject({ node: "ready" });

  // A file that something else writes, with no tool call, such as a dev server's log.
  await writeFile(join(omh.repo.path, "dev.log"), "GET /\n");
  await omh.driver.emitIdle(conductorIdle());
  expect(facts).toBe(1);
  expect(await quest(omh)).toMatchObject({ node: "ready" });

  // A tool call that leaves the tree as it was, such as the commit of the work.
  await rm(join(omh.repo.path, "dev.log"));
  await omh.driver.emitToolAfter(shell("c0"), { exitCode: 0, output: "", ms: 5 });
  await omh.driver.emitIdle(conductorIdle());
  expect(facts).toBe(1);
  expect(await quest(omh)).toMatchObject({ node: "ready" });

  await writeFile(join(omh.repo.path, "a.ts"), "fixed again\n");
  await omh.driver.emitToolAfter(edit("c1"), { exitCode: null, output: "", ms: null });
  await omh.driver.emitIdle(conductorIdle());

  expect(facts).toBe(2);
  const moves = (await omh.rows()).filter((row) => row.kind === "transition");
  expect(moves.map((row) => `${row.from} -${row.on}-> ${row.to}`)).toEqual([
    "build -idle-> verify",
    "verify -joined-> ready",
    "ready -edited-> build",
    "build -idle-> verify",
    "verify -joined-> ready",
  ]);
});

test("each Conductor tool call adds to the stats, and an edit to the edit count once timed", async () => {
  let now = 100;
  await using omh = await startOnFake({ now: () => now });
  await omh.driver.emitUserPrompt(userPrompt("Fix the test"));

  now = 2_100;
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 1_500 });
  now = 3_100;
  await omh.driver.emitToolAfter(edit("c2"), { exitCode: null, output: "", ms: null });
  now = 4_100;
  await omh.driver.emitToolAfter(edit("c3"), { exitCode: null, output: "", ms: null });

  expect((await quest(omh))?.stats).toMatchObject({
    toolCalls: 3,
    editCalls: 2,
    toolMs: 1_500,
    firstEditAt: 3_100,
  });
});

test("no prompt, stop or tool call of another agent or of a helper's session changes a quest", async () => {
  let facts = 0;
  const parts: RunnerParts = {
    ...stubParts(),
    facts: async () => {
      facts += 1;
      return { kind: "ok", stop: stopFacts() };
    },
  };
  await using omh = await startOnFake({ parts: () => parts });
  const helper = { id: "h1", parentID: "s1" };

  await omh.driver.emitUserPrompt(userPrompt("Fix it", { agent: "build" }));
  await omh.driver.emitUserPrompt(
    userPrompt("Review this", { session: helper, agent: AGENT.critic })
  );
  await omh.driver.emitUserPrompt(userPrompt("Fix it", { session: helper }));
  expect(await quest(omh)).toBeUndefined();
  expect(await omh.ctx.runner.read("h1")).toBeUndefined();

  await omh.driver.emitUserPrompt(userPrompt("Fix it"));
  const started = await quest(omh);
  await omh.driver.emitUserPrompt(userPrompt("Also this", { agent: AGENT.explore }));
  await omh.driver.emitIdle(conductorIdle({ agent: AGENT.plan }));
  await omh.driver.emitIdle(conductorIdle({ agent: AGENT.explore }));
  await omh.driver.emitIdle(conductorIdle({ session: { id: "s1", parentID: "s0" } }));
  await omh.driver.emitToolAfter(shell("c1", AGENT.explore), { exitCode: 0, output: "", ms: 9 });
  await omh.driver.emitToolAfter(shell("c2", AGENT.plan), { exitCode: 0, output: "", ms: 9 });

  expect(await quest(omh)).toEqual(started);
  expect(facts).toBe(0);
});

test("a prompt or tool result delivered twice is handled once", async () => {
  await using omh = await startOnFake();
  const prompt = userPrompt("Fix the test");

  await omh.driver.emitUserPrompt(prompt);
  await omh.driver.emitUserPrompt(prompt);
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });
  await omh.driver.emitToolAfter(shell("c1"), { exitCode: 0, output: "", ms: 10 });

  expect(await quest(omh)).toMatchObject({ quest: 1, followUps: [], stats: { toolCalls: 1 } });
  expect((await omh.rows()).map((row) => row.kind)).toEqual(["start"]);
});

test("a prompt whose tree cannot be hashed starts no quest, and the next one tries again", async () => {
  await using omh = await startOnFake();
  // git refuses to add a nested repo with no commit.
  await omh.repo.git("init", "-q", "nested");

  await omh.driver.emitUserPrompt(userPrompt("Fix the test"));
  expect(await quest(omh)).toBeUndefined();
  expect(await omh.rows()).toEqual([]);

  await rm(join(omh.repo.path, "nested"), { recursive: true });
  await omh.driver.emitUserPrompt(userPrompt("Fix the test"));
  expect(await quest(omh)).toMatchObject({ quest: 1, node: "build" });
});
