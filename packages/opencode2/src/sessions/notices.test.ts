import { describe, expect, test } from "bun:test";
import { interruptedEvent, stubHost } from "../testing";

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

/**
 * The adapter with an `onIdle` handler registered, as OMH's runner is whenever it posts. A quiet
 * notice's wait ends only when `elapse` ends it.
 */
async function listening() {
  const waits: { ms: number; end: () => void }[] = [];
  const wait = (ms: number) => new Promise<void>((end) => waits.push({ ms, end }));
  const { stub, host } = stubHost({}, { wait });
  const release = await host.onIdle(async () => {});
  const posted = () => stub.callsOf("session.synthetic");
  const emit = async (event: Parameters<typeof stub.emit>[0]) => {
    stub.emit(event);
    await stub.settle();
  };
  /** Ends every wait begun so far. */
  const elapse = async () => {
    for (const { end } of waits.splice(0)) end();
    await stub.settle();
  };
  return { host, release, posted, emit, waits, elapse };
}

test("a notice is posted at once: its label for the user, and its text for the agent alone", async () => {
  const { host, posted } = await listening();
  await host.postNotice(session, notice);
  expect(posted()).toEqual([synthetic]);
});

test("one posted with a prompt goes out at once too, and starts no run, which would leave the prompt behind", async () => {
  const { host, posted } = await listening();
  await host.postNotice(session, { ...notice, withPrompt: true });
  expect(posted()).toEqual([{ ...synthetic, resume: false }]);
});

describe("a quiet notice", () => {
  test.each([ended("succeeded"), ended("failed"), interruptedEvent("ses_1")])(
    "is posted once without waking its session, a second after the run ends: $type",
    async (end) => {
      const { host, posted, emit, waits, elapse } = await listening();
      await host.postNotice(session, quiet);
      await emit(ended("succeeded", "ses_2"));
      await emit({ type: "session.usage.updated", data: { sessionID: "ses_1" } });
      expect(waits).toEqual([]);

      await emit(end);
      await emit(end);
      expect(waits.map(({ ms }) => ms)).toEqual([1_000, 1_000]);
      expect(posted()).toEqual([]);

      await elapse();
      expect(posted()).toEqual([{ ...synthetic, resume: false }]);
    }
  );

  test("is dropped for the session's next notice, which is newer", async () => {
    const { host, posted, emit, elapse } = await listening();
    await host.postNotice(session, quiet);
    await host.postNotice(session, { ...notice, text: "The check fails." });
    await emit(ended("succeeded"));
    await elapse();
    expect(posted()).toEqual([{ ...synthetic, text: "The check fails." }]);
  });

  test("replaced during the wait by one that is not quiet is never posted", async () => {
    const { host, posted, emit, elapse } = await listening();
    await host.postNotice(session, quiet);
    await emit(ended("succeeded"));
    await host.postNotice(session, { ...notice, text: "The check fails." });
    await elapse();
    expect(posted()).toEqual([{ ...synthetic, text: "The check fails." }]);
  });

  test("replaced during the wait by a quiet one leaves that one to wait for its own run", async () => {
    const { host, posted, emit, elapse } = await listening();
    await host.postNotice(session, quiet);
    await emit(ended("succeeded"));
    await host.postNotice(session, { ...quiet, text: "It passed again." });
    await elapse();
    expect(posted()).toEqual([]);

    await emit(ended("succeeded"));
    await elapse();
    expect(posted()).toEqual([{ ...synthetic, text: "It passed again.", resume: false }]);
  });

  test.each(["before the run ends", "during the wait"])(
    "is dropped when the plugin stops %s",
    async (when) => {
      const { host, release, posted, emit, elapse } = await listening();
      await host.postNotice(session, quiet);
      if (when === "during the wait") await emit(ended("succeeded"));
      await release();
      await host.onIdle(async () => {});
      if (when === "before the run ends") await emit(ended("succeeded"));
      await elapse();
      expect(posted()).toEqual([]);
    }
  );
});
