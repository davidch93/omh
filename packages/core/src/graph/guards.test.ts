import { describe, expect, test } from "bun:test";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { green, judged, pending, planDone, progressed, shipped } from "./guards";
import type { Plan, QuestState, Receipt } from "./quest";
import type { Join } from "./types";

const RECEIPT: Receipt = {
  command: "bun run check",
  exit: 0,
  tree: "t1",
  tail: "",
  ms: 1,
  at: 0,
  by: "agent",
};

describe("green", () => {
  test.each([
    { check: "pass", critic: "ship", green: true },
    { check: "pass", critic: "skipped", green: true },
    { check: "unverified", critic: "skipped", green: true },
    { check: "pass", critic: "error", green: true },
    { check: "fail", critic: "ship", green: false },
    { check: "pass", critic: "fix", green: false },
    { check: "unverified", critic: "fix", green: false },
  ] as const)("check $check, Critic $critic: $green", ({ check, critic, green: expected }) => {
    expect(green(joinFacts({ check, critic }))).toBe(expected);
  });
});

test("shipped: the tree of the push, or the work tree it left nothing of the quest's in", () => {
  const pushed = questState({ shippedTree: "t1", shippedWork: "w1" });
  expect(["t1", "w1", "t2"].map((tree) => shipped(pushed, tree))).toEqual([true, true, false]);
  expect(shipped(questState(), "t1")).toBe(false);
});

describe("pending", () => {
  test.each([
    { asking: false, goal: false, reports: 0, shells: 0, pending: false },
    { asking: true, goal: false, reports: 0, shells: 0, pending: true },
    { asking: false, goal: true, reports: 0, shells: 0, pending: true },
    { asking: false, goal: false, reports: 1, shells: 0, pending: true },
    // A dev server never ends, so a shell left running holds nothing.
    { asking: false, goal: false, reports: 0, shells: 2, pending: false },
  ])("asking $asking, goal $goal, $reports reports, $shells shells: $pending", (row) => {
    const stop = stopFacts({
      asking: row.asking,
      goalActive: row.goal,
      background: { reports: row.reports, shells: row.shells },
    });
    expect(pending(stop)).toBe(row.pending);
  });
});

describe("judged", () => {
  const plan = (done: boolean): Plan => ({
    file: "/home/me/.opencode/plan/fix-login.md",
    inTree: false,
    steps: [{ text: "Fix it", done }],
    approved: true,
    stops: 1,
  });

  const join = (check: Join["check"], critic: Join["critic"] = "skipped"): Partial<QuestState> => ({
    lastJoin: { tree: "t1", check, critic, toolCalls: 4 },
  });
  /** The Conductor ran a tool after the join. */
  const worked = { stats: { ...questState().stats, toolCalls: 5 } };
  const replied = { stats: { ...questState().stats, toolCalls: 4 } };
  const passed = { receipts: [{ ...RECEIPT, exit: 1 }, RECEIPT] };

  const cases: { name: string; state: Partial<QuestState>; tree?: string; judged: boolean }[] = [
    { name: "no join yet", state: {}, judged: false },
    { name: "red, another tree", state: join("fail"), tree: "t2", judged: false },
    {
      name: "red, another tree and no tool run: the check itself may have fixed it",
      state: { ...join("fail"), ...replied },
      tree: "t2",
      judged: false,
    },
    { name: "red", state: join("fail"), judged: true },
    {
      name: "red, and the check passed since",
      state: { ...join("fail"), ...passed },
      judged: false,
    },
    {
      name: "red, and the check passed since on another tree",
      state: { ...join("fail"), receipts: [{ ...RECEIPT, tree: "t2" }] },
      judged: true,
    },
    {
      name: "the Critic's red beside a pass",
      state: { ...join("pass", "fix"), ...passed },
      judged: true,
    },
    {
      name: "both red, and the check passed since: the defects stand",
      state: { ...join("fail", "fix"), ...passed },
      judged: true,
    },
    {
      name: "a red on the last step",
      state: { ...join("fail"), plan: plan(true) },
      judged: true,
    },
    {
      name: "a passed step, with steps still left",
      state: { ...join("pass"), plan: plan(false) },
      judged: true,
    },
    {
      name: "a passed step, another tree and no tool run: not the Conductor's work",
      state: { ...join("pass"), ...replied, plan: plan(false) },
      tree: "t2",
      judged: true,
    },
    {
      name: "a passed step, another tree and no tool run, but a shell left running has ended",
      state: { ...join("pass"), ...replied, shells: 1, plan: plan(false) },
      tree: "t2",
      judged: false,
    },
    {
      name: "a passed step, then work on the next",
      state: { ...join("pass"), ...worked, plan: plan(false) },
      tree: "t2",
      judged: false,
    },
    {
      name: "a passed step, and the plan done since",
      state: { ...join("pass"), plan: plan(true) },
      judged: false,
    },
  ];

  test.each(cases)("$name: $judged", ({ state, tree = "t1", judged: expected }) => {
    expect(judged(questState(state), stopFacts({ tree }), configOf())).toBe(expected);
  });
});

describe("progressed", () => {
  test.each([
    { name: "a streak's first red", fix: 0, last: undefined, failure: "f1", progressed: true },
    { name: "a new failure", fix: 1, last: "f1", failure: "f2", progressed: true },
    { name: "the same failure", fix: 1, last: "f1", failure: "f1", progressed: false },
    { name: "no signature twice", fix: 1, last: undefined, failure: undefined, progressed: false },
  ])("$name: $progressed", ({ fix, last, failure, progressed: expected }) => {
    const s = questState({ attempts: { fix, diagnosed: false, lastFailure: last } });
    const join = joinFacts(failure === undefined ? { check: "fail" } : { check: "fail", failure });
    expect(progressed(s, join)).toBe(expected);
  });
});

describe("planDone", () => {
  const plan = (done: boolean[], stops = 0): Plan => ({
    file: "/home/me/.opencode/plan/fix-login.md",
    inTree: false,
    steps: done.map((d, i) => ({ text: `Step ${i + 1}`, done: d })),
    approved: true,
    stops,
  });
  const cfg = configOf({ plan: { maxStopsPerStep: 2 } });

  test.each([
    { name: "no plan", plan: undefined, done: true },
    { name: "a step left", plan: plan([true, false]), done: false },
    { name: "every step ticked", plan: plan([true, true]), done: true },
    { name: "below the stops cap", plan: plan([false, false], 3), done: false },
    { name: "the stops cap, 2 per step", plan: plan([false, false], 4), done: true },
  ])("$name: $done", ({ plan: p, done }) => {
    expect(planDone(questState(p ? { plan: p } : {}), cfg)).toBe(done);
  });
});
