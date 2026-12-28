import { describe, expect, test } from "bun:test";
import { questState } from "../testing";
import { QUEST_LIMITS } from "./quest";
import { withAnswers, withFollowUp, withHeldFollowUp } from "./said";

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

  test("adds nothing with no answer", () => {
    const build = questState();

    expect(withAnswers(build, [])).toBe(build);
  });

  test("is kept once the quest is done too, for the one that its work may go on in", () => {
    const done = questState({ node: "done", followUps: ["Use tabs"] });

    expect(withAnswers(done, [first]).followUps).toEqual(["Use tabs", first]);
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
