import { expect, test } from "bun:test";
import type { Answer, Question } from "@omh/core";
import { createStub, replyForm, type Stub, stubHost } from "../testing";
import { createAsk } from "./ask";
import { createEvents } from "./events";

const question: Question = {
  title: "a push needs your answer",
  text: "Ship without the check?",
  options: [
    { id: "ship", label: "Ship it" },
    { id: "wait", label: "Run the check first" },
  ],
};

async function asking(signal = new AbortController().signal) {
  const { stub, host } = stubHost();
  const answer = host.ask({ id: "ses_1" }, question, { signal });
  await stub.settle();
  const [formID] = stub.forms.keys();
  if (!formID) throw new Error("no form");
  return { stub, answer, formID };
}

test("asks with one form field, offering each option and the user's own text", async () => {
  const { stub, answer, formID } = await asking();
  expect(stub.callsOf("session.form.create")).toEqual([
    {
      sessionID: "ses_1",
      title: "OMH: a push needs your answer",
      metadata: { source: "omh" },
      fields: [
        {
          key: "answer",
          description: "Ship without the check?",
          type: "string",
          required: true,
          custom: true,
          options: [
            { value: "ship", label: "Ship it" },
            { value: "wait", label: "Run the check first" },
          ],
        },
      ],
    },
  ]);
  replyForm(stub, formID, { answer: "wait" });
  expect(await answer).toEqual({ kind: "option", id: "wait" });
});

test("an answer that is no option is the user's text", async () => {
  const { stub, answer, formID } = await asking();
  replyForm(stub, formID, { answer: "Only the unit tests" });
  expect(await answer).toEqual({ kind: "text", text: "Only the unit tests" });
});

test("a form the user closed is dismissed", async () => {
  const { stub, answer, formID } = await asking();
  stub.emit({ type: "form.replied", data: { id: "frm_other", sessionID: "ses_1", answer: {} } });
  stub.emit({ type: "form.cancelled", data: { id: formID, sessionID: "ses_1" } });
  expect(await answer).toEqual({ kind: "dismissed" });
  expect(stub.callsOf("session.form.cancel")).toEqual([]);
});

test("on abort the form is cancelled and the question dismissed", async () => {
  const controller = new AbortController();
  const { stub, answer, formID } = await asking(controller.signal);
  controller.abort();
  expect(await answer).toEqual({ kind: "dismissed" });
  expect(stub.callsOf("session.form.cancel")).toEqual([{ sessionID: "ses_1", formID }]);
  expect(stub.live()).toEqual({});
});

test("a signal already aborted asks nothing", async () => {
  const { stub, host } = stubHost();
  const controller = new AbortController();
  controller.abort();
  const answer: Answer = await host.ask({ id: "ses_1" }, question, { signal: controller.signal });
  expect(answer).toEqual({ kind: "dismissed" });
  expect(stub.calls).toEqual([]);
});

test("a signal that aborts while the answer's listener is added asks nothing", async () => {
  const stub = createStub();
  const listen = createEvents(stub.context, () => {});
  const controller = new AbortController();
  const ask = createAsk(stub.context.session.form, async (listener) => {
    const release = await listen(listener);
    controller.abort();
    return release;
  });
  const answer = await ask({ id: "ses_1" }, question, { signal: controller.signal });
  expect(answer).toEqual({ kind: "dismissed" });
  expect(stub.calls).toEqual([]);
  expect(stub.live()).toEqual({});
});

test("an answer given before the stream saw the form still counts", async () => {
  const { stub, host } = stubHost();
  const create = stub.context.session.form.create;
  (stub.context.session.form as { create: unknown }).create = async (input: never) => {
    const form = await create(input);
    answerSilently(stub, form.id, { answer: "ship" });
    return form;
  };
  const answer = await host.ask({ id: "ses_1" }, question, {
    signal: new AbortController().signal,
  });
  expect(answer).toEqual({ kind: "option", id: "ship" });
});

function answerSilently(stub: Stub, formID: string, answer: unknown) {
  const form = stub.forms.get(formID);
  if (form) form.state = { status: "answered", answer };
}
