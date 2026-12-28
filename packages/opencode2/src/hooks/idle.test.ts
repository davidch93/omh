import { describe, expect, test } from "bun:test";
import type { Answer, Idle, Question } from "@omh/core";
import { aborted, interruptedEvent, stubHost, stubSession } from "../testing";

const sessions = [stubSession("ses_1", { agent: "plan" }), stubSession("ses_2")];

const question: Question = {
  title: "a push needs your answer",
  text: "Ship without the check?",
  options: [{ id: "y", label: "Yes" }],
};

describe("stops", () => {
  const idle = (sessionID: string, background: unknown[] = []) => ({ sessionID, background });

  test("carry the agent and the jobs still running", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: Idle[] = [];
    await host.onIdle(async (stop) => {
      seen.push(stop);
    });
    await stub.fire(
      "session:experimental.idle",
      idle("ses_1", [
        { kind: "shell", sessionID: "ses_1", jobID: "j1", command: "bun dev" },
        { kind: "subagent", sessionID: "ses_child", jobID: "j2" },
        { kind: "shell", sessionID: "ses_child", jobID: "j3", command: "bun test" },
      ])
    );
    expect(seen).toEqual([
      {
        session: { id: "ses_1" },
        agent: "plan",
        cwd: "/repo",
        background: { reports: 2, shells: ["bun dev"] },
      },
    ]);
  });

  test("the session's interrupt aborts the signal, and cancels an ask waiting on it", async () => {
    const { stub, host } = stubHost({ sessions });
    const answers: Answer[] = [];
    await host.onIdle(async (stop, signal) => {
      answers.push(await host.ask(stop.session, question, { signal }));
    });
    const fired = stub.fire("session:experimental.idle", idle("ses_1"));
    await stub.settle();
    stub.emit(interruptedEvent("ses_1"));
    await fired;
    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(stub.callsOf("session.form.cancel")).toHaveLength(1);
  });

  describe("a prompt that comes meanwhile", () => {
    const enqueued = (sessionID: string, inboxID: string) => ({
      type: "session.inbox.enqueued",
      data: { sessionID, inboxID },
    });
    /** A stop of `ses_1` whose work ends as `msg_1` is prompted, and whether the host has it back. */
    async function prompted() {
      const waited = Promise.withResolvers<void>();
      const { stub, host } = stubHost({ sessions }, { wait: () => waited.promise });
      const typed = Promise.withResolvers<void>();
      await host.onUserPrompt(async () => typed.resolve());
      await host.onIdle(() => typed.promise);
      const stop = { over: false };
      const fired = stub.fire("session:experimental.idle", idle("ses_1")).then(() => {
        stop.over = true;
      });
      await stub.settle();
      const send = async (messageID: string) => {
        const prompt = { sessionID: "ses_1", messageID, prompt: { text: "x" } };
        await stub.fire("session:prompt", prompt);
        await stub.settle();
      };
      await send("msg_1");
      expect(stop.over).toBe(false);
      return { stub, stop, fired, waited, send };
    }

    test("holds the stop until it is in the session's inbox, and so does a second one", async () => {
      const { stub, stop, fired, send } = await prompted();
      await send("msg_2");
      stub.emit(enqueued("ses_1", "msg_1"));
      await stub.settle();
      expect(stop.over).toBe(false);
      stub.emit(enqueued("ses_1", "msg_2"));
      await fired;
    });

    test("holds it no longer when the client sends it again under the same id", async () => {
      const { stub, fired, send } = await prompted();
      await send("msg_1");
      stub.emit(enqueued("ses_1", "msg_1"));
      await fired;
    });

    test("holds it no longer than the wait, when it never arrives", async () => {
      const { fired, waited } = await prompted();
      waited.resolve();
      await fired;
    });

    test("holds it no longer than the user's interrupt", async () => {
      const { stub, fired } = await prompted();
      stub.emit(interruptedEvent("ses_1"));
      await fired;
    });

    test("holds no other session's stop", async () => {
      const { stub } = await prompted();
      await stub.fire("session:experimental.idle", idle("ses_2"));
    });
  });

  test("a new stop aborts the session's older hook before its handlers run", async () => {
    const { stub, host } = stubHost({ sessions });
    const log: string[] = [];
    const signals: AbortSignal[] = [];
    await host.onIdle(async (_, signal) => {
      const n = signals.push(signal);
      log.push(`start ${n} (older aborted: ${signals[0]?.aborted})`);
      if (n === 1) await aborted(signal);
    });
    const first = stub.fire("session:experimental.idle", idle("ses_1"));
    await stub.settle();
    await stub.fire("session:experimental.idle", idle("ses_2"));
    await stub.fire("session:experimental.idle", idle("ses_1"));
    await first;
    expect(log).toEqual([
      "start 1 (older aborted: false)",
      "start 2 (older aborted: false)",
      "start 3 (older aborted: true)",
    ]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false, false]);
  });
});
