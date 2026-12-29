import { describe, expect, test } from "bun:test";
import {
  type Answer,
  type HostPort,
  type Question,
  type ToolCall,
  ToolRefusal,
  type ToolResult,
} from "@omh/core";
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
import { hasPipefail } from "./tools";

const sessions = [stubSession("ses_1", { agent: "plan" }), stubSession("ses_2")];

const question: Question = {
  title: "a push needs your answer",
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
        step: "msg_1",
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

    const server = await stub.fire(
      "tool:execute.before",
      toolBefore({ command: "bun dev", persistent: true })
    );
    expect(server.input).toEqual({ command: "bun dev", persistent: true });

    const read = await stub.fire(
      "tool:execute.before",
      toolBefore({ path: "a.ts" }, { tool: "read" })
    );
    expect(read.input).toEqual({ path: "a.ts" });
    expect(logged(lines, "error").map((line) => line.fields?.error)).toEqual([
      "a shell change for read",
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

describe("a script's request to OpenCode's own API", () => {
  const ask = (stub: ReturnType<typeof stubHost>["stub"], request: string, check: object = {}) =>
    stub.fire<Record<string, unknown>>("permission:evaluate", {
      sessionID: "ses_1",
      agent: "build",
      action: "opencode_api",
      resources: [request],
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      effect: "allow",
      ...check,
    });

  test("that changes a session is refused as a call is, with the handler's reason", async () => {
    const { stub, host } = stubHost({ sessions });
    const seen: ToolCall[] = [];
    await host.onToolBefore(async (call) => {
      seen.push(call);
      throw new ToolRefusal("OMH: not there.");
    });

    const switched = await ask(stub, "POST /api/session/ses_1/agent");
    const asked = await ask(stub, "POST /api/session", { effect: "ask" });

    for (const check of [switched, asked]) {
      expect(check).toMatchObject({ effect: "deny", message: "OMH: not there." });
    }
    expect(seen.map(({ kind, agent }) => `${kind} by ${agent}`)).toEqual([
      "session by build",
      "session by build",
    ]);
  });

  test("goes on as the host decides when no handler refuses it, one throws, or it only reads", async () => {
    const { stub, host, lines } = stubHost({ sessions });
    let calls = 0;
    await host.onToolBefore(async () => {
      calls += 1;
      throw new Error("bug");
    });

    expect((await ask(stub, "POST /api/session")).effect).toBe("allow");
    expect(logged(lines, "error")).toHaveLength(1);
    expect((await ask(stub, "GET /api/session")).effect).toBe("allow");
    const denied = await ask(stub, "POST /api/session", { effect: "deny" });
    expect(denied).not.toHaveProperty("message");
    expect(calls).toBe(1);
  });

  test("that only reads costs no look at the session, nor does any other permission check", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onToolBefore(async () => undefined);

    await ask(stub, "GET /api/session");
    await ask(stub, "git push", { action: "shell" });

    expect(stub.callsOf("session.get")).toEqual([]);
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
    expect(seen[0]?.[1]).toEqual({ exitCode: 1, output: "1 fail\n", ms: 2500, pipefail: false });
  });

  test("an interrupted shell call reports no exit code and no time", async () => {
    const { seen } = await results(
      toolAfter({ status: "error", error: { message: "The user interrupted the call" } })
    );
    expect(seen[0]?.[1]).toEqual({
      exitCode: null,
      output: "The user interrupted the call",
      ms: null,
      pipefail: false,
    });
  });

  test("an answered question reports what the user answered", async () => {
    const input = { questions: [{ question: "Keep it?", header: "Name", options: [] }] };
    const result = { output: { answers: [["Yes"]] }, content: "Answered" };
    const { seen } = await results(
      toolAfter({ status: "completed", result }, { tool: "question", input })
    );
    expect(seen[0]?.[0]).toMatchObject({ kind: "read", tool: "question" });
    expect(seen[0]?.[1].answered).toEqual([{ question: "Keep it?", answer: "Yes" }]);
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

describe("pipefail", () => {
  const piped = "bun run check 2>&1 | tail -40";
  /** One handler asks for `pipefail` on the piped check, and another records every result. */
  async function pipefailHost(shell: string) {
    const { stub, host } = stubHost({ sessions }, { shell });
    const seen: [ToolCall, ToolResult][] = [];
    await host.onToolBefore(async (call) =>
      call.kind === "shell" && call.command.endsWith("| tail -40")
        ? { timeoutMs: 600_000, pipefail: true }
        : undefined
    );
    await host.onToolAfter(async (call, result) => {
      seen.push([call, result]);
    });
    return { stub, seen };
  }

  test("under bash, zsh or ksh the call runs with it, and its own result alone says so", async () => {
    for (const shell of ["/bin/bash", "/bin/zsh", "/usr/bin/ksh"]) {
      const { stub, seen } = await pipefailHost(shell);
      const before = await stub.fire("tool:execute.before", toolBefore({ command: piped }));
      expect(before.input).toEqual({
        command: "set -o pipefail; bun run check 2>&1 | tail -40",
        timeout: 600_000,
      });
      const ls = await stub.fire(
        "tool:execute.before",
        toolBefore({ command: "ls" }, { id: "c2" })
      );
      expect(ls.input).toEqual({ command: "ls" });

      await stub.fire("tool:execute.after", toolAfter(shellOutput(3, "fail\n", 1), before));
      await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 0), ls));
      expect(
        seen.map(([call, result]) => [call.kind === "shell" && call.command, result.pipefail])
      ).toEqual([
        [piped, true],
        ["ls", false],
      ]);
    }
  });

  test("under any other shell, or none, the command is left alone and the result says so", async () => {
    for (const shell of ["/opt/homebrew/bin/fish", "/bin/sh", ""]) {
      const { stub, seen } = await pipefailHost(shell);
      const before = await stub.fire("tool:execute.before", toolBefore({ command: piped }));
      expect(before.input).toEqual({ command: piped, timeout: 600_000 });
      await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 1), before));
      expect(seen[0]?.[1].pipefail).toBe(false);
    }
    expect(hasPipefail(undefined)).toBe(false);
  });

  test("asked for alone, it leaves the call's own timeout", async () => {
    const { stub, host } = stubHost({ sessions }, { shell: "/bin/zsh" });
    await host.onToolBefore(async () => ({ pipefail: true }));
    const command = "git push 2>&1 | tail -5";
    const run = async (input: object) =>
      (await stub.fire("tool:execute.before", toolBefore({ command, ...input }))).input;

    const prefixed = `set -o pipefail; ${command}`;
    expect(await run({})).toEqual({ command: prefixed });
    expect(await run({ timeout: 5_000 })).toEqual({ command: prefixed, timeout: 5_000 });

    await host.onToolBefore(async () => ({ timeoutMs: 600_000 }));
    expect(await run({})).toEqual({ command: prefixed, timeout: 600_000 });
  });

  test("a handler's line runs in place of the agent's, only with pipefail, and the result keeps the agent's", async () => {
    const typed = "bun run check; git status";
    const joined = "bun run check && git status";
    for (const [shell, ran] of [
      ["/bin/zsh", `set -o pipefail; ${joined}`],
      ["/bin/sh", typed],
    ] as const) {
      const { stub, host } = stubHost({ sessions }, { shell });
      const seen: ToolCall[] = [];
      await host.onToolBefore(async () => ({ pipefail: true }));
      await host.onToolBefore(async () => ({ timeoutMs: 1 }));
      await host.onToolBefore(async () => ({ pipefail: true, command: joined }));
      await host.onToolAfter(async (call) => {
        seen.push(call);
      });
      const before = await stub.fire("tool:execute.before", toolBefore({ command: typed }));
      expect(before.input).toEqual({ command: ran });
      await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 1), before));
      expect(seen).toMatchObject([{ command: typed }]);
    }
  });

  test("two handlers' lines run neither, nor pipefail, since each would read the result as its own", async () => {
    const { stub, host, lines } = stubHost({ sessions }, { shell: "/bin/zsh" });
    const seen: ToolResult[] = [];
    const typed = "bun run check; git status";
    await host.onToolBefore(async () => ({
      pipefail: true,
      command: "bun run check && git status",
    }));
    await host.onToolBefore(async () => ({ pipefail: true, command: "another line" }));
    await host.onToolBefore(async () => ({ timeoutMs: 900_000 }));
    await host.onToolAfter(async (_, result) => {
      seen.push(result);
    });
    const before = await stub.fire("tool:execute.before", toolBefore({ command: typed }));
    expect(before.input).toEqual({ command: typed, timeout: 900_000 });
    await stub.fire("tool:execute.after", toolAfter(shellOutput(0, "", 1), before));
    expect(seen).toMatchObject([{ pipefail: false }]);
    expect(logged(lines, "error").map((line) => line.fields?.error)).toEqual(["two lines to run"]);
  });

  test("a call sent to the background is left alone", async () => {
    const { stub, seen } = await pipefailHost("/bin/zsh");
    const before = await stub.fire(
      "tool:execute.before",
      toolBefore({ command: piped, background: true })
    );
    expect(before.input).toEqual({ command: piped, background: true });
    await stub.fire("tool:execute.after", toolAfter(shellOutput(null, "", 0), before));
    expect(seen[0]?.[1].pipefail).toBe(false);
  });
});

describe("the shell's environment", () => {
  const created = (command: string) => ({
    command,
    cwd: "/",
    timeout: 0,
    shell: "/bin/zsh",
    env: { OMH_PROBE: "session" },
  });
  const probe = (host: HostPort) =>
    host.exec('printf %s "$OMH_PROBE"', {
      cwd: "/",
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      session: { id: "ses_1" },
    });

  test("is read while the tool hook lives, for each line as the host will run it", async () => {
    const { stub, host } = stubHost({ sessions }, { shell: "/bin/zsh" });
    const release = await host.onToolBefore(async () => ({ pipefail: true }));
    expect(stub.live()).toMatchObject({ "tool:execute.before": 1, "shell:create.before": 1 });
    await stub.fire("tool:execute.before", toolBefore({ command: "bun test | tail -5" }));
    await stub.fire("shell:create.before", created("set -o pipefail; bun test | tail -5"));

    expect(await probe(host)).toMatchObject({ output: "session" });
    await release();
    expect(stub.live()).toEqual({});
  });

  test("is not read for a call a handler refused", async () => {
    const { stub, host } = stubHost({ sessions });
    await host.onToolBefore(async () => {
      throw new ToolRefusal("OMH: not this one.");
    });
    await expect(stub.fire("tool:execute.before", toolBefore({ command: "ls" }))).rejects.toThrow();
    await stub.fire("shell:create.before", created("ls"));

    expect(await probe(host)).toMatchObject({ output: "" });
  });
});
