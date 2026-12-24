import { expect, test } from "bun:test";
import { interruptedEvent, stubHost, usageEvent } from "../testing";

test("a run that succeeds, fails or is interrupted has ended, whatever session it is of", async () => {
  const { stub, host } = stubHost();
  const ended: string[] = [];
  await host.onRunEnd(async (session) => {
    ended.push(session);
  });

  stub.emit({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
  stub.emit({ type: "session.execution.failed", data: { sessionID: "ses_2" } });
  stub.emit(interruptedEvent("ses_gone"));
  stub.emit(usageEvent("ses_1"));
  await stub.settle();

  expect(ended).toEqual(["ses_1", "ses_2", "ses_gone"]);
  // One of a helper that is already removed could not be asked about.
  expect(stub.calls).toEqual([]);
});
