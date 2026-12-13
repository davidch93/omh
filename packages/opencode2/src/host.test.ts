import { describe, expect, test } from "bun:test";
import { AGENT, start } from "@omh/core";
import { gitRepo, tempDir } from "@omh/core/testing";
import { commandFailure, createOpenCodeHost } from "./host";
import { createStub, logged, replyForm, stubHost, stubSession } from "./testing";

const session = { id: "ses_1" };

test("a notice shows its label, and only the agent reads its text", async () => {
  const { stub, host } = stubHost();
  await host.postNotice(session, { label: "OMH: the check failed", text: "Fix `a.ts:3`." });
  expect(stub.callsOf("session.synthetic")).toEqual([
    {
      sessionID: "ses_1",
      text: "Fix `a.ts:3`.",
      description: "OMH: the check failed",
      metadata: { source: "omh" },
    },
  ]);
});

test("a pinned entry is the session's instruction entry under its key", async () => {
  const { stub, host } = stubHost();
  await host.setPinned(session, "omh.plan", "Step 1");
  await host.clearPinned(session, "omh.plan");
  expect(stub.calls).toEqual([
    {
      method: "session.instructions.entry.put",
      input: { sessionID: "ses_1", key: "omh.plan", value: "Step 1" },
    },
    {
      method: "session.instructions.entry.remove",
      input: { sessionID: "ses_1", key: "omh.plan" },
    },
  ]);
});

test("an interrupt is the host's", async () => {
  const { stub, host } = stubHost();
  await host.interrupt(session);
  expect(stub.callsOf("session.interrupt")).toEqual([{ sessionID: "ses_1" }]);
});

test("an open question is any form still pending in the session", async () => {
  const { stub, host } = stubHost();
  expect(await host.hasOpenQuestion(session)).toBe(false);
  const answer = host.ask(
    session,
    { text: "Go?", options: [{ id: "y", label: "Yes" }] },
    {
      signal: new AbortController().signal,
    }
  );
  await stub.settle();
  expect(await host.hasOpenQuestion(session)).toBe(true);
  expect(await host.hasOpenQuestion({ id: "ses_2" })).toBe(false);
  const [formID] = stub.forms.keys();
  replyForm(stub, formID as string, { answer: "y" });
  await answer;
  expect(await host.hasOpenQuestion(session)).toBe(false);
});

describe("the active goal", () => {
  test.each([
    [{ objective: "Ship v0", status: "active" }, { text: "Ship v0" }],
    [{ objective: "Ship v0", status: "paused" }, undefined],
    [null, undefined],
  ])("%j is %j", async (goal, expected) => {
    const { stub, host } = stubHost();
    stub.goals.set("ses_1", goal);
    expect(await host.activeGoal(session)).toEqual(expected);
    expect(stub.callsOf("rpc opencode.goal.get")).toEqual([{ sessionID: "ses_1" }]);
  });

  test("a reply the goal plugin should not send is logged, and no goal", async () => {
    const { stub, host, lines } = stubHost();
    stub.goals.set("ses_1", { goal: "?" });
    expect(await host.activeGoal(session)).toBeUndefined();
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["activeGoal"]);
  });
});

describe("the last reply", () => {
  const assistant = (...texts: string[]) => ({
    type: "assistant",
    content: [...texts.map((text) => ({ type: "text", text })), { type: "tool", name: "read" }],
  });

  test.each([
    [
      "the agent's last message",
      [assistant("old"), assistant("Done.", "All green.")],
      "Done.\nAll green.",
    ],
    ["a later prompt", [assistant("Done."), { type: "user", text: "and?" }], ""],
    ["a later notice", [assistant("Done."), { type: "synthetic", text: "check" }], ""],
    ["no message", [], ""],
  ])("after %s", async (_, messages, expected) => {
    const { stub, host } = stubHost();
    stub.messages.set("ses_1", messages);
    expect(await host.lastReply(session)).toBe(expected);
  });
});

describe("a command", () => {
  test("shows its reply as the command's failure, which starts no turn", async () => {
    const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] });
    const seen: [unknown, string][] = [];
    await host.registerCommand(
      { name: "map", description: "Show the quest map" },
      async (s, args) => {
        seen.push([s, args]);
        return "build → review → ship";
      }
    );
    const [command] = stub.commands();
    expect(command).toMatchObject({ name: "map", description: "Show the quest map" });
    await expect(
      command?.execute({ sessionID: "ses_1", prompt: { text: " now " } })
    ).rejects.toThrow("build → review → ship");
    expect(seen).toEqual([[{ id: "ses_1" }, "now"]]);
  });

  test("an empty reply shows nothing", async () => {
    const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] });
    await host.registerCommand({ name: "quiet", description: "q" }, async () => "");
    const [command] = stub.commands();
    await expect(command?.execute({ sessionID: "ses_1", prompt: { text: "" } })).resolves.toBe(
      undefined
    );
  });

  test("a handler that throws is logged, and the user sees that the command failed", async () => {
    const { stub, host, lines } = stubHost({ sessions: [stubSession("ses_1")] });
    await host.registerCommand({ name: "broken", description: "b" }, async () => {
      throw new Error("boom");
    });
    const [command] = stub.commands();
    await expect(command?.execute({ sessionID: "ses_1", prompt: { text: "" } })).rejects.toThrow(
      commandFailure("broken")
    );
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["/broken"]);
  });

  test("the failure's wording", () => {
    expect(commandFailure("map")).toMatchInlineSnapshot(
      `"OMH: /map failed. With OMH_DEBUG=1, the debug log says why."`
    );
  });

  test("its release removes it", async () => {
    const { stub, host } = stubHost();
    const release = await host.registerCommand({ name: "map", description: "m" }, async () => "");
    await release();
    expect(stub.commands()).toEqual([]);
  });
});

describe("exec", () => {
  test("runs the command line in a shell, with both streams in one output", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await host.exec("pwd; echo out; echo err >&2; exit 3", {
      cwd: dir.path,
      timeoutMs: 10_000,
      signal: new AbortController().signal,
    });
    expect(result.exitCode).toBe(3);
    expect(result.output).toEndWith("\nout\nerr\n");
    expect(result.timedOut).toBe(false);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  test("a command past its timeout is stopped", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await host.exec("sleep 5", {
      cwd: dir.path,
      timeoutMs: 50,
      signal: new AbortController().signal,
    });
    expect(result.timedOut).toBe(true);
  });
});

test("a reload leaves exactly one registration per hook", async () => {
  await using repo = await gitRepo();
  // A module that makes every registration; core keeps its module type to itself.
  const everything: NonNullable<Parameters<typeof start>[2]>[number] = {
    name: "everything",
    register: async ({ host }) => {
      await host.onUserPrompt(async () => {});
      await host.onToolBefore(async () => undefined);
      await host.onToolAfter(async () => {});
      await host.onIdle(async () => {});
      await host.onContext((request) => request);
      await host.onCompaction(async () => {});
      await host.onUsage(async () => {});
      await host.registerCommand({ name: "map", description: "m" }, async () => "");
      await host.transformAgent(AGENT.explore, (agent) => agent);
      await host.registerAgent({ id: AGENT.critic, mode: "internal" });
    },
  };
  const stub = createStub({ directory: repo.path });
  const once = {
    "session:prompt": 1,
    "tool:execute.before": 1,
    "tool:execute.after": 1,
    "session:experimental.idle": 1,
    "session:context": 1,
    "session:compaction": 1,
    "command.transform": 1,
    "agent.transform": 1,
    "permission:evaluate": 1,
    events: 1,
  };
  const setup = () =>
    start(createOpenCodeHost(stub.context, { log: () => {} }), { directory: repo.path }, [
      everything,
    ]);

  const stop = await setup();
  expect(stub.live()).toEqual(once);
  await stop();
  expect(stub.live()).toEqual({});
  const again = await setup();
  expect(stub.live()).toEqual(once);
  await again();
  expect(stub.live()).toEqual({});
});
