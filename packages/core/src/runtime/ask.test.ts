import { expect, test } from "bun:test";
import { createFakeHost } from "../testing";
import { answeredNotice, choiceOf, createAsks } from "./ask";
import type { ChoiceQuestion } from "./module";

const QUESTION: ChoiceQuestion = {
  title: "the check still fails",
  text: "Still red after 3 fix rounds. The check fails:\nFAIL src/login.test.ts",
  options: [
    { id: "continue", label: "Keep fixing" },
    { id: "stop", label: "Stop here" },
  ],
};
const running = () => new AbortController().signal;

test("an option counts as its id, and a text answer as continue", () => {
  expect(choiceOf({ kind: "option", id: "continue" })).toBe("continue");
  expect(choiceOf({ kind: "option", id: "stop" })).toBe("stop");
  expect(choiceOf({ kind: "text", text: "Try the parser" })).toBe("continue");
  expect(choiceOf({ kind: "option", id: "maybe" })).toBeUndefined();
});

test("the notice names the choice in its label, and gives the Conductor the question too", () => {
  expect(answeredNotice(QUESTION, { kind: "option", id: "continue" })).toMatchInlineSnapshot(`
    {
      "label": "OMH ▸ you chose: Keep fixing",
      "text": 
    "OMH asked the user:

    Still red after 3 fix rounds. The check fails:
    FAIL src/login.test.ts

    They chose: Keep fixing"
    ,
    }
  `);
});

test("a text answer's notice carries it whole, and its label only the first line, cut", () => {
  const text = `${"Use the streaming parser instead of the DOM one, ".repeat(3)}\nand keep the old tests.`;

  const notice = answeredNotice(QUESTION, { kind: "text", text: `  ${text}  ` });

  expect(notice.label).toMatchInlineSnapshot(
    `"OMH ▸ you answered: Use the streaming parser instead of the DOM one, Use the streaming parser inste…"`
  );
  expect(notice.text).toEndWith(`They answered: ${text}`);
});

test("a blank text answer reads as the continue option", () => {
  expect(answeredNotice(QUESTION, { kind: "text", text: "  " }).label).toBe(
    "OMH ▸ you chose: Keep fixing"
  );
});

test("an answer comes back, and a dismissed question gives none", async () => {
  const { host } = createFakeHost({ ask: () => ({ kind: "option", id: "stop" }) });
  const asks = createAsks(host);

  expect(await asks.ask("s1", QUESTION, running())).toEqual({ kind: "option", id: "stop" });

  const dismissed = createAsks(createFakeHost({ ask: () => ({ kind: "dismissed" }) }).host);
  expect(await dismissed.ask("s1", QUESTION, running())).toBeUndefined();
});

test("close ends the session's open question, and its answer is dropped", async () => {
  const { host } = createFakeHost({ ask: () => new Promise(() => {}) });
  const asks = createAsks(host);

  const asked = asks.ask("s1", QUESTION, running());
  asks.close("s2");
  expect(await host.hasOpenQuestion({ id: "s1" })).toBe(true);
  asks.close("s1");

  expect(await asked).toBeUndefined();
  expect(await host.hasOpenQuestion({ id: "s1" })).toBe(false);
});

test("an answer that lands after the signal aborts is dropped", async () => {
  const controller = new AbortController();
  const { host } = createFakeHost({
    ask: () => {
      controller.abort();
      return { kind: "option", id: "continue" };
    },
  });

  expect(await createAsks(host).ask("s1", QUESTION, controller.signal)).toBeUndefined();
});
