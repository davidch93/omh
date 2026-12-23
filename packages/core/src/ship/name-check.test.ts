import { describe, expect, test } from "bun:test";
import type { UnnamedCheck } from "../gate/check";
import { keptFile, readKept } from "../gate/kept-check";
import { receipts } from "../gate/receipts";
import { type Answer, NoticeSchema, type Question, QuestionSchema } from "../host/types";
import { ran, type Started, shell, startOnFake, userPrompt } from "../testing";
import { createNameCheck, whichCheck } from "./name-check";

const UNNAMED: UnnamedCheck = { kind: "unnamed", offered: [] };
const live = () => new AbortController().signal;
const typed = (text: string): Answer => ({ kind: "text", text });
const picked = (id: string): Answer => ({ kind: "option", id });

/** OMH with a quest in `s1`, whose user gives `answers`, one per question. */
async function asking(...answers: Answer[]): Promise<Started> {
  const omh = await startOnFake({
    modules: [receipts],
    now: () => 7_000,
    script: { ask: () => answers.shift() ?? { kind: "dismissed" } },
  });
  await omh.driver.emitUserPrompt(userPrompt("Push the branch"));
  return omh;
}

const questions = (omh: Started): Question[] =>
  omh.driver.calls.flatMap((call) => (call.method === "ask" ? [call.args[1]] : []));
/** What OMH posted, with its own directory named `<dir>`. */
const notices = (omh: Started) =>
  omh.driver.calls.flatMap((call) => {
    if (call.method !== "postNotice") return [];
    const { label, text } = NoticeSchema.parse(call.args[1]);
    return [{ label: label.replace(omh.ctx.dir, "<dir>"), text }];
  });

describe("the question", () => {
  test("says what OMH does with the answer, and has a way on for a user who names no command", () => {
    const question = whichCheck([]);
    expect(question).toMatchInlineSnapshot(`
      {
        "options": [
          {
            "id": "push",
            "label": "Push this once without a check",
          },
          {
            "id": "none",
            "label": "No check in this project",
          },
          {
            "id": "cancel",
            "label": "Don't push",
          },
        ],
        "text": "Which command checks this project? OMH runs it at the repo's root before each push, and keeps your answer for this repo. Type it, or pick one.",
        "title": "a push needs this project's check",
      }
    `);
    expect(QuestionSchema.parse(question)).toEqual(question);
  });

  test("offers a section's commands one by one, 3 at most, and says how to name more than one", () => {
    const offered = ["npm ci", "npm test", "npm run lint", "npm run build"];
    const question = whichCheck(offered);
    expect(question.text).toMatchInlineSnapshot(
      `"Which command checks this project? OMH runs it at the repo's root before each push, and keeps your answer for this repo. Type it, or pick one. To run several, type them joined by \`&&\`."`
    );
    expect(question.options.map(({ label }) => label)).toMatchInlineSnapshot(`
      [
        "Push this once without a check",
        "npm ci",
        "npm test",
        "npm run lint",
        "No check in this project",
        "Don't push",
      ]
    `);
  });

  test("keeps nothing on its first option, which a bare Enter picks", async () => {
    for (const offered of [[], ["npm ci", "npm test"]]) {
      const [first] = whichCheck(offered).options;
      await using omh = await asking(picked(first?.id ?? ""));
      const check: UnnamedCheck = { kind: "unnamed", offered };

      expect(await createNameCheck(omh.ctx)("s1", check, live())).toEqual({ kind: "once" });
      expect(await readKept(omh.ctx.dir)).toBeUndefined();
    }
  });

  test("says why the command that is named, or the one just typed, can't be the check", () => {
    expect(whichCheck([], "npm test || true").text).toMatchInlineSnapshot(
      `"OMH can't take \`npm test || true\` as the check: its exit code doesn't say whether it passed. Which command checks this project? OMH runs it at the repo's root before each push, and keeps your answer for this repo. Type it, or pick one."`
    );
    expect(whichCheck([], "npm test ||\n  true").text).toContain("`npm test || true`");
  });
});

describe("the answer", () => {
  test("a command typed is kept for the repo, and both the user and the Conductor hear of it", async () => {
    await using omh = await asking(typed("  npm test 2>&1 | tail -20\n"));
    const nameCheck = createNameCheck(omh.ctx);

    expect(await nameCheck("s1", UNNAMED, live())).toEqual({ kind: "kept" });

    expect(await readKept(omh.ctx.dir)).toBe("npm test");
    expect(await Bun.file(keptFile(omh.ctx.dir)).json()).toMatchObject({ at: 7_000 });
    expect(notices(omh)).toMatchInlineSnapshot(`
      [
        {
          "label": "OMH ▸ this repo's check is now npm test",
          "text": "The user named the command that checks this project: \`npm test\`. OMH keeps their answer for this repo, and a run of that command counts as the check from now on.",
        },
      ]
    `);
  });

  test("a command picked is kept as one typed is", async () => {
    await using omh = await asking(picked("npm test"));
    const offers: UnnamedCheck = { kind: "unnamed", offered: ["npm ci", "npm test"] };

    expect(await createNameCheck(omh.ctx)("s1", offers, live())).toEqual({ kind: "kept" });
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test.each([picked("none"), typed("none")])(
    "that there is no check is kept too, and the user hears where: %p",
    async (answer) => {
      await using omh = await asking(answer);

      expect(await createNameCheck(omh.ctx)("s1", UNNAMED, live())).toEqual({ kind: "kept" });

      expect(await readKept(omh.ctx.dir)).toBeNull();
      expect(notices(omh)).toMatchInlineSnapshot(`
        [
          {
            "label": "OMH ▸ no check in this repo from now on: your answer is in <dir>/check.json",
            "text": "The user said that this project has no check, so OMH asks for none before a push.",
          },
        ]
      `);
    }
  );

  test("to push this once keeps nothing and says nothing", async () => {
    await using omh = await asking(picked("push"), typed("push"));
    const nameCheck = createNameCheck(omh.ctx);

    for (const _ of ["picked", "typed"]) {
      expect(await nameCheck("s1", UNNAMED, live())).toEqual({ kind: "once" });
    }
    expect(await readKept(omh.ctx.dir)).toBeUndefined();
    expect(notices(omh)).toEqual([]);
  });

  test.each([picked("cancel"), typed("cancel"), { kind: "dismissed" } as const])(
    "%p holds the push and keeps nothing",
    async (answer) => {
      await using omh = await asking(answer);
      const { text: question } = whichCheck([]);

      expect(await createNameCheck(omh.ctx)("s1", UNNAMED, live())).toEqual({
        kind: "refused",
        question,
        answer,
      });
      expect(await readKept(omh.ctx.dir)).toBeUndefined();
      expect(notices(omh)).toEqual([]);
    }
  );

  test("that can hide its exit code is asked about once more, with the reason", async () => {
    await using omh = await asking(typed("npm test || true"), typed("npm test"));

    expect(await createNameCheck(omh.ctx)("s1", UNNAMED, live())).toEqual({ kind: "kept" });

    expect(questions(omh)).toEqual([whichCheck([]), whichCheck([], "npm test || true")]);
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test("that can hide it twice holds the push, with the user's words", async () => {
    const answers = [typed("npm test || true"), typed("npm test; true")] as const;
    await using omh = await asking(...answers);

    expect(await createNameCheck(omh.ctx)("s1", UNNAMED, live())).toEqual({
      kind: "refused",
      question: whichCheck([], "npm test || true").text,
      answer: answers[1],
    });
    expect(questions(omh)).toHaveLength(2);
    expect(await readKept(omh.ctx.dir)).toBeUndefined();
  });

  test("drops the quest's receipts, which are from an earlier check", async () => {
    await using omh = await asking(typed("npm test"));
    await using other = await startOnFake({ modules: [receipts], options: { check: "make" } });
    await other.driver.emitUserPrompt(userPrompt("Push the branch"));
    await ran(other, shell(other, "make"));
    const held = (await other.ctx.runner.read("s1"))?.receipts ?? [];
    expect(held).toHaveLength(1);
    await omh.ctx.runner.update("s1", (state) => ({ ...state, receipts: held }));

    await createNameCheck(omh.ctx)("s1", UNNAMED, live());

    expect((await omh.ctx.runner.read("s1"))?.receipts).toEqual([]);
  });
});

test("two pushes at once share the question, and another session has its own", async () => {
  await using omh = await asking(typed("npm test"), picked("push"));
  const nameCheck = createNameCheck(omh.ctx);

  const named = await Promise.all([
    nameCheck("s1", UNNAMED, live()),
    nameCheck("s1", UNNAMED, live()),
    nameCheck("s2", UNNAMED, live()),
  ]);

  expect(named).toEqual([{ kind: "kept" }, { kind: "kept" }, { kind: "once" }]);
  expect(questions(omh)).toHaveLength(2);
  expect(notices(omh)).toHaveLength(1);
});

test("an answer that comes as the call is dropped is none", async () => {
  const call = new AbortController();
  await using omh = await startOnFake({
    script: {
      ask: () => {
        call.abort();
        return typed("npm test");
      },
    },
  });

  expect(await createNameCheck(omh.ctx)("s1", UNNAMED, call.signal)).toEqual({
    kind: "aborted",
    question: whichCheck([]).text,
    answer: { kind: "dismissed" },
  });
  expect(await readKept(omh.ctx.dir)).toBeUndefined();
  expect(notices(omh)).toEqual([]);
});
