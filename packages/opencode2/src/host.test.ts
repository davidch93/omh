import { describe, expect, test } from "bun:test";
import { AGENT, start } from "@omh/core";
import { gitRepo, tempDir } from "@omh/core/testing";
import { createOpenCodeHost } from "./host";
import { createStub, logged, stubHost, stubSession, toolBefore } from "./testing";

const session = { id: "ses_1" };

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

describe("exec", () => {
  test("runs the command line in a shell, with both streams in one output", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await host.exec("pwd; echo out; echo err >&2; exit 3", {
      cwd: dir.path,
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      session,
    });
    expect(result.exitCode).toBe(3);
    expect(result.output).toEndWith("\nout\nerr\n");
    expect(result.timedOut).toBe(false);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  test("before the session's first shell call, a command gets the release's variables on the server's environment", async () => {
    await using dir = await tempDir();
    const options = { cwd: dir.path, timeoutMs: 10_000, signal: new AbortController().signal };
    const seen = async (version: string, aiAgent?: string) => {
      const { host, lines } = stubHost({ version }, { aiAgent });
      const line = 'echo "$TERM $OPENCODE $AI_AGENT"; test -n "$HOME" && echo home';
      const result = await host.exec(line, { ...options, session });
      return { output: result.output.trim(), logged: logged(lines, "exec") };
    };
    const server = [{ event: "exec", fields: { session: "ses_1", environment: "server" } }];
    expect(await seen("2.5.1")).toEqual({
      output: "xterm-256color 1 opencode\nhome",
      logged: server,
    });
    expect((await seen("2.6.6", "other-agent")).output).toBe("dumb 1 other-agent\nhome");
  });

  test("after it, a command gets the environment the host gave that call, and no other", async () => {
    await using dir = await tempDir();
    const { stub, host, lines } = stubHost({ version: "2.6.6", sessions: [stubSession("ses_1")] });
    await host.onToolBefore(async () => undefined);
    await stub.fire("tool:execute.before", toolBefore({ command: "ls" }));
    const env = { PATH: "/nowhere", TERM: "dumb", OMH_PROBE: "session" };
    const input = { command: "ls", cwd: dir.path, timeout: 0, shell: "/bin/zsh", env };
    await stub.fire("shell:create.before", input);

    const line = 'echo "$TERM $OMH_PROBE $AGENT $AI_AGENT"; test -z "$HOME" && echo no-home';
    const options = { cwd: dir.path, timeoutMs: 10_000, signal: new AbortController().signal };
    const result = await host.exec(line, { ...options, session });
    expect(result).toMatchObject({ exitCode: 0, output: "dumb session 1 opencode\nno-home\n" });
    expect(logged(lines, "exec")).toEqual([
      { event: "exec", fields: { session: "ses_1", environment: "session" } },
    ]);
    expect(logged(lines, "error")).toEqual([]);
  });

  test("a command past its timeout is stopped", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await host.exec("sleep 5", {
      cwd: dir.path,
      timeoutMs: 50,
      signal: new AbortController().signal,
      session,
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
    "shell:create.before": 1,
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
