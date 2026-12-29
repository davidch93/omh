import { describe, expect, test } from "bun:test";
import { questState } from "../testing";
import { type Defect, QUEST_LIMITS, QuestStateSchema, type Review } from "./quest";
import {
  addReview,
  firstSinceWord,
  leaveMinors,
  openRefusal,
  overrule,
  reviewLeft,
} from "./reviews";

describe("a review that refuses its commit", () => {
  const refused: Review = { tree: "t1", verdict: "fix", defects: [] };
  const passed: Review = { tree: "t1", verdict: "ship", defects: [] };
  const toFix: Review = { ...passed, fixMinors: true };
  const toMain = { question: "To main?", answer: "Yes" };
  const held = { ask: "Push it", followUps: [toMain], tree: "t1", at: 5 };

  test.each([
    ["a blocking defect", refused],
    ["minor ones alone", toFix],
  ])(
    "over %s makes the prompt held at `ready` a follow-up, with what followed it and the fresh rounds that a prompt gives",
    (_, review) => {
      const s = questState({ node: "ready", followUps: ["Use tabs"], held, reopened: 3 });

      const { held: _held, ...rest } = s;
      expect(addReview(s, review)).toEqual({
        ...rest,
        followUps: ["Use tabs", "Push it", toMain],
        reviews: [review],
        reopened: 0,
      });
    }
  );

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

describe("a review whose minor defects alone refuse the push", () => {
  const review: Review = { tree: "t1", verdict: "ship", defects: [], fixMinors: true };

  test("leaves the next commit its review, until its own commit goes out", () => {
    const s = questState({ reviews: [review] });

    expect(reviewLeft(s, 2)).toBe(true);
    expect(reviewLeft(s, 1)).toBe(false);
    expect(leaveMinors(s.reviews, "t0")).toEqual([review]);
    expect(reviewLeft({ ...s, reviews: leaveMinors(s.reviews, "t1") }, 2)).toBe(false);
  });

  test("comes only as the first since the user's word, which a prompt held at `ready` is", () => {
    const held = { ask: "Push it", followUps: [], tree: "t1", at: 5 };

    expect(firstSinceWord(questState())).toBe(true);
    expect(firstSinceWord(questState({ reopened: 1 }))).toBe(false);
    expect(firstSinceWord(questState({ reopened: 1, node: "ready", held }))).toBe(true);
    expect(firstSinceWord(questState({ reviews: [{ ...review, verdict: "error" }] }))).toBe(false);
  });
});

describe("a yes to a refused commit settles its blocking defects", () => {
  const blocking = (why: string): Defect => ({ path: "a.ts", line: 1, severity: "blocking", why });
  const minor: Defect = { ...blocking("Names the old flag"), severity: "minor" };
  const refused = (tree: string, ...defects: Defect[]): Review => ({
    tree,
    verdict: "fix",
    defects,
  });
  const review = refused("t1", minor, blocking("Loses a row"));
  const other = refused("t2", blocking("Never closes"));

  test.each([
    ["this quest", { reviews: [other, review] }],
    ["an earlier one", { earlierReviews: [review, other] }],
  ])("when the refusal was in %s, once however often they say it", (_, reviews) => {
    const s = questState({ ...reviews, settled: [blocking("Settled before")] });

    const settled = overrule(s, "t1");

    expect(settled.settled).toEqual([blocking("Settled before"), blocking("Loses a row")]);
    const marked = [...settled.earlierReviews, ...settled.reviews].filter((r) => r.overruled);
    expect(marked).toEqual([{ ...review, overruled: true }]);
    expect(overrule(settled, "t1")).toBe(settled);
  });

  test("and the oldest go once the list is full", () => {
    const many = Array.from({ length: QUEST_LIMITS.defects }, (_, i) => blocking(`defect ${i}`));

    const settled = overrule(questState({ reviews: [review], settled: many }), "t1");

    expect(settled.settled).toEqual([...many.slice(1), blocking("Loses a row")]);
    expect(QuestStateSchema.parse(settled)).toEqual(settled);
  });
});
