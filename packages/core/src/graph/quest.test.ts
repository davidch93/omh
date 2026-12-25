import { describe, expect, test } from "bun:test";
import { fullState, questState } from "../testing";
import { passing, QUEST_LIMITS, type QuestState, QuestStateSchema, type Receipt } from "./quest";

const FULL = fullState();

const receipt = (tree: string, exit: number | null = 0): Receipt => ({
  ...{ command: "bun run check", exit, tree, tail: "", ms: 4_210, at: 1_000, by: "agent" },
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

test("passing: a receipt with exit 0 for exactly that tree", () => {
  const receipts = [receipt("t1"), receipt("t2", 1), receipt("t3", null)];
  const state = questState({ receipts });

  expect(passing(state, "t1")?.exit).toBe(0);
  for (const tree of ["t2", "t3", "t4"]) expect(passing(state, tree)).toBeUndefined();
});
