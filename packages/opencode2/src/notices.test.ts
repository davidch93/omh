import { describe, expect, test } from "bun:test";
import { interruptedEvent, stubHost } from "./testing";

const session = { id: "ses_1" };
const notice = { label: "OMH ✓ bun run check passed on 1a2b3c4", text: "The check passed." };
const quiet = { ...notice, quiet: true };
const synthetic = {
  sessionID: "ses_1",
  text: "The check passed.",
  description: "OMH ✓ bun run check passed on 1a2b3c4",
  metadata: { source: "omh" },
};

const ended = (how: "succeeded" | "failed", sessionID = "ses_1") => ({
  type: `session.execution.${how}`,
  data: { sessionID },
});

/** The adapter with an `onIdle` handler registered, as OMH's runner is whenever it posts. */
async function listening() {
  const { stub, host } = stubHost();
  const release = await host.onIdle(async () => {});
  const posted = () => stub.callsOf("session.synthetic");
  const emit = async (event: Parameters<typeof stub.emit>[0]) => {
    stub.emit(event);
    await stub.settle();
  };
  return { host, release, posted, emit };
}

test("a notice is posted at once: its label for the user, and its text for the agent alone", async () => {
  const { host, posted } = await listening();
  await host.postNotice(session, notice);
  expect(posted()).toEqual([synthetic]);
});

describe("a quiet notice", () => {
  test.each([ended("succeeded"), ended("failed"), interruptedEvent("ses_1")])(
    "waits for its session's run to end, then is posted once without waking it: $type",
    async (end) => {
      const { host, posted, emit } = await listening();
      await host.postNotice(session, quiet);
      await emit(ended("succeeded", "ses_2"));
      await emit({ type: "session.usage.updated", data: { sessionID: "ses_1" } });
      expect(posted()).toEqual([]);

      await emit(end);
      await emit(end);
      expect(posted()).toEqual([{ ...synthetic, resume: false }]);
    }
  );

  test("is dropped for the session's next notice, which is newer", async () => {
    const { host, posted, emit } = await listening();
    await host.postNotice(session, quiet);
    await host.postNotice(session, { ...notice, text: "The check fails." });
    await emit(ended("succeeded"));
    expect(posted()).toEqual([{ ...synthetic, text: "The check fails." }]);

    await host.postNotice(session, quiet);
    await host.postNotice(session, { ...quiet, text: "It passed again." });
    await emit(ended("succeeded"));
    expect(posted().slice(1)).toEqual([{ ...synthetic, text: "It passed again.", resume: false }]);
  });

  test("still waiting when the plugin stops is dropped", async () => {
    const { host, release, posted, emit } = await listening();
    await host.postNotice(session, quiet);
    await release();
    await host.onIdle(async () => {});
    await emit(ended("succeeded"));
    expect(posted()).toEqual([]);
  });
});
