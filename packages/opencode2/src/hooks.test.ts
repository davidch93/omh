import { describe, expect, test } from "bun:test";
import {
  type Answer,
  type Idle,
  type ModelRequest,
  type Question,
  type ToolCall,
  ToolRefusal,
  type ToolResult,
  type UsageUpdate,
  type UserPrompt,
} from "@omh/core";
import { BACKGROUND_REFUSAL } from "./hooks";
import { aborted, hostAgent, logged, stubHost, stubSession } from "./testing";

const sessions = [
  stubSession("ses_1", { agent: "plan" }),
  stubSession("ses_2"),
  stubSession("ses_away", { location: { directory: "/elsewhere" } }),
];

function before(input: unknown, overrides: Record<string, unknown> = {}) {
  return {
    tool: "shell",
    codemode: false,
    sessionID: "ses_1",
    agent: "build",
    messageID: "msg_1",
    id: "call_1",
    input,
    ...overrides,
  };
}

function after(result: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return { ...before({ command: "bun test" }), ...result, ...overrides };
}

const shellOutput = (exitCode: number | null, output: string, wallTimeSeconds: number) => ({
  status: "completed",
  result: { output: { exitCode, output, wallTimeSeconds } },
});

const interrupted = (sessionID: string) => ({
  type: "session.execution.interrupted",
  data: { sessionID, reason: "user" },
});

const question: Question = {
  text: "Ship without the check?",
  options: [{ id: "y", label: "Yes" }],
};

describe("prompts", () => {
  test("carry the message id, the text and the session's agent", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: UserPrompt[] = [];
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt);
    });
    await stub.fire("session:prompt", {
      sessionID: "ses_1",
      messageID: "msg_9",
      prompt: { text: "Fix it" },
      delivery: "queue",
    });
    expect(seen).toEqual([
      { id: "msg_9", session: { id: "ses_1" }, text: "Fix it", agent: "plan" },
    ]);
  });

  test("a session with no agent runs the host's default, else build", async () => {
    const agents = [hostAgent("conductor"), hostAgent("build")];
    for (const [init, expected] of [
      [{ sessions, agents }, "conductor"],
      [{ sessions }, "build"],
    ] as const) {
      const { stub, host } = stubHost(init);
      const seen: string[] = [];
      await host.onUserPrompt(async (prompt) => {
        seen.push(prompt.agent);
      });
      await stub.fire("session:prompt", {
        sessionID: "ses_2",
        messageID: "m",
        prompt: { text: "x" },
      });
      expect(seen).toEqual([expected]);
    }
  });

  test("a handler that throws is logged, and the next one still runs", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    const seen: string[] = [];
    await host.onUserPrompt(async () => {
      throw new Error("boom");
    });
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt.text);
    });
    await stub.fire("session:prompt", {
      sessionID: "ses_1",
      messageID: "m",
      prompt: { text: "x" },
    });
    expect(seen).toEqual(["x"]);
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["onUserPrompt"]);
  });
});

describe("tool calls before they run", () => {
  test("carry the call in OMH's words", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: ToolCall[] = [];
    await host.onToolBefore(async (call) => {
      seen.push(call);
      return undefined;
    });
    await stub.fire("tool:execute.before", before({ command: "ls", workdir: "src" }));
    expect(seen).toEqual([
      {
        id: "msg_1/call_1",
        session: { id: "ses_1" },
        tool: "shell",
        agent: "build",
        kind: "shell",
        command: "ls",
        cwd: "/repo/src",
      },
    ]);
  });

  test("a refusal reaches the host; any other throw is logged", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onToolBefore(async () => {
      throw new Error("bug");
    });
    await stub.fire("tool:execute.before", before({ command: "ls" }));
    expect(logged(lines, "error")).toHaveLength(1);

    await host.onToolBefore(async () => {
      throw new ToolRefusal("OMH: not now.");
    });
    await expect(stub.fire("tool:execute.before", before({ command: "ls" }))).rejects.toThrow(
      "OMH: not now."
    );
  });

  test("the session's interrupt aborts the signal, and cancels an ask waiting on it", async () => {
    const { stub, host } = stubHost({ sessions });
    const answers: Answer[] = [];
    await host.onToolBefore(async (call, signal) => {
      answers.push(await host.ask(call.session, question, { signal }));
      return undefined;
    });
    const fired = stub.fire("tool:execute.before", before({ command: "ls" }));
    await stub.settle();
    stub.emit(interrupted("ses_2"));
    await stub.settle();
    expect(answers).toEqual([]);
    stub.emit(interrupted("ses_1"));
    await fired;
    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(stub.callsOf("session.form.cancel")).toHaveLength(1);
  });

  test("an interrupt while the call is read still aborts the signal", async () => {
    const { stub, host } = stubHost({ sessions });
    const get = stub.context.session.get;
    (stub.context.session as { get: unknown }).get = async (input: { sessionID: string }) => {
      stub.emit(interrupted("ses_1"));
      await stub.settle();
      return get(input);
    };
    const signals: AbortSignal[] = [];
    await host.onToolBefore(async (_, signal) => {
      signals.push(signal);
      await aborted(signal);
      return undefined;
    });
    await stub.fire("tool:execute.before", before({ command: "ls" }));
    expect(signals[0]?.aborted).toBe(true);
  });

  test("a shell gets the longest timeout a handler asked for, when that is longer", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onToolBefore(async () => ({ timeoutMs: 300_000 }));
    await host.onToolBefore(async () => ({ timeoutMs: 200_000 }));
    await host.onToolBefore(async () => undefined);

    const raised = await stub.fire("tool:execute.before", before({ command: "bun test" }));
    expect(raised.input).toEqual({ command: "bun test", timeout: 300_000 });

    const longer = await stub.fire(
      "tool:execute.before",
      before({ command: "bun test", timeout: 600_000 })
    );
    expect(longer.input).toEqual({ command: "bun test", timeout: 600_000 });

    const background = await stub.fire(
      "tool:execute.before",
      before({ command: "bun dev", background: true })
    );
    expect(background.input).toEqual({ command: "bun dev", background: true });

    const read = await stub.fire("tool:execute.before", before({ path: "a.ts" }, { tool: "read" }));
    expect(read.input).toEqual({ path: "a.ts" });
    expect(logged(lines, "error").map((line) => line.fields?.error)).toEqual([
      "a timeout for read",
    ]);
  });

  test("the default timeout counts as the call's own", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onToolBefore(async () => ({ timeoutMs: 60_000 }));
    const call = await stub.fire("tool:execute.before", before({ command: "ls" }));
    expect(call.input).toEqual({ command: "ls" });
  });

  test("an unknown tool is logged once", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onToolBefore(async () => undefined);
    await stub.fire("tool:execute.before", before({}, { tool: "mcp_click" }));
    await stub.fire("tool:execute.before", before({}, { tool: "mcp_click" }));
    expect(logged(lines, "unknown tool")).toEqual([
      { event: "unknown tool", fields: { tool: "mcp_click", kind: "other" } },
    ]);
  });
});

describe("tool results", () => {
  async function results(...payloads: Record<string, unknown>[]) {
    const { stub, host, lines } = stubHost({ sessions });
    const seen: [ToolCall, ToolResult][] = [];
    await host.onToolAfter(async (call, result) => {
      seen.push([call, result]);
    });
    for (const payload of payloads) await stub.fire("tool:execute.after", payload);
    return { seen, lines };
  }

  test("a completed shell call reports its exit code, output and time", async () => {
    const { seen } = await results(after(shellOutput(1, "1 fail\n", 2.5)));
    expect(seen[0]?.[0]).toMatchObject({ id: "msg_1/call_1", kind: "shell", command: "bun test" });
    expect(seen[0]?.[1]).toEqual({ exitCode: 1, output: "1 fail\n", ms: 2500 });
  });

  test("an interrupted shell call reports no exit code and no time", async () => {
    const { seen } = await results(
      after({ status: "error", error: { message: "The user interrupted the call" } })
    );
    expect(seen[0]?.[1]).toEqual({
      exitCode: null,
      output: "The user interrupted the call",
      ms: null,
    });
  });

  test("another tool reports its text", async () => {
    const { seen } = await results(
      after(
        { status: "completed", result: { content: [{ type: "text", text: "code" }] } },
        { tool: "read", input: { path: "a.ts" } }
      )
    );
    expect(seen[0]?.[1]).toEqual({ exitCode: null, output: "code", ms: null });
  });

  test("carry the call as it was before it ran, read once", async () => {
    const { stub, host } = stubHost({ sessions });
    const calls: ToolCall[][] = [[], []];
    await host.onToolBefore(async (call) => {
      calls[0]?.push(call);
      return undefined;
    });
    await host.onToolAfter(async (call) => {
      calls[1]?.push(call);
    });
    await stub.fire("tool:execute.before", before({ command: "ls", workdir: "src" }));
    // A parallel call in the same step moves the session before this one ends.
    stub.sessions.set("ses_1", stubSession("ses_1", { location: { directory: "/moved" } }));
    await stub.fire(
      "tool:execute.after",
      after(shellOutput(0, "", 0), { input: { command: "ls" } })
    );
    expect(calls[1]).toEqual(calls[0] as ToolCall[]);
    expect(calls[1]?.[0]).toMatchObject({ cwd: "/repo/src" });
    expect(stub.callsOf("session.get")).toHaveLength(1);
  });

  test("a result that fails its schema is dropped, and logged once for its type", async () => {
    const bad = after({ status: "completed", result: { output: { exitCode: "0" } } });
    const { seen, lines } = await results(bad, bad);
    expect(seen).toEqual([]);
    expect(logged(lines, "invalid").map((line) => line.fields?.type)).toEqual(["shell result"]);
  });
});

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
        { kind: "shell", sessionID: "ses_1", jobID: "j1" },
        { kind: "subagent", sessionID: "ses_child", jobID: "j2" },
        { kind: "shell", sessionID: "ses_child", jobID: "j3" },
      ])
    );
    expect(seen).toEqual([
      { session: { id: "ses_1" }, agent: "plan", background: { reports: 2, shells: 1 } },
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
    stub.emit(interrupted("ses_1"));
    await fired;
    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(stub.callsOf("session.form.cancel")).toHaveLength(1);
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

describe("model requests", () => {
  const messages = () => [
    { role: "system", content: "rules" },
    { id: "u1", role: "user", content: [{ type: "text", text: "hi" }] },
    {
      id: "a1",
      role: "assistant",
      content: [
        { type: "reasoning", text: "think" },
        { type: "tool-call", id: "c1", name: "read", input: {} },
      ],
    },
    {
      id: "t1",
      role: "tool",
      content: [
        { type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "x" } },
      ],
    },
  ];
  const request = (sessionID = "ses_1") => ({
    sessionID,
    agent: "build",
    model: { providerID: "p", id: "m" },
    system: [],
    options: {},
    messages: messages(),
    tools: {
      read: { description: "Read", input: {} },
      submit: { description: "Submit", input: {} },
    },
  });

  test("a handler's change to a tool output reaches that request", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: ModelRequest[] = [];
    await host.onContext((req) => {
      seen.push(req);
      return {
        ...req,
        entries: req.entries.map((entry) =>
          entry.kind === "tool" ? { ...entry, output: "[masked]" } : entry
        ),
      };
    });
    const sent = await stub.fire("session:context", request());
    expect(seen[0]?.entries.map((entry) => entry.id)).toEqual(["u1:0", "a1:0", "a1/c1"]);
    expect(sent.messages[3]?.content).toEqual([
      { type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "[masked]" } },
    ]);
  });

  test("a handler that throws leaves the request as the host built it", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onContext((req) => ({ ...req, entries: [] }));
    await host.onContext(() => {
      throw new Error("boom");
    });
    const sent = await stub.fire("session:context", request());
    expect(sent.messages).toEqual(messages());
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["context"]);
  });

  test("submit is not offered outside a helper's session", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onContext((req) => req);
    const sent = await stub.fire("session:context", request());
    expect(Object.keys(sent.tools)).toEqual(["read"]);
  });
});

test("a compaction reaches its handlers with the session", async () => {
  const { stub, host } = stubHost({ sessions });
  const seen: unknown[] = [];
  await host.onCompaction(async (session) => {
    seen.push(session);
  });
  await stub.fire("session:compaction", { sessionID: "ses_1" });
  expect(seen).toEqual([{ id: "ses_1" }]);
});

describe("usage", () => {
  const usage = (sessionID: string, input: number) => ({
    type: "session.usage.updated",
    data: {
      sessionID,
      cost: 0.25,
      tokens: { input, output: 20, reasoning: 5, cache: { read: 300, write: 40 } },
    },
  });

  test("counts written cache as input and reasoning as output, in the stream's order", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: UsageUpdate[] = [];
    await host.onUsage(async (update) => {
      seen.push(update);
    });
    stub.emit(usage("ses_1", 100));
    stub.emit(usage("ses_1", 200));
    await stub.settle();
    expect(seen).toEqual([
      { session: { id: "ses_1" }, input: 140, cacheRead: 300, output: 25, usd: 0.25 },
      { session: { id: "ses_1" }, input: 240, cacheRead: 300, output: 25, usd: 0.25 },
    ]);
  });

  test("read a session's parent once, since it never changes", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onUsage(async () => {});
    await host.onContext((req) => req);
    stub.emit(usage("ses_1", 100));
    stub.emit(usage("ses_1", 200));
    await stub.settle();
    await stub.fire("session:context", { sessionID: "ses_1", messages: [], tools: {} });
    expect(stub.callsOf("session.get")).toHaveLength(1);
  });

  test("only the sessions of this location count", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: string[] = [];
    await host.onUsage(async (update) => {
      seen.push(update.session.id);
    });
    stub.emit(usage("ses_away", 1));
    stub.emit(usage("ses_2", 1));
    await stub.settle();
    expect(seen).toEqual(["ses_2"]);
  });
});

test("every inbound hook leaves one debug line", async () => {
  const { stub, host, lines } = stubHost({ sessions });
  await host.onUserPrompt(async () => {});
  await host.onToolBefore(async () => undefined);
  await host.onToolAfter(async () => {});
  await host.onIdle(async () => {});
  await host.onContext((req) => req);
  await host.onCompaction(async () => {});
  await host.onUsage(async () => {});
  await stub.fire("session:prompt", { sessionID: "ses_1", messageID: "m", prompt: { text: "x" } });
  await stub.fire("tool:execute.before", before({ command: "ls" }));
  await stub.fire("tool:execute.after", after(shellOutput(0, "", 0)));
  await stub.fire("session:experimental.idle", { sessionID: "ses_1", background: [] });
  await stub.fire("session:context", { sessionID: "ses_1", messages: [], tools: {} });
  await stub.fire("session:compaction", { sessionID: "ses_1" });
  stub.emit({
    type: "session.usage.updated",
    data: {
      sessionID: "ses_1",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  });
  await stub.settle();
  expect(lines.map((line) => line.event)).toEqual([
    "prompt",
    "tool.before",
    "tool.after",
    "idle",
    "context",
    "compaction",
    "usage",
  ]);
});

test("each host hook is registered once, however many handlers, and released with the last", async () => {
  const { stub, host } = stubHost({ sessions });
  const releases = await Promise.all([
    host.onToolBefore(async () => undefined),
    host.onToolBefore(async () => undefined),
    host.onIdle(async () => {}),
    host.onUsage(async () => {}),
  ]);
  expect(stub.live()).toEqual({
    "tool:execute.before": 1,
    "session:experimental.idle": 1,
    events: 1,
  });
  for (const release of releases) await release();
  expect(stub.live()).toEqual({});
});

test("a held handler keeps its hook while another is released", async () => {
  const { stub, host } = stubHost({ sessions });
  const seen: string[] = [];
  const first = await host.onUserPrompt(async () => {
    seen.push("first");
  });
  await host.onUserPrompt(async () => {
    seen.push("second");
  });
  await first();
  await stub.fire("session:prompt", { sessionID: "ses_1", messageID: "m", prompt: { text: "x" } });
  expect(seen).toEqual(["second"]);
  expect(stub.live()).toEqual({ "session:prompt": 1 });
});

test("the background refusal's wording", () => {
  expect(BACKGROUND_REFUSAL).toMatchInlineSnapshot(
    `"OMH: this agent may not leave a shell running in the background. Run it in the foreground."`
  );
});
