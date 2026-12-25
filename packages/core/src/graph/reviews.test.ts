import { describe, expect, test } from "bun:test";
import { questState } from "../testing";
import type { Review } from "./quest";
import { addReview, openRefusal, overrule } from "./reviews";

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
