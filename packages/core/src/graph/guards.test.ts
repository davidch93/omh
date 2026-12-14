import { describe, expect, test } from "bun:test";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { green, pending, planDone, progressed } from "./guards";
import type { Plan } from "./quest";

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
