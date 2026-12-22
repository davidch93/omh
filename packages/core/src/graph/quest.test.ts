import { describe, expect, test } from "bun:test";
import { questState } from "../testing";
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
  followUps: ["Also keep the old flag working"],
  depth: "deep",
  node: "verify",
  readyTree: "t2",
  lastJoin: { tree: "t2", check: "pass", critic: "skipped", toolCalls: 38 },
  shells: 1,
  reopened: 2,
  plan: {
    file: "/home/me/.opencode/plan/fix-login.md",
    inTree: false,
    steps: [
      { text: "Reproduce the bug", accept: "a failing test", done: true },
      { text: "Fix it", done: false },
    ],
    approved: true,
    stops: 1,
  },
  outcome: "ready",
  receipts: [receipt("t1"), receipt("t2", { exit: null, by: "omh", tail: "" })],
  guardFlags: [{ kind: "test-skipped", path: "src/login.test.ts", detail: "+1 skip" }],
  reviews: [
    {
      tree: "t1",
      verdict: "fix",
      defects: [{ path: "src/login.ts", line: 12, severity: "blocking", why: "Drops the flag" }],
      overruled: true,
    },
  ],
  forceReview: true,
  nudged: true,
  attempts: { fix: 2, diagnosed: true, lastFailure: "9f1c" },
  found: [{ session: "scout-1", text: "Login reads the flag once.", anchors: ["src/login.ts:4"] }],
  budget: {
    tokens: 120_000,
    usd: 1.25,
    ms: 300_000,
    warned: true,
    extended: 1,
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
  held: { ask: "Push it", tree: "t2", at: 901_000 },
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
    ["plan", "stops"],
    ["budget", "tokens"],
    ["budget", "extended"],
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
    [["guardFlags"], Array(QUEST_LIMITS.guardFlags + 1).fill(FULL.guardFlags[0])],
    [["guardFlags", 0, "detail"], "x".repeat(QUEST_LIMITS.guardDetailChars + 1)],
    [["reviews", 0, "defects"], Array(QUEST_LIMITS.defects + 1).fill(FULL.reviews[0]?.defects[0])],
    [["reviews", 0, "defects", 0, "why"], "x".repeat(QUEST_LIMITS.whyChars + 1)],
    [["found"], Array(QUEST_LIMITS.found + 1).fill(FULL.found[0])],
    [["found", 0, "text"], "x".repeat(QUEST_LIMITS.foundChars + 1)],
    [["found", 0, "anchors"], Array(QUEST_LIMITS.anchors + 1).fill("src/a.ts:1")],
  ])("rejects %p past its cap", (path, value) => {
    expect(QuestStateSchema.safeParse(withValue(FULL, path, value)).success).toBe(false);
  });

  test("rejects a plan with no step", () => {
    expect(QuestStateSchema.safeParse(withValue(FULL, ["plan", "steps"], [])).success).toBe(false);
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
      depth: "direct",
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
  test("counts up and starts afresh, keeping only the receipts", () => {
    const next = newQuest(deepFreeze(structuredClone(FULL)), START);

    expect(next).toEqual({
      ...firstQuest(FULL.session, START),
      quest: 4,
      receipts: FULL.receipts,
    });
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

describe("a review that refuses its commit", () => {
  const refused: Review = { tree: "t1", verdict: "fix", defects: [] };
  const passed: Review = { tree: "t1", verdict: "ship", defects: [] };
  const held = { ask: "Push it", tree: "t1", at: 5 };

  test("makes the prompt held at `ready` a follow-up, with the fresh rounds that a prompt gives", () => {
    const s = questState({ node: "ready", followUps: ["Use tabs"], held, reopened: 3 });

    const { held: _, ...rest } = s;
    const followUps = ["Use tabs", "Push it"];
    expect(addReview(s, refused)).toEqual({ ...rest, followUps, reviews: [refused], reopened: 0 });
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
