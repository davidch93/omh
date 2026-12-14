import { describe, expect, test } from "bun:test";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { ENTRY } from "./nodes";
import { NodeSchema } from "./types";

const cfg = configOf();
const PLAN_LEFT = {
  file: "/home/me/.opencode/plan/fix-login.md",
  inTree: false,
  steps: [{ text: "Fix it", done: false }],
  approved: true,
  stops: 0,
};

describe("ENTRY", () => {
  test("only the code nodes act on entry", () => {
    const acting = NodeSchema.options.filter((node) => ENTRY[node] !== undefined);
    expect(acting).toEqual(["verify", "diagnose"]);
  });

  test("diagnose runs the diagnosis", () => {
    const event = { on: "joined", join: joinFacts({ check: "fail" }) } as const;
    expect(ENTRY.diagnose?.(questState(), event, cfg)).toEqual([{ kind: "diagnose" }]);
  });

  const DUE = { needsReview: true, reviewCovers: false, stepsLeft: false } as const;
  test.each([
    { name: "a review is due", ...DUE, critic: true },
    { name: "no review is needed", ...DUE, needsReview: false, critic: false },
    { name: "a review covers the tree", ...DUE, reviewCovers: true, critic: false },
    { name: "the review cap is spent", ...DUE, reviewCovers: "ask", critic: false },
    { name: "plan steps are left", ...DUE, stepsLeft: true, critic: false },
  ] as const)(
    "verify, $name: critic $critic",
    ({ needsReview, reviewCovers, stepsLeft, critic }) => {
      const s = questState(stepsLeft ? { plan: PLAN_LEFT } : {});
      const stop = stopFacts({ needsReview, reviewCovers });
      expect(ENTRY.verify?.(s, { on: "idle", stop }, cfg)).toEqual([{ kind: "verify", critic }]);
    }
  );

  test("verify entered by an event other than a stop runs no Critic", () => {
    const entered = ENTRY.verify?.(questState(), { on: "interrupted" }, cfg);
    expect(entered).toEqual([{ kind: "verify", critic: false }]);
  });
});
