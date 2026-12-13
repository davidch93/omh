import { describe, expect, test } from "bun:test";
import { type Answer, type Question, type ToolCall, ToolRefusal, type ToolResult } from "@omh/core";
import {
  aborted,
  interruptedEvent,
  logged,
  shellOutput,
  stubHost,
  stubSession,
  toolAfter,
  toolBefore,
} from "../testing";
import { BACKGROUND_REFUSAL } from "./tools";

const sessions = [stubSession("ses_1", { agent: "plan" }), stubSession("ses_2")];

const question: Question = {
  text: "Ship without the check?",
  options: [{ id: "y", label: "Yes" }],
};

describe("tool calls before they run", () => {
  test("carry the call in OMH's words", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: ToolCall[] = [];
    await host.onToolBefore(async (call) => {
      seen.push(call);
      return undefined;
    });
    await stub.fire("tool:execute.before", toolBefore({ command: "ls", workdir: "src" }));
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
    await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
    expect(logged(lines, "error")).toHaveLength(1);

    await host.onToolBefore(async () => {
      throw new ToolRefusal("OMH: not now.");
    });
    await expect(stub.fire("tool:execute.before", toolBefore({ command: "ls" }))).rejects.toThrow(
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
    const fired = stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
    await stub.settle();
    stub.emit(interruptedEvent("ses_2"));
    await stub.settle();
    expect(answers).toEqual([]);
    stub.emit(interruptedEvent("ses_1"));
    await fired;
    expect(answers).toEqual([{ kind: "dismissed" }]);
    expect(stub.callsOf("session.form.cancel")).toHaveLength(1);
  });

  test("an interrupt while the call is read still aborts the signal", async () => {
    const { stub, host } = stubHost({ sessions });
    const get = stub.context.session.get;
    (stub.context.session as { get: unknown }).get = async (input: { sessionID: string }) => {
      stub.emit(interruptedEvent("ses_1"));
      await stub.settle();
      return get(input);
    };
    const signals: AbortSignal[] = [];
    await host.onToolBefore(async (_, signal) => {
      signals.push(signal);
      await aborted(signal);
      return undefined;
    });
    await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
    expect(signals[0]?.aborted).toBe(true);
  });

  test("a shell gets the longest timeout a handler asked for, when that is longer", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onToolBefore(async () => ({ timeoutMs: 300_000 }));
    await host.onToolBefore(async () => ({ timeoutMs: 200_000 }));
    await host.onToolBefore(async () => undefined);

    const raised = await stub.fire("tool:execute.before", toolBefore({ command: "bun test" }));
    expect(raised.input).toEqual({ command: "bun test", timeout: 300_000 });

    const longer = await stub.fire(
      "tool:execute.before",
      toolBefore({ command: "bun test", timeout: 600_000 })
    );
    expect(longer.input).toEqual({ command: "bun test", timeout: 600_000 });

    const background = await stub.fire(
      "tool:execute.before",
      toolBefore({ command: "bun dev", background: true })
    );
    expect(background.input).toEqual({ command: "bun dev", background: true });

    const read = await stub.fire(
      "tool:execute.before",
      toolBefore({ path: "a.ts" }, { tool: "read" })
    );
    expect(read.input).toEqual({ path: "a.ts" });
    expect(logged(lines, "error").map((line) => line.fields?.error)).toEqual([
      "a timeout for read",
    ]);
  });

  test("the default timeout counts as the call's own", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onToolBefore(async () => ({ timeoutMs: 60_000 }));
    const call = await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
    expect(call.input).toEqual({ command: "ls" });
  });

  test("an unknown tool is logged once", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    await host.onToolBefore(async () => undefined);
    await stub.fire("tool:execute.before", toolBefore({}, { tool: "mcp_click" }));
    await stub.fire("tool:execute.before", toolBefore({}, { tool: "mcp_click" }));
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
    const { seen } = await results(toolAfter(shellOutput(1, "1 fail\n", 2.5)));
    expect(seen[0]?.[0]).toMatchObject({ id: "msg_1/call_1", kind: "shell", command: "bun test" });
    expect(seen[0]?.[1]).toEqual({ exitCode: 1, output: "1 fail\n", ms: 2500 });
  });

  test("an interrupted shell call reports no exit code and no time", async () => {
    const { seen } = await results(
      toolAfter({ status: "error", error: { message: "The user interrupted the call" } })
    );
    expect(seen[0]?.[1]).toEqual({
      exitCode: null,
      output: "The user interrupted the call",
      ms: null,
    });
  });

  test("another tool reports its text", async () => {
    const { seen } = await results(
      toolAfter(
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
    await stub.fire("tool:execute.before", toolBefore({ command: "ls", workdir: "src" }));
    // A parallel call in the same step moves the session before this one ends.
    stub.sessions.set("ses_1", stubSession("ses_1", { location: { directory: "/moved" } }));
    await stub.fire(
      "tool:execute.after",
      toolAfter(shellOutput(0, "", 0), { input: { command: "ls" } })
    );
    expect(calls[1]).toEqual(calls[0] as ToolCall[]);
    expect(calls[1]?.[0]).toMatchObject({ cwd: "/repo/src" });
    expect(stub.callsOf("session.get")).toHaveLength(1);
  });

  test("a result that fails its schema is dropped, and logged once for its type", async () => {
    const bad = toolAfter({ status: "completed", result: { output: { exitCode: "0" } } });
    const { seen, lines } = await results(bad, bad);
    expect(seen).toEqual([]);
    expect(logged(lines, "invalid").map((line) => line.fields?.type)).toEqual(["shell result"]);
  });
});

test("the background refusal's wording", () => {
  expect(BACKGROUND_REFUSAL).toMatchInlineSnapshot(
    `"OMH: this agent may not leave a shell running in the background. Run it in the foreground."`
  );
});
