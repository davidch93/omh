import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HostPort } from "@omh/core";
import { tempDir } from "@omh/core/testing";
import { resourcesOf } from "./exec";
import { logged, stubHost, stubSession, toolBefore } from "./testing";

const session = { id: "ses_1" };

/** The result of `line` in `cwd`, which the host must let run. */
async function ran(host: HostPort, line: string, cwd: string, timeoutMs = 10_000) {
  const signal = new AbortController().signal;
  const outcome = await host.exec(line, { cwd, timeoutMs, signal, session });
  if (outcome.kind !== "ran") throw new Error(`the host refused \`${line}\``);
  return outcome;
}

describe("a run the host allows", () => {
  test("is the command line in a shell, with both streams in one output", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await ran(host, "pwd; echo out; echo err >&2; exit 3", dir.path);
    expect(result.exitCode).toBe(3);
    expect(result.output).toEndWith("\nout\nerr\n");
    expect(result.timedOut).toBe(false);
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  test("before the session's first shell call, a command gets the release's variables on the server's environment", async () => {
    await using dir = await tempDir();
    const seen = async (version: string, aiAgent?: string) => {
      const { host, lines } = stubHost({ version }, { aiAgent });
      const line = 'echo "$TERM $OPENCODE $AI_AGENT"; test -n "$HOME" && echo home';
      const result = await ran(host, line, dir.path);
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
    const result = await ran(host, line, dir.path);
    expect(result).toMatchObject({ exitCode: 0, output: "dumb session 1 opencode\nno-home\n" });
    expect(logged(lines, "exec")).toEqual([
      { event: "exec", fields: { session: "ses_1", environment: "session" } },
    ]);
    expect(logged(lines, "error")).toEqual([]);
  });

  test("a command past its timeout is stopped", async () => {
    await using dir = await tempDir();
    const { host } = stubHost();
    const result = await ran(host, "sleep 5", dir.path, 50);
    expect(result.timedOut).toBe(true);
  });
});

describe("the permission for a run", () => {
  /** OMH's run of a line that would leave a file, under `rule`. */
  async function asking(rule: "allow" | "ask" | "deny") {
    const dir = await tempDir();
    const { stub, host, lines } = stubHost();
    stub.permission = rule;
    const controller = new AbortController();
    const started = host.exec("touch ran", {
      cwd: dir.path,
      timeoutMs: 10_000,
      signal: controller.signal,
      session,
    });
    /** Resolves to the request once the host has opened it. */
    const opened = async () => {
      while (stub.requests.size === 0) await stub.settle();
      const [id = ""] = stub.requests.keys();
      return id;
    };
    return {
      stub,
      lines,
      started,
      opened,
      reply: async (decision: "once" | "always" | "reject") =>
        stub.context.permission.reply({ sessionID: "ses_1", requestID: await opened(), decision }),
      abort: () => controller.abort(),
      wrote: () => existsSync(join(dir.path, "ran")),
      [Symbol.asyncDispose]: () => dir[Symbol.asyncDispose](),
    };
  }

  test("is the one the Conductor's own call asks for, and `always` keeps it", async () => {
    await using run = await asking("allow");

    expect(await run.started).toMatchObject({ kind: "ran", exitCode: 0 });

    expect(run.wrote()).toBe(true);
    expect(run.stub.callsOf("permission.assert")).toEqual([
      {
        sessionID: "ses_1",
        agent: "conductor",
        action: "shell",
        resources: ["touch ran"],
        save: ["touch ran"],
        metadata: { source: "omh" },
      },
    ]);
  });

  test("denied, starts nothing, and logs the host's reason as no error", async () => {
    await using run = await asking("deny");

    expect(await run.started).toEqual({ kind: "refused" });

    expect(run.wrote()).toBe(false);
    const refused = "Error: Permission denied: shell";
    expect(run.lines).toEqual([{ event: "exec", fields: { session: "ses_1", refused } }]);
  });

  test("asked of the user, waits for their answer, and goes by it", async () => {
    await using yes = await asking("ask");
    await yes.opened();
    expect(yes.wrote()).toBe(false);
    await yes.reply("once");
    expect(await yes.started).toMatchObject({ kind: "ran" });
    expect(yes.wrote()).toBe(true);

    await using no = await asking("ask");
    await no.reply("reject");
    expect(await no.started).toEqual({ kind: "refused" });
    expect(no.wrote()).toBe(false);
  });

  test.each(["before the request opens", "once it is open"])(
    "aborted %s, leaves no request of OMH's open, and starts nothing",
    async (when) => {
      await using run = await asking("ask");
      const another = { id: "per_other", sessionID: "ses_1", metadata: { source: "other" } };
      if (when === "once it is open") await run.opened();
      run.stub.requests.set(another.id, another);
      run.abort();

      expect(await run.started).toEqual({ kind: "refused" });
      expect([...run.stub.requests.values()]).toEqual([another]);
      expect(run.wrote()).toBe(false);
    }
  );

  test("answered by the user as the run is aborted, starts nothing", async () => {
    await using run = await asking("ask");
    await run.opened();
    const { permission } = run.stub.context;
    const list = permission.list.bind(permission);
    permission.list = async (input) => {
      const open = await list(input);
      await run.reply("once");
      return open;
    };
    run.abort();

    expect(await run.started).toMatchObject({ exitCode: null });
    expect(run.wrote()).toBe(false);
  });

  test("is not asked for once the run was aborted", async () => {
    const { stub, host } = stubHost();
    const options = { cwd: "/", timeoutMs: 10_000, signal: AbortSignal.abort(), session };

    expect(await host.exec("true", options)).toEqual({ kind: "refused" });
    expect(stub.calls).toEqual([]);
  });
});

test.each([
  ["npm run a && npm run b", ["npm run a", "npm run b"]],
  ["cd . && npm run a", ["npm run a"]],
  ["CI=1 npm run a", ["CI=1 npm run a"]],
  ["! grep -r TODO src && npm run a", ["grep -r TODO src", "npm run a"]],
  ["npm run a \\$'\\' && npm run b && echo 'c'", ["npm run a \\$'\\'", "npm run b", "echo 'c'"]],
  ['pytest -m "not (slow or gpu)"', ['pytest -m "not (slow or gpu)"']],
  ["cdk synth", ["cdk synth"]],
])("`%s` asks for each of its commands, as the host's shell tool does", (line, resources) => {
  expect(resourcesOf(line)).toEqual(resources);
});

test("an `export` that the host's shell tool passes over is asked for too", () => {
  expect(resourcesOf("export PATH=bin && npm run a")).toEqual(["export PATH=bin", "npm run a"]);
});

test.each([
  ["npm run a $(npm run b)", ["npm run a $(npm run b)"]],
  ['npm run "`npm run b`"', ['npm run "`npm run b`"']],
  ["(cd web && npm run a)", ["npm run a)"]],
  ["cd $(npm run a)", []],
  ["npm run a > log", ["npm run a > log"]],
  // The shell reads no comment here.
  ["npm run a \\ # && npm run b", ["npm run a \\"]],
])("`%s` is more than plain commands, so it also asks as a whole", (line, seen) => {
  expect(resourcesOf(line)).toEqual([...seen, `/bin/sh -c ${line}`]);
});
