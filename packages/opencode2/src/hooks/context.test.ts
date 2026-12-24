import { expect, test } from "bun:test";
import type { SubmitTool } from "../sessions/helpers";
import { createStub, type LogLine, logged } from "../testing";
import { createContextHook } from "./context";

const SUBMIT: SubmitTool = { description: "Your verdict.", input: { type: "object" } };
const READ = { description: "Read", input: {} };

/** A model request as the host builds it, where the project's rules allow `submit` everywhere. */
const request = (sessionID: string) => ({
  sessionID,
  agent: "critic",
  model: { providerID: "p", id: "m" },
  system: [],
  options: {},
  messages: [],
  tools: { read: READ, submit: { description: "", input: {} } },
});

/** The hook on a stub host, where only `ses_helper` is a live helper's session. */
function hooked(submitFor = (session: string) => (session === "ses_helper" ? SUBMIT : undefined)) {
  const stub = createStub();
  const lines: LogLine[] = [];
  const log = (event: string, fields?: Record<string, unknown>) => lines.push({ event, fields });
  return { stub, lines, hold: createContextHook(stub.context, { log, submitFor }) };
}

test("the host's hook is held from the first hold to the last release", async () => {
  const { stub, hold } = hooked();
  expect(stub.live()).toEqual({});

  const first = await hold();
  const second = await hold();
  expect(stub.live()).toEqual({ "session:context": 1 });

  await first();
  expect(stub.live()).toEqual({ "session:context": 1 });
  await second();
  expect(stub.live()).toEqual({});
});

test("a helper's session is offered its submit tool, and no other session is offered one", async () => {
  const { stub, hold, lines } = hooked();
  await hold();

  const helper = await stub.fire("session:context", request("ses_helper"));
  const other = await stub.fire("session:context", request("ses_other"));

  expect(helper.tools).toEqual({ read: READ, submit: SUBMIT });
  expect(Object.keys(other.tools)).toEqual(["read"]);
  expect(logged(lines, "context").map((line) => line.fields)).toEqual([
    { session: "ses_helper", messages: 0 },
    { session: "ses_other", messages: 0 },
  ]);
});

test("a failure inside the hook is logged, and leaves the request as the host built it", async () => {
  const { stub, hold, lines } = hooked(() => {
    throw new Error("boom");
  });
  await hold();

  const sent = await stub.fire("session:context", request("ses_helper"));

  expect(sent).toEqual(request("ses_helper"));
  expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["context"]);
});
