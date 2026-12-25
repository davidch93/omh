import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { createFakeHost } from "./fake";
import { ToolRefusal } from "./port";
import {
  AGENT,
  type AgentDef,
  type Answer,
  type HelperOptions,
  type ToolCall,
  type ToolResult,
} from "./types";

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
const stop = { session, agent: AGENT.conductor, cwd: "/repo", background: nothing };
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

describe("commands", () => {
  test("one that the user sends is a prompt to its agent, in its text, until its release", async () => {
    const { host, driver } = createFakeHost();
    const seen: unknown[] = [];
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt);
    });
    const text = (typed: string) => `Ship ${typed}`;
    const command = { name: "ship", description: "Push it", agent: AGENT.conductor, text };
    const release = await host.registerCommand(command);

    await driver.emitCommand("ship", "now", sent);
    expect(seen).toEqual([{ ...sent, text: "Ship now", agent: AGENT.conductor }]);

    await release();
    await expect(driver.emitCommand("ship", "now", sent)).rejects.toThrow('no command "ship"');
  });
});

describe("inbound hooks", () => {
  test("each emit reaches every live handler, in registration order", async () => {
    const { host, driver } = createFakeHost();
    const seen: string[] = [];
    await host.onUserPrompt(async (prompt) => {
      seen.push(`prompt ${prompt.session.id} to ${prompt.agent}: ${prompt.text}`);
    });
    await host.onToolAfter(async (call, result) => {
      seen.push(`after ${call.kind} exit ${result.exitCode}`);
    });
    await host.onIdle(async (idle) => {
      const { reports, shells } = idle.background;
      seen.push(`idle ${idle.session.id} (${idle.agent})`);
      seen.push(`awaiting ${reports} reports, still running: ${shells}`);
    });
    await host.onIdle(async (idle) => {
      seen.push(`idle again ${idle.session.id}`);
    });
    await host.onUsage(async (usage) => {
      seen.push(`usage ${usage.input}+${usage.output}`);
    });

    const spent = { input: 0, cacheRead: 0, output: 0, usd: 0 };
    const prompt = { id: "m1", session, text: "fix it", agent: AGENT.conductor, spent };
    await driver.emitUserPrompt(prompt);
    await driver.emitToolAfter(shell("bun test"), { exitCode: 1, output: "1 fail", ms: 1_200 });
    await driver.emitIdle({
      session: { id: "s2", parentID: "s1" },
      agent: AGENT.explore,
      cwd: "/repo",
      background: { reports: 2, shells: ["bun dev"] },
    });
    await driver.emitUsage({ session, input: 120, cacheRead: 900, output: 40, usd: 0.02 });

    expect(seen).toEqual([
      "prompt s1 to conductor: fix it",
      "after shell exit 1",
      "idle s2 (explore)",
      "awaiting 2 reports, still running: bun dev",
      "idle again s2",
      "usage 120+40",
    ]);
  });

  test("a tool call reaches its handlers by kind, with its command and cwd or its paths", async () => {
    const { host, driver } = createFakeHost();
    const seen: unknown[] = [];
    await host.onToolBefore(async (call) => {
      if (call.kind === "shell") seen.push(`${call.cwd}$ ${call.command}`);
      else if (call.kind === "edit") seen.push(call.paths);
      else seen.push(call.tool);
    });

    await driver.emitToolBefore(shell("git push"));
    await driver.emitToolBefore(edit(["/repo/a.ts"]));
    await driver.emitToolBefore(other);

    expect(seen).toEqual(["/repo$ git push", ["/repo/a.ts"], "web"]);
  });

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

  test("the run after an interrupt can stop while the interrupted stop's handler still runs", async () => {
    const { host, driver } = createFakeHost();
    const { promise: lingering, resolve: finish } = Promise.withResolvers<void>();
    const seen: string[] = [];
    await host.onIdle(async (_idle, signal) => {
      if (seen.length > 0) return void seen.push("the next stop runs");
      seen.push("the first stop waits");
      await lingering;
      seen.push(`the first stop ends, ${signal.aborted ? "aborted" : "not aborted"}`);
    });
    const interrupted = new AbortController();

    const first = driver.emitIdle(stop, interrupted.signal);
    interrupted.abort();
    await driver.emitIdle(stop);
    finish();
    await first;

    expect(seen).toEqual([
      "the first stop waits",
      "the next stop runs",
      "the first stop ends, aborted",
    ]);
  });

  test("a shell call runs with the longest timeout its handlers return", async () => {
    const { host, driver } = createFakeHost();
    const check = (call: ToolCall) => call.kind === "shell" && call.command === "bun run check";
    await host.onToolBefore(async (call) => (check(call) ? { timeoutMs: 600_000 } : undefined));
    await host.onToolBefore(async (call) =>
      call.kind === "shell" ? { timeoutMs: 300_000 } : undefined
    );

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

  test("a shell without pipefail runs the call without it", async () => {
    const { host, driver } = createFakeHost();
    driver.setPipefail(false);
    await host.onToolBefore(async () => ({ timeoutMs: 600_000, pipefail: true }));
    const seen: boolean[] = [];
    await host.onToolAfter(async (_, result) => {
      seen.push(result.pipefail);
    });
    const check = shell("bun run check | tail -40");
    expect(await driver.emitToolBefore(check)).toEqual({ kind: "allowed", timeoutMs: 600_000 });
    await driver.emitToolAfter(check, { exitCode: 0, output: "", ms: 1 });
    expect(seen).toEqual([false]);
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

  test("a release removes its handler, and a second release does nothing", async () => {
    const { host, driver } = createFakeHost();
    let idles = 0;
    const release = await host.onIdle(async () => {
      idles++;
    });
    expect(driver.live().onIdle).toBe(1);

    await release();
    await release();
    await driver.emitIdle(stop);

    expect(idles).toBe(0);
    expect(driver.live().onIdle).toBe(0);
  });
});

describe("outbound calls", () => {
  test("every outbound call is logged in order, and hooks and queries are not", async () => {
    const { host, driver } = createFakeHost({
      ask: () => ({ kind: "option", id: "stop" }),
      exec: () => ({ exitCode: 0 }),
      createHelper: () => ({ submits: [{ ok: true }] }),
      topAgent: () => "build",
    });
    const signal = neverAborts();
    const critic: AgentDef = { id: AGENT.critic, mode: "internal", permissions: { edit: "deny" } };
    const toScout = (agent: AgentDef) => agent;
    const review: HelperOptions<{ ok: boolean }> = {
      parent: session,
      agent: AGENT.critic,
      prompt: "Review the diff",
      permissions: { edit: "deny", shell: { allow: ["git diff"], deny: ["*--output*"] } },
      submit: { description: "Your defects", schema: z.object({ ok: z.boolean() }), maxInvalid: 2 },
      timeoutMs: 60_000,
      signal,
    };
    const run = { cwd: "/repo", timeoutMs: 60_000, signal, session };

    await host.onIdle(async () => {});
    await host.registerAgent(critic);
    await host.transformAgent(AGENT.explore, toScout);
    await host.postNotice(session, notice);
    await host.ask(session, question, { signal });
    await host.createHelper(review);
    await host.exec("bun run check", run);
    await host.hasOpenQuestion(session);
    await host.activeGoal(session);
    await host.topAgent(session);

    expect(driver.calls).toEqual([
      { method: "registerAgent", args: [critic] },
      { method: "transformAgent", args: [AGENT.explore, toScout] },
      { method: "postNotice", args: [session, notice] },
      { method: "ask", args: [session, question, { signal }] },
      { method: "createHelper", args: [review] },
      { method: "exec", args: ["bun run check", run] },
    ]);
  });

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

  test("returns the scripted exit code, output and duration", async () => {
    const { host } = createFakeHost({ exec: () => ({ exitCode: 1, output: "1 fail", ms: 1_500 }) });

    const result = await host.exec("bun test", { ...run, signal: neverAborts() });

    const ran = { exitCode: 1, output: "1 fail", ms: 1_500, timedOut: false };
    expect(result).toEqual({ kind: "ran", ...ran });
  });

  test("a scripted duration past the timeout is a timeout", async () => {
    const { host } = createFakeHost({ exec: () => ({ exitCode: 0, output: "slow", ms: 90_000 }) });

    const result = await host.exec("bun test", { ...run, signal: neverAborts() });

    const ran = { exitCode: null, output: "slow", ms: 60_000, timedOut: true };
    expect(result).toEqual({ kind: "ran", ...ran });
  });

  test("a run the host does not allow has no result", async () => {
    const { host } = createFakeHost({ exec: () => ({ refused: true }) });

    const result = await host.exec("bun test", { ...run, signal: neverAborts() });

    expect(result).toEqual({ kind: "refused" });
  });

  test("an abort ends a running command, and is not a timeout", async () => {
    const { host } = createFakeHost({ exec: () => new Promise(() => {}) });
    const controller = new AbortController();

    const running = host.exec("bun test", { ...run, signal: controller.signal });
    controller.abort();

    expect(await running).toMatchObject({ exitCode: null, timedOut: false });
  });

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
  test("the question stays open until the scripted answer comes", async () => {
    let answer: (given: Answer) => void = () => {};
    const { host } = createFakeHost({
      ask: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });

    const asked = host.ask(session, question, { signal: neverAborts() });
    expect(await host.hasOpenQuestion(session)).toBe(true);
    answer({ kind: "option", id: "continue" });

    expect(await asked).toEqual({ kind: "option", id: "continue" });
    expect(await host.hasOpenQuestion(session)).toBe(false);
  });

  test("an abort dismisses the question", async () => {
    const { host } = createFakeHost({ ask: () => new Promise(() => {}) });
    const controller = new AbortController();

    const asked = host.ask(session, question, { signal: controller.signal });
    controller.abort();

    expect(await asked).toEqual({ kind: "dismissed" });
    expect(await host.hasOpenQuestion(session)).toBe(false);
  });

  test("a scripted answer naming an option the question lacks rejects", async () => {
    const { host } = createFakeHost({ ask: () => ({ kind: "option", id: "maybe" }) });

    await expect(host.ask(session, question, { signal: neverAborts() })).rejects.toThrow(
      'the question has no option "maybe"'
    );
  });

  test("the agent at a session's top is the script's to give, and a question about it rejects without one", async () => {
    const { host } = createFakeHost({ topAgent: ({ parentID }) => parentID && "build" });

    expect(await host.topAgent({ id: "s2", parentID: "s1" })).toBe("build");
    expect(await host.topAgent(session)).toBeUndefined();
    await expect(createFakeHost().host.topAgent(session)).rejects.toThrow("not scripted");
  });

  test("a question the agent asked counts as open, and a goal can be set", async () => {
    const { host, driver } = createFakeHost();

    driver.setOpenQuestion(session, true);
    driver.setGoal(session, { text: "ship the release" });

    expect(await host.hasOpenQuestion(session)).toBe(true);
    expect(await host.activeGoal(session)).toEqual({ text: "ship the release" });

    driver.setOpenQuestion(session, false);
    driver.setGoal(session, undefined);

    expect(await host.hasOpenQuestion(session)).toBe(false);
    expect(await host.activeGoal(session)).toBeUndefined();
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

  test("a helper ends as failed once the schema refuses maxInvalid submits", async () => {
    const { host } = createFakeHost({
      createHelper: () => ({ submits: [{ defects: "one" }, { defects: 2 }, { defects: ["one"] }] }),
    });

    const result = await host.createHelper(review(neverAborts()));

    expect(result).toEqual({ kind: "failed", reason: "the schema refused 2 submits" });
  });

  test("a helper with no accepted submit fails", async () => {
    const { host } = createFakeHost({ createHelper: () => ({ submits: [{ defects: "one" }] }) });

    const result = await host.createHelper(review(neverAborts()));

    expect(result).toMatchObject({ kind: "failed" });
  });

  test("the result names the model of the options, else the one the script says", async () => {
    const { host } = createFakeHost({
      createHelper: () => ({ submits: [{ defects: [] }], model: "p/picked" }),
    });
    const options = review(neverAborts());

    expect(await host.createHelper(options)).toMatchObject({ model: "p/picked" });
    expect(await host.createHelper({ ...options, model: "p/named" })).toMatchObject({
      model: "p/named",
    });
  });

  test("a scripted duration past the timeout is a timeout", async () => {
    const { host } = createFakeHost({
      createHelper: () => ({ submits: [{ defects: [] }], ms: 90_000 }),
    });

    expect(await host.createHelper(review(neverAborts()))).toEqual({ kind: "timedOut" });
  });

  test("an abort ends a running helper", async () => {
    const { host } = createFakeHost({ createHelper: () => new Promise(() => {}) });
    const controller = new AbortController();

    const running = host.createHelper(review(controller.signal));
    controller.abort();

    expect(await running).toEqual({ kind: "aborted" });
  });
});

describe("agents", () => {
  test("agent() applies each live transform in order", async () => {
    const { host, driver } = createFakeHost();
    const explore: AgentDef = { id: AGENT.explore, mode: "subagent" };
    await host.registerAgent({ id: AGENT.conductor, mode: "primary" });
    const release = await host.transformAgent(AGENT.explore, (agent) => ({
      ...agent,
      model: "cheap/model",
      name: "first",
    }));
    await host.transformAgent(AGENT.explore, (agent) => ({ ...agent, name: "second" }));

    expect(driver.agent(AGENT.conductor)).toEqual({ id: AGENT.conductor, mode: "primary" });
    expect(driver.agent(AGENT.explore, explore)).toEqual({
      ...explore,
      model: "cheap/model",
      name: "second",
    });
    expect(driver.agent(AGENT.critic)).toBeUndefined();

    await release();

    expect(driver.agent(AGENT.explore, explore)).toEqual({ ...explore, name: "second" });
  });

  test("a live agent registered twice is refused, as a leaked reload would be", async () => {
    const { host, driver } = createFakeHost();
    const critic: AgentDef = { id: AGENT.critic, mode: "internal" };

    await host.registerAgent(critic);

    await expect(host.registerAgent(critic)).rejects.toThrow(
      'agent "critic" is already registered'
    );
    expect(driver.live()).toMatchObject({ registerAgent: 1 });
  });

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
