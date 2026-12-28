import { describe, expect, test } from "bun:test";
import { configOf, frozen, fullState, questState } from "../testing";
import { firstQuest, goOn, heldQuest, newQuest, type QuestStart, questAfter } from "./new-quest";
import { type Held, QUEST_LIMITS, type QuestState, QuestStateSchema, type Review } from "./quest";
import { reviewLeft } from "./reviews";

const START: QuestStart = {
  ask: "Add a logout button",
  tree: "t9",
  node: "plan",
  at: 5_000,
  spent: { input: 90_000, cacheRead: 400_000, output: 31_000, usd: 1.25 },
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

describe("newQuest", () => {
  test("counts up and starts afresh, keeping only the receipts, the reviews and what the user said and settled", () => {
    const full = fullState();
    const next = newQuest(frozen(structuredClone(full)), START);

    expect(next).toEqual({
      ...firstQuest(full.session, START),
      quest: 4,
      earlierAsks: [
        ...full.earlierAsks,
        full.ask,
        ...full.followUps,
        "Push it",
        { question: "To main?", answer: "Yes" },
      ],
      receipts: full.receipts,
      earlierReviews: [...full.earlierReviews, ...full.reviews],
      settled: full.settled,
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

test("heldQuest starts from the held prompt, whose words then count as no earlier ones", () => {
  const prev = fullState();
  const held = prev.held as Held;
  const spent = prev.budget.seen.s1 as QuestStart["spent"];

  const next = heldQuest(frozen(structuredClone(prev)), held);

  expect(next).toEqual({
    ...newQuest(prev, { ...held, node: "build", spent }),
    earlierAsks: [...prev.earlierAsks, prev.ask, ...prev.followUps],
  });
});

describe("goOn", () => {
  const looked = { tree: "t5", toolCalls: 7 };
  const ended = { ...fullState(), node: "done", held: undefined, looked, reopened: 1 } as const;

  test("starts from where OMH last looked, with the user's words as they stand and one round spent", () => {
    const prev = { ...ended, outcome: "no-change" } as const;
    const { ask, followUps, earlierAsks } = prev;

    const next = goOn(frozen(structuredClone(prev)), 9);

    const spent = prev.budget.seen.s1 as QuestStart["spent"];
    const start: QuestStart = { ask, followUps, tree: "t5", node: "build", at: 9, spent };
    expect(next).toEqual({ ...newQuest(prev, start), earlierAsks, reopened: 2 });
    expect(QuestStateSchema.parse(next)).toEqual(next as QuestState);
  });

  test("hands on nothing from before a push", () => {
    expect(goOn({ ...ended, outcome: "shipped" }, 9)?.earlierAsks).toEqual([]);
  });

  test("starts none where OMH keeps no look, nor at a push once the rounds are spent", () => {
    expect(goOn({ ...ended, looked: undefined }, 9)).toBeUndefined();

    const cfg = configOf({ fix: { maxRounds: 3 } });
    const spent = [2, 3].map((reopened) => questAfter({ ...ended, reopened }, cfg, 9)?.reopened);
    expect(spent).toEqual([3, undefined]);
  });
});
