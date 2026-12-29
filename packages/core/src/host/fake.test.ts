import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { createFakeHost } from "./fake";
import { ToolRefusal } from "./port";
import { AGENT, type AgentDef, type HelperOptions, type ToolCall, type ToolResult } from "./types";

const session = { id: "s1" };
const neverAborts = () => new AbortController().signal;
const shell = (command: string): ToolCall => ({
  id: "call-1",
  step: "m1",
  session,
  tool: "shell",
  agent: AGENT.conductor,
  kind: "shell",
  command,
  cwd: "/repo",
});
const edit = (paths: string[]): ToolCall => ({
  id: "call-2",
  step: "m2",
  session,
  tool: "patch",
  agent: AGENT.conductor,
  kind: "edit",
  paths,
});
const other: ToolCall = {
  id: "call-3",
  step: "m3",
  session,
  tool: "web",
  agent: AGENT.conductor,
  kind: "other",
};
const nothing = { reports: 0, shells: [] };
const _stop = { session, agent: AGENT.conductor, cwd: "/repo", background: nothing };
const notice = { label: "OMH ✓ check passed", text: "The check passed on this tree." };
const question = {
  title: "the check still fails",
  text: "The check still fails. Keep fixing?",
  options: [
    { id: "continue", label: "Keep fixing" },
    { id: "stop", label: "Stop here" },
  ],
};

const sent = { id: "m1", session, spent: { input: 0, cacheRead: 0, output: 0, usd: 0 } };

describe("inbound hooks", () => {
  test("an emit refuses a payload its schema refuses, as the adapter does", async () => {
    const { driver } = createFakeHost();
    const noCommand = { id: "call-1", step: "m1", session, tool: "shell", kind: "shell" } as never;

    await expect(driver.emitToolBefore(noCommand)).rejects.toThrow();
  });

  test("the first ToolRefusal refuses the call, and later handlers do not run", async () => {
    const { host, driver } = createFakeHost();
    const ran: string[] = [];
    await host.onToolBefore(async () => {
      ran.push("first");
    });
    await host.onToolBefore(async (call) => {
      ran.push("guard");
      if (call.kind === "shell") throw new ToolRefusal("OMH: no passing check on this commit");
    });
    await host.onToolBefore(async () => {
      ran.push("last");
    });

    const edited = await driver.emitToolBefore(edit([]));
    const push = await driver.emitToolBefore(shell("git push"));

    expect(edited).toEqual({ kind: "allowed" });
    expect(push).toEqual({ kind: "refused", reason: "OMH: no passing check on this commit" });
    expect(ran).toEqual(["first", "guard", "last", "first", "guard"]);
  });

  test("a shell call runs with the longest timeout its handlers return", async () => {
    const { host, driver } = createFakeHost();
    const check = (call: ToolCall) => call.kind === "shell" && call.command === "bun run check";
    await host.onToolBefore(async (call) =>
      call.kind === "shell" ? { timeoutMs: 300_000 } : undefined
    );
    await host.onToolBefore(async (call) => (check(call) ? { timeoutMs: 600_000 } : undefined));

    expect(await driver.emitToolBefore(shell("bun run check"))).toEqual({
      kind: "allowed",
      timeoutMs: 600_000,
    });
    expect(await driver.emitToolBefore(shell("ls"))).toEqual({
      kind: "allowed",
      timeoutMs: 300_000,
    });
  });

  test("a shell call runs with pipefail when a handler asks, and its own result alone says so", async () => {
    const { host, driver } = createFakeHost();
    const piped = (call: ToolCall) => call.kind === "shell" && call.command.includes("| tail");
    await host.onToolBefore(async (call) =>
      piped(call) ? { timeoutMs: 600_000, pipefail: true } : { timeoutMs: 300_000 }
    );
    const seen: boolean[] = [];
    await host.onToolAfter(async (_, result) => {
      seen.push(result.pipefail);
    });
    const check = { ...shell("bun run check | tail -40"), id: "call-piped" };
    const ls = shell("ls");
    const ran = { exitCode: 0, output: "", ms: 1 };

    expect(await driver.emitToolBefore(check)).toEqual({
      kind: "allowed",
      timeoutMs: 600_000,
      pipefail: true,
    });
    expect(await driver.emitToolBefore(ls)).toEqual({ kind: "allowed", timeoutMs: 300_000 });
    await driver.emitToolAfter(ls, ran);
    await driver.emitToolAfter(check, ran);
    // A result delivered again reports no pipefail, as the adapter's does once it has let go.
    await driver.emitToolAfter(check, ran);
    expect(seen).toEqual([false, true, false]);
  });

  test("a call keeps its own timeout when a handler asks for pipefail alone", async () => {
    const { host, driver } = createFakeHost();
    await host.onToolBefore(async () => ({ pipefail: true }));
    const push = shell("git push | tail -5");
    expect(await driver.emitToolBefore(push)).toEqual({ kind: "allowed", pipefail: true });
    driver.setPipefail(false);
    expect(await driver.emitToolBefore(push)).toEqual({ kind: "allowed" });
  });

  test("a handler's line runs only with pipefail, and the result's call keeps the agent's own", async () => {
    const { host, driver } = createFakeHost();
    const command = "check && git status";
    await host.onToolBefore(async () => ({ pipefail: true, command }));
    const seen: ToolCall[] = [];
    await host.onToolAfter(async (call) => {
      seen.push(call);
    });
    const typed = shell("check; git status");
    expect(await driver.emitToolBefore(typed)).toEqual({
      kind: "allowed",
      pipefail: true,
      command,
    });
    await driver.emitToolAfter(typed, { exitCode: 0, output: "", ms: 1 });
    expect(seen).toEqual([typed]);
    driver.setPipefail(false);
    expect(await driver.emitToolBefore(typed)).toEqual({ kind: "allowed" });
  });

  test("two handlers' lines run neither, nor pipefail, as in the adapter", async () => {
    const { host, driver } = createFakeHost();
    await host.onToolBefore(async () => ({ pipefail: true, command: "check && git status" }));
    await host.onToolBefore(async () => ({ pipefail: true, command: "another line" }));
    const results: ToolResult[] = [];
    await host.onToolAfter(async (_, result) => {
      results.push(result);
    });
    const typed = shell("check; git status");
    expect(await driver.emitToolBefore(typed)).toEqual({ kind: "allowed" });
    await driver.emitToolAfter(typed, { exitCode: 0, output: "", ms: 1 });
    expect(results).toMatchObject([{ pipefail: false }]);
  });

  test("a change returned for a call that is not a shell call rejects", async () => {
    const { host, driver } = createFakeHost();
    await host.onToolBefore(async () => ({ timeoutMs: 600_000 }));

    await expect(driver.emitToolBefore(edit(["/repo/a.ts"]))).rejects.toThrow(
      'only a shell call can be changed, not "patch"'
    );
  });

  test("any other throw from a tool hook rejects, so the test sees the bug", async () => {
    const { host, driver } = createFakeHost();
    await host.onToolBefore(async () => {
      throw new Error("boom");
    });

    await expect(driver.emitToolBefore(other)).rejects.toThrow("boom");
  });
});

describe("outbound calls", () => {
  test("what the user saw and what an agent read are kept apart, each in order", async () => {
    const { host, driver } = createFakeHost({
      ask: () => ({ kind: "option", id: "stop" }),
      createHelper: () => ({}),
    });
    await host.onToolBefore(async () => {
      throw new ToolRefusal("not yet");
    });

    await host.postNotice(session, notice);
    await host.ask(session, question, { signal: neverAborts() });
    await driver.emitToolBefore(shell("git push"));
    await host.createHelper({
      parent: session,
      agent: AGENT.critic,
      prompt: "Review it.",
      permissions: { edit: "deny", shell: "deny" },
      submit: { description: "Report", schema: z.object({}), maxInvalid: 1 },
      timeoutMs: 1_000,
      signal: neverAborts(),
    });

    const { title, text } = question;
    expect(driver.shown).toEqual([notice.label, title, text, "Keep fixing", "Stop here"]);
    expect(driver.read).toEqual([notice.text, "not yet", "Review it.", "Report"]);
  });

  test("a command's description is shown at once, and its prompt read once it is sent", async () => {
    const { host, driver } = createFakeHost();
    const text = (typed: string) => `Ship ${typed}`;
    const command = { name: "ship", description: "Push it", agent: AGENT.conductor, text };

    await host.registerCommand(command);
    expect([driver.shown, driver.read]).toEqual([["Push it"], []]);
    await driver.emitCommand("ship", "now", sent);

    expect([driver.shown, driver.read]).toEqual([["Push it"], ["Ship now"]]);
  });

  test("a notice whose label is empty or spans lines is refused", async () => {
    const { host } = createFakeHost();

    for (const label of ["", "OMH ✗ check failed\nbun test exited 1"]) {
      await expect(host.postNotice(session, { label, text: "Fix the test." })).rejects.toThrow();
    }
  });

  test("a call the test did not script rejects", async () => {
    const { host } = createFakeHost();
    const run = { cwd: "/repo", timeoutMs: 1_000, signal: neverAborts(), session };

    await expect(host.exec("bun run check", run)).rejects.toThrow("exec() is not scripted");
  });
});

describe("exec", () => {
  const run = { cwd: "/repo", timeoutMs: 60_000, session };

  test("an aborted signal runs nothing", async () => {
    let runs = 0;
    const { host } = createFakeHost({
      exec: () => {
        runs++;
        return {};
      },
    });

    const result = await host.exec("bun test", { ...run, signal: AbortSignal.abort() });

    expect(result).toMatchObject({ exitCode: null, timedOut: false });
    expect(runs).toBe(0);
  });
});

describe("ask", () => {
  test("a scripted answer naming an option the question lacks rejects", async () => {
    const { host } = createFakeHost({ ask: () => ({ kind: "option", id: "maybe" }) });

    await expect(host.ask(session, question, { signal: neverAborts() })).rejects.toThrow(
      'the question has no option "maybe"'
    );
  });
});

describe("createHelper", () => {
  const Verdict = z.object({ defects: z.array(z.string()) });
  const review = (signal: AbortSignal): HelperOptions<z.infer<typeof Verdict>> => ({
    parent: session,
    agent: AGENT.critic,
    prompt: "Review the diff",
    permissions: { edit: "deny", shell: "deny" },
    submit: { description: "Your defects", schema: Verdict, maxInvalid: 2 },
    timeoutMs: 60_000,
    signal,
  });

  test("the first submit the schema accepts is the result", async () => {
    const { host } = createFakeHost({
      createHelper: () => ({ submits: [{ defects: "one" }, { defects: ["one"] }] }),
    });

    const result = await host.createHelper(review(neverAborts()));

    expect(result).toEqual({ kind: "submitted", value: { defects: ["one"] } });
  });
});

describe("agents", () => {
  test("a second default agent is refused, since the host keeps only one", async () => {
    const { host, driver } = createFakeHost();
    const second: AgentDef = { id: AGENT.critic, mode: "primary", default: true };

    const release = await host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      default: true,
    });

    expect(driver.agent(AGENT.conductor)?.default).toBe(true);
    await expect(host.registerAgent(second)).rejects.toThrow(
      'agent "conductor" is already the default'
    );

    await release();

    await expect(host.registerAgent(second)).resolves.toBeFunction();
  });

  test("a default that is no primary agent is refused, since the host would pass over it", async () => {
    const { host } = createFakeHost();
    const hidden: AgentDef = { id: AGENT.critic, mode: "internal", default: true };

    await expect(host.registerAgent(hidden)).rejects.toThrow(
      'agent "critic" is no primary agent, so no default'
    );
  });
});
