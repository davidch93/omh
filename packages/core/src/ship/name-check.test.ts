import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keptFile, readKept } from "../gate/kept-check";
import { receipts } from "../gate/receipts";
import { type Answer, NoticeSchema, type Question, QuestionSchema } from "../host/types";
import { type Started, startOnFake, userPrompt } from "../testing";
import { createNameCheck, whichCheck } from "./name-check";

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

      expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "once" });
      expect(await readKept(omh.ctx.dir)).toBeUndefined();
    }
  });

  test("says why the command that is named, or the one just typed, can't be the check", () => {
    expect(whichCheck([], "npm test || true").text).toMatchInlineSnapshot(
      `"OMH can't take \`npm test || true\` as the check: its exit code doesn't say whether it passed. Which command checks this project? OMH runs it at the repo's root before each push, and keeps your answer for this repo. Type it, or pick one."`
    );
    expect(whichCheck([], "npm test ||\n  true").text).toContain("`npm test || true`");
    const message = "Not yet.\nFirst fix the test that fails, then tell me what the check is here.";
    expect(whichCheck([], message).text).toStartWith(
      "OMH can't take `Not yet. First fix the test that fails, then tell me what t…` as the check"
    );
  });
});

describe("the answer", () => {
  test("a command typed is kept for the repo, and both the user and the Conductor hear of it", async () => {
    await using omh = await asking(typed("  npm test 2>&1 | tail -20\n"));
    const nameCheck = createNameCheck(omh.ctx);

    expect(await nameCheck("s1", live())).toEqual({ kind: "kept" });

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

  test("a command typed in backticks is kept without them", async () => {
    await using omh = await asking(typed("`npm test`"));
    expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "kept" });
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test("a command picked from the project's section is kept as one typed is", async () => {
    await using omh = await asking(picked("npm test"));
    const section = "## Checks\n\nRun `npm ci`, then `npm test`.\n";
    await writeFile(join(omh.repo.path, "AGENTS.md"), section);
    expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "kept" });
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test.each([picked("none"), typed("None"), typed("no check in this project")])(
    "that there is no check is kept too, and the user hears where: %p",
    async (answer) => {
      await using omh = await asking(answer);

      expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "kept" });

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

  test.each([picked("push"), typed("Push"), typed("push this once without a check")])(
    "to push this once keeps nothing and says nothing: %p",
    async (answer) => {
      await using omh = await asking(answer);

      expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "once" });

      expect(await readKept(omh.ctx.dir)).toBeUndefined();
      expect(notices(omh)).toEqual([]);
    }
  );

  test.each([
    picked("cancel"),
    typed("Cancel"),
    typed("don't push"),
    { kind: "dismissed" } as const,
  ])("%p holds the push and keeps nothing", async (answer) => {
    await using omh = await asking(answer);
    const { text: question } = whichCheck([]);

    expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({
      kind: "refused",
      question,
      answer,
    });
    expect(await readKept(omh.ctx.dir)).toBeUndefined();
    expect(notices(omh)).toEqual([]);
  });

  test("that can hide its exit code is asked about once more, with the reason", async () => {
    await using omh = await asking(typed("npm test || true"), typed("npm test"));

    expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({ kind: "kept" });

    expect(questions(omh)).toEqual([whichCheck([]), whichCheck([], "npm test || true")]);
    expect(await readKept(omh.ctx.dir)).toBe("npm test");
  });

  test("that can hide it twice holds the push, with the user's words", async () => {
    const answers = [typed("npm test || true"), typed("npm test; true")] as const;
    await using omh = await asking(...answers);

    expect(await createNameCheck(omh.ctx)("s1", live())).toEqual({
      kind: "refused",
      question: whichCheck([], "npm test || true").text,
      answer: answers[1],
    });
    expect(questions(omh)).toHaveLength(2);
    expect(await readKept(omh.ctx.dir)).toBeUndefined();
  });
});

test("two pushes at once share the question, and another session has its own", async () => {
  const both = Promise.withResolvers<Answer>();
  let open = 0;
  await using omh = await startOnFake({
    script: {
      ask: () => {
        open += 1;
        if (open === 2) both.resolve(picked("push"));
        return both.promise;
      },
    },
  });
  const nameCheck = createNameCheck(omh.ctx);

  const named = await Promise.all([
    nameCheck("s1", live()),
    nameCheck("s1", live()),
    nameCheck("s2", live()),
  ]);

  expect(named).toEqual([{ kind: "once" }, { kind: "once" }, { kind: "once" }]);
  expect(questions(omh)).toHaveLength(2);
});

test("a push that comes to the question once another one's answer is kept asks nothing", async () => {
  await using omh = await asking(typed("npm test"), picked("cancel"));
  const nameCheck = createNameCheck(omh.ctx);

  expect(await nameCheck("s1", live())).toEqual({ kind: "kept" });
  expect(await nameCheck("s1", live())).toEqual({ kind: "kept" });

  expect(questions(omh)).toHaveLength(1);
  expect(await readKept(omh.ctx.dir)).toBe("npm test");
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

  expect(await createNameCheck(omh.ctx)("s1", call.signal)).toEqual({
    kind: "aborted",
    question: whichCheck([]).text,
    answer: { kind: "dismissed" },
  });
  expect(await readKept(omh.ctx.dir)).toBeUndefined();
  expect(notices(omh)).toEqual([]);
});
