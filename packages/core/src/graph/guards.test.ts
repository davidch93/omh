import { describe, expect, test } from "bun:test";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { awaitsRun, green, judged, pending, progressed, shipped } from "./guards";
import type { QuestState, Receipt, Review } from "./quest";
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
    { check: "pass", green: true },
    { check: "unverified", green: true },
    { check: "fail", green: false },
  ] as const)("check $check: $green", ({ check, green: expected }) => {
    expect(green(joinFacts({ check }))).toBe(expected);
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

describe("awaitsRun", () => {
  const review = (verdict: Review["verdict"], overruled?: true): Review => ({
    ...{ tree: "t0", verdict, defects: [] },
    ...(overruled ? { overruled } : {}),
  });
  const refused = review("fix");
  const toFix: Review = { ...review("ship"), fixMinors: true };
  /** Of the fix of a refusal. */
  const lost: Review = { ...review("error"), tree: "t1" };

  /** `shipped`: the tree that the quest pushed last. */
  const cases: { name: string; reviews: Review[]; shipped?: string; awaits: boolean }[] = [
    { name: "no review yet", reviews: [], awaits: true },
    { name: "a refusal, whose fix is due a review", reviews: [refused], awaits: true },
    { name: "a refusal, once another went out", reviews: [refused], shipped: "t9", awaits: true },
    { name: "minor defects to fix first", reviews: [toFix], awaits: true },
    { name: "minor defects that went out", reviews: [toFix], shipped: "t0", awaits: false },
    { name: "a failed review of a fix", reviews: [refused, lost], awaits: true },
    {
      name: "a failed review of a fix that went out",
      reviews: [refused, lost],
      shipped: "t1",
      awaits: false,
    },
    { name: "a review that let the push out", reviews: [review("ship")], awaits: false },
    { name: "a review that failed", reviews: [review("error")], awaits: false },
    { name: "a refusal that the user overruled", reviews: [review("fix", true)], awaits: false },
    { name: "as many as the quest gets", reviews: [refused, refused, refused], awaits: false },
  ];
  test.each(cases)("after $name: $awaits", ({ reviews, shipped, awaits }) => {
    const s = questState({ reviews, ...(shipped ? { shippedTree: shipped } : {}) });
    expect(awaitsRun(s, stopFacts({ checking: true }), configOf())).toBe(awaits);
  });

  test("a quest that never gets a review waits, and a stop with nothing to run doesn't", () => {
    const never = configOf({ review: { maxPerQuest: 0 } });
    expect(awaitsRun(questState(), stopFacts({ checking: true }), never)).toBe(true);
    const passed = stopFacts({ checking: true, needsCheck: false });
    expect(awaitsRun(questState(), passed, configOf())).toBe(false);
    expect(awaitsRun(questState(), stopFacts(), configOf())).toBe(false);
  });
});

describe("judged", () => {
  const join = (check: Join["check"]): Partial<QuestState> => ({
    lastJoin: { tree: "t1", check },
  });
  /** The Conductor ran no tool after the join. */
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
    // A green holds no stop back: the quest is at `build` again only after an edit at `ready`.
    { name: "green, the same tree", state: join("pass"), judged: false },
    { name: "green, another tree", state: join("pass"), tree: "t2", judged: false },
    {
      name: "green, another tree and no tool run",
      state: { ...join("pass"), ...replied },
      tree: "t2",
      judged: false,
    },
    { name: "no check, the same tree", state: join("unverified"), judged: false },
  ];

  test.each(cases)("$name: $judged", ({ state, tree = "t1", judged: expected }) => {
    expect(judged(questState(state), stopFacts({ tree }))).toBe(expected);
  });
});

describe("progressed", () => {
  test.each([
    { name: "a streak's first red", fix: 0, last: undefined, failure: "f1", progressed: true },
    { name: "a new failure", fix: 1, last: "f1", failure: "f2", progressed: true },
    { name: "the same failure", fix: 1, last: "f1", failure: "f1", progressed: false },
    { name: "no signature twice", fix: 1, last: undefined, failure: undefined, progressed: false },
  ])("$name: $progressed", ({ fix, last, failure, progressed: expected }) => {
    const s = questState({ attempts: { fix, lastFailure: last } });
    const join = joinFacts(failure === undefined ? { check: "fail" } : { check: "fail", failure });
    expect(progressed(s, join)).toBe(expected);
  });
});
