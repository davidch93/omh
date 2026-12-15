import { expect, test } from "bun:test";
import { budget } from "./budget";
import { QUEST_LIMITS } from "./graph/quest";
import { AGENT, type UsageUpdate } from "./host/types";
import {
  conductorIdle,
  type Started,
  type StartOptions,
  startOnFake,
  stopFacts,
  stubParts,
  userPrompt,
} from "./testing";

/** OMH with the budget's bookkeeping, and a quest started in `s1`. */
async function questing(options: StartOptions = {}): Promise<Started> {
  const omh = await startOnFake({ modules: [budget], ...options });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  return omh;
}

/** The totals `s1` has spent, as the host reports them after a request. */
const usage = (totals: Omit<UsageUpdate, "session">, session = { id: "s1" }): UsageUpdate => ({
  session,
  ...totals,
});

/** The same totals, as the session's next prompt carries them. */
const spentBy = ({ session: _, ...spent }: UsageUpdate) => spent;

const FIRST = usage({ input: 9_000, cacheRead: 5_000, output: 100, usd: 0.25 });
const SECOND = usage({ input: 9_500, cacheRead: 19_000, output: 300, usd: 0.5 });
const THIRD = usage({ input: 10_000, cacheRead: 34_000, output: 600, usd: 0.75 });

async function bookedBy(omh: Started) {
  const state = await omh.ctx.runner.read("s1");
  if (state === undefined) throw new Error("no quest in s1");
  const { tokens, usd } = state.budget;
  const { steps, inputTokens } = state.stats;
  return { tokens, usd, steps, inputTokens };
}

test("each report books one request, and the next transition row carries the totals", async () => {
  await using omh = await questing();

  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitUsage(SECOND);

  expect(await bookedBy(omh)).toEqual({
    tokens: 9_800,
    usd: 0.5,
    steps: 2,
    inputTokens: [14_000, 14_500],
  });
  await omh.driver.emitIdle(conductorIdle());
  const moved = (await omh.rows()).find((row) => row.kind === "transition");
  expect(moved).toMatchObject({ steps: 2, tokens: 9_800, usd: 0.5 });
});

test("a repeated report books nothing, and neither does one that comes late", async () => {
  await using omh = await questing();
  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitUsage(SECOND);
  const before = await omh.ctx.runner.read("s1");

  await omh.driver.emitUsage(SECOND);
  await omh.driver.emitUsage(FIRST);
  expect(await omh.ctx.runner.read("s1")).toEqual(before);

  await omh.driver.emitUsage(THIRD);
  expect(await bookedBy(omh)).toMatchObject({ tokens: 10_600, usd: 0.75, steps: 3 });
});

test("the next report makes up for a lost one", async () => {
  await using omh = await questing();

  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitUsage(THIRD);

  expect(await bookedBy(omh)).toMatchObject({ tokens: 10_600, usd: 0.75, steps: 2 });
});

test("a helper's report books into its parent's quest, from its own totals, and adds no step", async () => {
  await using omh = await questing();
  const critic = { id: "h1", parentID: "s1" };
  await omh.driver.emitUsage(FIRST);

  await omh.driver.emitUsage(usage({ input: 400, cacheRead: 0, output: 50, usd: 0.125 }, critic));
  await omh.driver.emitUsage(usage({ input: 700, cacheRead: 400, output: 80, usd: 0.25 }, critic));
  await omh.driver.emitUsage(SECOND);

  expect(await bookedBy(omh)).toEqual({
    tokens: 9_800 + 780,
    usd: 0.75,
    steps: 2,
    inputTokens: [14_000, 14_500],
  });
  expect(await omh.ctx.runner.read("h1")).toBeUndefined();
});

test("with the budget flag off, the steps and prompt sizes are still kept, and no budget is", async () => {
  await using omh = await questing({ options: { flags: { budget: false } } });

  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitUsage(SECOND);
  await omh.driver.emitUsage(SECOND);

  expect(await bookedBy(omh)).toEqual({
    tokens: 0,
    usd: 0,
    steps: 2,
    inputTokens: [14_000, 14_500],
  });
});

test("the next quest books only what its own requests add", async () => {
  const stop = stopFacts({ changed: false });
  const parts = () => ({ ...stubParts(), facts: async () => ({ kind: "ok", stop }) as const });
  await using omh = await questing({ parts });
  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitIdle(conductorIdle());
  // The host reports a run's last request after its stop.
  await omh.driver.emitUsage(SECOND);

  await omh.driver.emitUserPrompt(userPrompt("Now fix the docs", { spent: spentBy(SECOND) }));
  await omh.driver.emitUsage(THIRD);

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 2 });
  expect(await bookedBy(omh)).toEqual({ tokens: 800, usd: 0.25, steps: 1, inputTokens: [15_500] });
});

test("a session that worked before its first quest books only what came after the prompt", async () => {
  await using omh = await startOnFake({ modules: [budget] });
  // Another agent's work, or OMH's own from before it was installed here.
  await omh.driver.emitUsage(FIRST);

  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test", { spent: spentBy(FIRST) }));
  await omh.driver.emitUsage(SECOND);

  expect(await bookedBy(omh)).toEqual({ tokens: 700, usd: 0.25, steps: 1, inputTokens: [14_500] });
});

test("a quest that a held prompt starts books only what comes after its first edit", async () => {
  await using omh = await questing();
  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitUserPrompt(userPrompt("Add a footer", { spent: spentBy(FIRST) }));
  await omh.driver.emitUsage(SECOND);

  const edit = { id: "c1", session: { id: "s1" }, tool: "edit", agent: AGENT.conductor } as const;
  const result = { exitCode: null, output: "", ms: null };
  await omh.driver.emitToolAfter({ ...edit, kind: "edit", paths: ["/a.ts"] }, result);
  await omh.driver.emitUsage(THIRD);

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 2 });
  expect(await bookedBy(omh)).toEqual({ tokens: 800, usd: 0.25, steps: 1, inputTokens: [15_500] });
});

test("a report that comes after the next quest's prompt counted it books nothing there", async () => {
  await using omh = await questing();
  await omh.driver.emitUsage(FIRST);

  const replan = { agent: AGENT.plan, spent: spentBy(SECOND) };
  await omh.driver.emitUserPrompt(userPrompt("Plan it", replan));
  await omh.driver.emitUsage(SECOND);

  expect(await omh.ctx.runner.read("s1")).toMatchObject({ quest: 2 });
  expect(await bookedBy(omh)).toEqual({ tokens: 0, usd: 0, steps: 0, inputTokens: [] });
});

test("past the cap, the latest prompt sizes are kept, and every step still counts", async () => {
  await using omh = await questing();
  const full = Array.from({ length: QUEST_LIMITS.inputTokenSamples }, (_, i) => i);
  await omh.ctx.runner.update("s1", (s) => ({
    ...s,
    stats: { ...s.stats, steps: full.length, inputTokens: full },
  }));

  await omh.driver.emitUsage(FIRST);
  await omh.driver.emitUsage(SECOND);

  const { steps, inputTokens } = await bookedBy(omh);
  expect(steps).toBe(full.length + 2);
  expect(inputTokens).toEqual([...full.slice(2), 14_000, 14_500]);
});
