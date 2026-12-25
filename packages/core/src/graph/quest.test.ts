import { describe, expect, test } from "bun:test";
import { frozen, questState } from "../testing";
import {
  addReview,
  firstQuest,
  newQuest,
  openRefusal,
  overrule,
  passing,
  QUEST_LIMITS,
  type QuestStart,
  type QuestState,
  QuestStateSchema,
  type Receipt,
  type Review,
  reviewLeft,
  withAnswers,
  withFollowUp,
  withHeldFollowUp,
} from "./quest";

const receipt = (tree: string, overrides: Partial<Receipt> = {}): Receipt => ({
  command: "bun run check",
  exit: 0,
  tree,
  tail: "12 pass\n0 fail\n",
  ms: 4_210,
  at: 1_000,
  by: "agent",
  callId: "m1/c1",
  ...overrides,
});

/** What a session has spent. */
const SPENT = { input: 90_000, cacheRead: 400_000, output: 30_000, usd: 1.25 };

/** Every field set, optional ones included. */
const FULL = questState({
  quest: 3,
  followUps: ["Also keep the old flag working", { question: "Rename the flag?", answer: "No" }],
  node: "verify",
  readyTree: "t2",
  lastJoin: { tree: "t2", check: "pass", toolCalls: 38 },
  shells: 1,
  reopened: 2,
  outcome: "ready",
  receipts: [receipt("t1"), receipt("t2", { exit: null, by: "omh", tail: "" })],
  reviews: [
    {
      tree: "t1",
      verdict: "fix",
      defects: [{ path: "src/login.ts", line: 12, severity: "blocking", why: "Drops the flag" }],
      overruled: true,
    },
  ],
  attempts: { fix: 2, lastFailure: "9f1c" },
  budget: {
    tokens: 120_000,
    usd: 1.25,
    seen: {
      s1: SPENT,
      "critic-1": { input: 20_000, cacheRead: 0, output: 1_500, usd: 0.1 },
    },
  },
  stats: {
    startedAt: 1,
    toolCalls: 40,
    editCalls: 6,
    firstEditAt: 2,
    toolMs: 95_000,
    steps: 31,
    readyAt: 900_000,
  },
  question: "escalation",
  held: {
    ask: "Push it",
    followUps: [{ question: "To main?", answer: "Yes" }],
    tree: "t2",
    at: 901_000,
  },
  shippedTree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  shippedWork: "t3",
});

/** `state` with the value at `path` replaced. */
function withValue(state: QuestState, path: readonly (string | number)[], value: unknown): unknown {
  const copy: unknown = structuredClone(state);
  let target = copy as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) target = target[key] as Record<string | number, unknown>;
  target[path.at(-1) as string | number] = value;
  return copy;
}

describe("QuestStateSchema", () => {
  test("parses a full state unchanged", () => {
    expect(QuestStateSchema.parse(FULL)).toEqual(FULL);
  });

  test("rejects an unknown node", () => {
    expect(QuestStateSchema.safeParse({ ...FULL, node: "review" }).success).toBe(false);
  });

  test("rejects another version", () => {
    expect(QuestStateSchema.safeParse({ ...FULL, v: 2 }).success).toBe(false);
  });

  const COUNTS = [
    ["attempts", "fix"],
    ["budget", "tokens"],
    ["budget", "seen", "s1", "input"],
    ["stats", "toolCalls"],
    ["stats", "toolMs"],
    ["stats", "steps"],
    ["receipts", 0, "ms"],
    ["reviews", 0, "defects", 0, "line"],
  ];

  test.each(COUNTS.map((path) => [path]))("rejects a negative count at %p", (path) => {
    expect(QuestStateSchema.safeParse(withValue(FULL, path, -1)).success).toBe(false);
  });

  test("rejects a quest number below 1", () => {
    expect(QuestStateSchema.safeParse({ ...FULL, quest: 0 }).success).toBe(false);
  });

  test("keeps a tail of 4,096 characters, not UTF-16 units, and rejects a longer one", () => {
    // Two units each, so a writer may cut by characters without `save` refusing the tail.
    const tail = (chars: number) => withValue(FULL, ["receipts", 0, "tail"], "🔥".repeat(chars));

    expect(QuestStateSchema.safeParse(tail(QUEST_LIMITS.tailChars)).success).toBe(true);
    expect(QuestStateSchema.safeParse(tail(QUEST_LIMITS.tailChars + 1)).success).toBe(false);
  });

  test.each([
    [["receipts"], Array(QUEST_LIMITS.receipts + 1).fill(FULL.receipts[0])],
    [["followUps"], Array(QUEST_LIMITS.followUps + 1).fill("more")],
    [["followUps", 0], "x".repeat(QUEST_LIMITS.followUpChars + 1)],
    [["followUps", 1, "question"], "x".repeat(QUEST_LIMITS.followUpChars + 1)],
    [["followUps", 1, "answer"], "x".repeat(QUEST_LIMITS.followUpChars + 1)],
    [["held", "followUps"], Array(QUEST_LIMITS.followUps + 1).fill("more")],
    [["reviews", 0, "defects"], Array(QUEST_LIMITS.defects + 1).fill(FULL.reviews[0]?.defects[0])],
    [["reviews", 0, "defects", 0, "why"], "x".repeat(QUEST_LIMITS.whyChars + 1)],
  ])("rejects %p past its cap", (path, value) => {
    expect(QuestStateSchema.safeParse(withValue(FULL, path, value)).success).toBe(false);
  });
});

const START: QuestStart = {
  ask: "Add a logout button",
  tree: "t9",
  node: "plan",
  at: 5_000,
  spent: { ...SPENT, output: 31_000 },
};

describe("firstQuest", () => {
  test("starts quest 1 at the given node, tree, time and totals, and parses", () => {
    const state = firstQuest("s7", START);

    expect(state).toMatchObject({
      v: 1,
      session: "s7",
      quest: 1,
      ask: "Add a logout button",
      node: "plan",
      startTree: "t9",
      stats: {
        startedAt: 5_000,
        toolCalls: 0,
        editCalls: 0,
        toolMs: 0,
        steps: 0,
      },
      budget: { tokens: 0, usd: 0, seen: { s7: START.spent } },
    });
    expect(QuestStateSchema.parse(state)).toEqual(state);
  });
});

test("passing: a receipt with exit 0 for exactly that tree", () => {
  const receipts = [receipt("t1"), receipt("t2", { exit: 1 }), receipt("t3", { exit: null })];
  const state = questState({ receipts });

  expect(passing(state, "t1")?.exit).toBe(0);
  for (const tree of ["t2", "t3", "t4"]) expect(passing(state, tree)).toBeUndefined();
});

describe("newQuest", () => {
  test("counts up and starts afresh, keeping only the receipts, the reviews and what the user said", () => {
    const next = newQuest(frozen(structuredClone(FULL)), START);

    expect(next).toEqual({
      ...firstQuest(FULL.session, START),
      quest: 4,
      earlierAsks: [
        FULL.ask,
        ...FULL.followUps,
        "Push it",
        { question: "To main?", answer: "Yes" },
      ],
      receipts: FULL.receipts,
      earlierReviews: FULL.reviews,
    });
  });

  test("keeps the latest reviews of commits that never went out, and counts none as its own", () => {
    const review = (tree: string, verdict: Review["verdict"] = "ship"): Review => ({
      ...{ tree, verdict, defects: [] },
    });
    const earlierReviews = ["t1", "t2", "t3", "t4"].map((tree) => review(tree));
    const reviews = [review("t5", "error"), review("t6"), review("t7", "fix"), review("t8", "fix")];

    const next = newQuest(questState({ earlierReviews, reviews, shippedTree: "t8" }), START);

    const kept = next.earlierReviews.map(({ tree }) => tree);
    expect(kept).toEqual(["t2", "t3", "t4", "t6", "t7"]);
    expect(reviewLeft(next, 1)).toBe(true);
    expect(QuestStateSchema.parse(next)).toEqual(next);
  });

  describe("keeps what the user said since the session's last push", () => {
    const answer = { question: "Keep the old name?", answer: "Yes" };
    const held = { ask: "Leave the footer", followUps: ["For now"], tree: "t2", at: 2 };
    const followUps = ["Without CSV", answer];
    const said = { ask: "Export it", followUps, earlierAsks: ["Name it"], held };
    const all = ["Name it", "Export it", ...followUps, held.ask, ...held.followUps];

    test.each([
      ["closed by a prompt to the plan agent", undefined, all],
      ["that the user stopped", "abandoned", all],
      ["that changed nothing", "no-change", all],
      ["that shipped, which takes them all out", "shipped", []],
    ] as const)("after a quest %s", (_, outcome, kept) => {
      expect(newQuest(questState({ ...said, outcome }), START).earlierAsks).toEqual([...kept]);
    });

    test("within the caps, the latest first to stay", () => {
      const many = Array.from({ length: QUEST_LIMITS.followUps }, (_, i) => `prompt ${i}`);
      const ask = "x".repeat(QUEST_LIMITS.followUpChars + 1);
      const next = newQuest(questState({ ask, followUps: [], earlierAsks: many }), START);
      expect(next.earlierAsks).toEqual([...many.slice(1), ask.slice(1)]);
      expect(QuestStateSchema.parse(next)).toEqual(next);
    });
  });
});

describe("what the user says after the ask", () => {
  const first = { question: "Keep the old name?", answer: "Yes" };
  const second = { question: "With the year?", answer: "No" };
  const held = { ask: "Now a footer", followUps: [], tree: "t1", at: 5 };

  test("is one list of prompts and answers, in the order they came", () => {
    const answered = withAnswers(questState({ followUps: ["Use tabs"] }), [first]);

    const s = withAnswers(withFollowUp(answered, "Drop the old name after all"), [second]);

    expect(s.followUps).toEqual(["Use tabs", first, "Drop the old name after all", second]);
  });

  test("gives fresh rounds in a prompt, and none in an answer", () => {
    const s = questState({ reopened: 2, attempts: { fix: 1, lastFailure: "f1" } });

    expect(withAnswers(s, [first])).toEqual({ ...s, followUps: [first] });
    expect(withFollowUp(s, "Go on")).toMatchObject({ reopened: 0, attempts: { fix: 0 } });
  });

  test("goes with the prompt held at `ready`, or at `done` after a push", () => {
    for (const node of ["ready", "done"] as const) {
      const s = questState({ node, held });
      expect(withAnswers(s, [first])).toEqual({ ...s, held: { ...held, followUps: [first] } });
    }
  });

  test("follows the held prompt in a second one too, which gives the next quest its time and not its tree", () => {
    const answered = { ...held, followUps: [second] };
    const s = questState({ node: "ready", held: answered });

    expect(withHeldFollowUp(s, answered, "Go on", 9)).toEqual({
      ...s,
      held: { ...held, followUps: [second, "Go on"], at: 9 },
    });
  });

  test("adds nothing with no answer, or once the quest is done with no prompt held", () => {
    const build = questState();
    const done = questState({ node: "done" });

    expect(withAnswers(build, [])).toBe(build);
    expect(withAnswers(done, [first])).toBe(done);
  });

  test("drops the oldest past the cap, and cuts each text between characters", () => {
    const full = Array.from({ length: QUEST_LIMITS.followUps }, (_, i) => `prompt ${i}`);
    const long = "🔥".repeat(QUEST_LIMITS.followUpChars);
    const latest = [...full.slice(1), { question: long, answer: long }];
    const answered = [{ question: `${long}🔥`, answer: `${long}🔥` }];

    expect(withAnswers(questState({ followUps: full }), answered).followUps).toEqual(latest);
    const prompted = { ...held, followUps: full };
    const s = questState({ held: prompted });
    expect(withAnswers(s, answered).held?.followUps).toEqual(latest);
    const { held: after } = withHeldFollowUp(s, prompted, `${long}🔥`, 5);
    expect(after?.followUps).toEqual([...full.slice(1), long]);
  });
});

describe("a review that refuses its commit", () => {
  const refused: Review = { tree: "t1", verdict: "fix", defects: [] };
  const passed: Review = { tree: "t1", verdict: "ship", defects: [] };
  const toMain = { question: "To main?", answer: "Yes" };
  const held = { ask: "Push it", followUps: [toMain], tree: "t1", at: 5 };

  test("makes the prompt held at `ready` a follow-up, with what followed it and the fresh rounds that a prompt gives", () => {
    const s = questState({ node: "ready", followUps: ["Use tabs"], held, reopened: 3 });

    const { held: _, ...rest } = s;
    expect(addReview(s, refused)).toEqual({
      ...rest,
      followUps: ["Use tabs", "Push it", toMain],
      reviews: [refused],
      reopened: 0,
    });
  });

  test("leaves a prompt held at `done`, which asks for the next quest, as a pass does at `ready`", () => {
    const done = questState({ node: "done", held });
    const ready = questState({ node: "ready", held });

    expect(addReview(done, refused)).toEqual({ ...done, reviews: [refused] });
    expect(addReview(ready, passed)).toEqual({ ...ready, reviews: [passed] });
  });

  test("is overruled by a yes to its own commit alone, and is open until then", () => {
    const s = questState({ reviews: [passed, refused] });

    expect(openRefusal(s)).toBe(refused);
    expect(overrule(s, "t2")).toBe(s);
    const settled = overrule(s, "t1");
    expect(settled.reviews).toEqual([passed, { ...refused, overruled: true }]);
    expect(openRefusal(settled)).toBeUndefined();
  });
});
