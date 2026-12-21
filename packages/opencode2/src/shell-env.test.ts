import { describe, expect, test } from "bun:test";
import { ToolRefusal } from "@omh/core";
import type { Log } from "./debug";
import { createValidator } from "./safety";
import { createShellEnvs, fallbackVariables, withToolVariables } from "./shell-env";
import { type LogLine, logged, stubHost, stubSession, toolBefore } from "./testing";

describe("before a session's first shell call", () => {
  test("before 2.6.4 a command gets the terminal's type and the marks of OpenCode's shell", () => {
    expect(fallbackVariables("2.6.3", undefined)).toEqual({
      AGENT: "1",
      AI_AGENT: "opencode",
      OPENCODE: "1",
      OPENCODE_TERMINAL: "1",
      TERM: "xterm-256color",
    });
  });

  test("from 2.6.4 a command also gets no colour, pager, editor or prompt", () => {
    const env = fallbackVariables("2.6.4", undefined);
    expect(env).toMatchObject({ AGENT: "1", OPENCODE: "1", OPENCODE_TERMINAL: "1", TERM: "dumb" });
    expect(env).toMatchObject({ NO_COLOR: "1", COLORTERM: "", PAGER: "cat", GIT_PAGER: "cat" });
    expect(env).toMatchObject({ GIT_EDITOR: "false", GIT_TERMINAL_PROMPT: "0", PIP_NO_INPUT: "1" });
  });

  test("the server's AI_AGENT is kept, unless it is empty", () => {
    expect(fallbackVariables("2.6.6", "other-agent").AI_AGENT).toBe("other-agent");
    expect(fallbackVariables("2.6.6", "").AI_AGENT).toBe("opencode");
  });
});

test("the shell tool's own variables go on top of the environment the host built", () => {
  const env = withToolVariables({
    PATH: "/bin",
    AGENT: "0",
    AI_AGENT: "other-agent",
    GONE: undefined,
  });
  expect(env).toEqual({ PATH: "/bin", AGENT: "1", OPENCODE: "1", AI_AGENT: "other-agent" });
});

describe("a session's shell call", () => {
  const facts = {
    version: "2.6.6",
    aiAgent: undefined,
    validate: createValidator(() => {}),
    log: () => {},
  };
  const created = (command: string, env: Record<string, string | undefined>) => ({
    command,
    cwd: "/repo",
    timeout: 0,
    shell: "/bin/zsh",
    env,
  });

  test("gives OMH's run in that session the environment the host built for it, alone", async () => {
    const { stub } = stubHost();
    const envs = createShellEnvs(stub.context, facts);
    await envs.hold();
    envs.sent("ses_1", "bun test");
    await stub.fire(
      "shell:create.before",
      created("bun test", { PATH: "/tui/bin", HOME: undefined })
    );

    expect(envs.of("ses_1")).toEqual({
      env: { PATH: "/tui/bin", AGENT: "1", OPENCODE: "1", AI_AGENT: "opencode" },
      inherit: false,
    });
    expect(envs.of("ses_2")).toEqual({ env: fallbackVariables("2.6.6", undefined), inherit: true });
  });

  test("a line no hook let through, such as the user's own command, changes nothing", async () => {
    const { stub } = stubHost();
    const envs = createShellEnvs(stub.context, facts);
    await envs.hold();
    envs.sent("ses_1", "bun test");
    await stub.fire("shell:create.before", created("ls", { PATH: "/tui/bin" }));

    expect(envs.of("ses_1").inherit).toBe(true);
  });

  test("the latest call of the session counts, and the host's later changes to it do not", async () => {
    const { stub } = stubHost();
    const envs = createShellEnvs(stub.context, facts);
    await envs.hold();
    for (const path of ["/first", "/second"]) {
      envs.sent("ses_1", "ls");
      const input = created("ls", { PATH: path });
      await stub.fire("shell:create.before", input);
      input.env.PATH = "/changed";
    }

    expect(envs.of("ses_1").env.PATH).toBe("/second");
  });

  test("an input of another shape is dropped and logged", async () => {
    const { stub } = stubHost();
    const lines: LogLine[] = [];
    const log: Log = (event, fields) => {
      lines.push({ event, fields });
    };
    const envs = createShellEnvs(stub.context, { ...facts, validate: createValidator(log) });
    await envs.hold();
    envs.sent("ses_1", "ls");
    await stub.fire("shell:create.before", { command: "ls", environment: { PATH: "/tui/bin" } });

    expect(logged(lines, "invalid")).toHaveLength(1);
    expect(envs.of("ses_1").inherit).toBe(true);
  });

  test("a host that refuses the hook leaves OMH's run on the server's environment", async () => {
    const lines: LogLine[] = [];
    const log: Log = (event, fields) => {
      lines.push({ event, fields });
    };
    const refuses = { hook: () => Promise.reject(new Error("no shell hooks")) };
    const envs = createShellEnvs({ shell: refuses }, { ...facts, log });

    const release = await envs.hold();
    await release();

    expect(logged(lines, "error")).toHaveLength(1);
    expect(envs.of("ses_1").inherit).toBe(true);
  });
});

test("the tool hook holds the shell's while it lives, and sends each line as the host will run it", async () => {
  const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] }, { shell: "/bin/zsh" });
  const release = await host.onToolBefore(async () => ({ pipefail: true }));
  expect(stub.live()).toMatchObject({ "tool:execute.before": 1, "shell:create.before": 1 });
  await stub.fire("tool:execute.before", toolBefore({ command: "bun test | tail -5" }));
  const line = "set -o pipefail; bun test | tail -5";
  await stub.fire("shell:create.before", {
    command: line,
    cwd: "/repo",
    timeout: 0,
    shell: "/bin/zsh",
    env: { OMH_PROBE: "session" },
  });

  const result = await host.exec('printf %s "$OMH_PROBE"', {
    cwd: "/",
    timeoutMs: 10_000,
    signal: new AbortController().signal,
    session: { id: "ses_1" },
  });
  expect(result.output).toBe("session");
  await release();
  expect(stub.live()).toEqual({});
});

test("a call a handler refuses sends no line", async () => {
  const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] });
  await host.onToolBefore(async () => {
    throw new ToolRefusal("OMH: not this one.");
  });
  await expect(stub.fire("tool:execute.before", toolBefore({ command: "ls" }))).rejects.toThrow();
  const env = { OMH_PROBE: "refused" };
  await stub.fire("shell:create.before", {
    command: "ls",
    cwd: "/",
    timeout: 0,
    shell: "/bin/sh",
    env,
  });

  const result = await host.exec('printf %s "$OMH_PROBE"', {
    cwd: "/",
    timeoutMs: 10_000,
    signal: new AbortController().signal,
    session: { id: "ses_1" },
  });
  expect(result.output).toBe("");
});
