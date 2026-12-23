import { describe, expect, test } from "bun:test";
import { AGENT, type HelperOptions, type Idle, ToolRefusal, type UsageUpdate } from "@omh/core";
import { z } from "zod";
import { BACKGROUND_REFUSAL, toolRefusal } from "./hooks/tools";
import { createOpenCodeHost } from "./host";
import { RULES_ONLY } from "./metadata";
import {
  createStub,
  hostAgent,
  type Stub,
  type StubAgent,
  stubHost,
  stubSession,
  toolBefore,
} from "./testing";

const Verdict = z.object({ verdict: z.enum(["pass", "fail"]), notes: z.string() });
type Verdict = z.infer<typeof Verdict>;

function options(overrides: Partial<HelperOptions<Verdict>> = {}): HelperOptions<Verdict> {
  return {
    parent: { id: "ses_parent" },
    agent: AGENT.critic,
    prompt: "Review the diff.",
    model: "anthropic/claude-haiku-5-5",
    permissions: { edit: "deny", shell: { allow: ["git diff"] } },
    submit: { description: "Your verdict.", schema: Verdict, maxInvalid: 2 },
    timeoutMs: 60_000,
    signal: new AbortController().signal,
    ...overrides,
  };
}

const helperID = "ses_helper1";

function submit(stub: Stub, input: unknown, sessionID = helperID) {
  const tool = stub.tools().find((t) => t.name === "submit");
  if (!tool) throw new Error("no submit tool");
  return tool.execute(input, { sessionID });
}

function ended(stub: Stub, type: string, data: Record<string, unknown> = {}) {
  stub.emit({ type, data: { sessionID: helperID, ...data } });
}

describe("a helper's session", () => {
  test("has no host parent, its parent in its metadata, OMH's title and its own rules", async () => {
    const { stub, host } = stubHost({ sessions: [stubSession("ses_parent")] });
    stub.onPrompt = () => submit(stub, { verdict: "pass", notes: "" }).then(() => {});
    await host.createHelper(options());
    expect(stub.callsOf("session.create")).toEqual([
      {
        title: "OMH critic",
        agent: "critic",
        location: { directory: "/repo" },
        metadata: { omh: { parentID: "ses_parent" } },
        permissions: [
          { action: "*", resource: "*", effect: "deny" },
          { action: "read", resource: "*", effect: "allow" },
          { action: "glob", resource: "*", effect: "allow" },
          { action: "grep", resource: "*", effect: "allow" },
          { action: "submit", resource: "*", effect: "allow" },
          { action: "shell", resource: "git diff *", effect: "allow" },
          { action: "shell", resource: "*>*", effect: "deny" },
        ],
        model: { providerID: "anthropic", id: "claude-haiku-5-5" },
      },
    ]);
    expect(stub.callsOf("session.prompt")).toEqual([
      { sessionID: helperID, text: "Review the diff." },
    ]);
  });

  test("reports its parent in every hook and usage update", async () => {
    const { stub, host } = stubHost();
    const stops: Idle[] = [];
    const usage: UsageUpdate[] = [];
    await host.onIdle(async (idle) => {
      stops.push(idle);
    });
    await host.onUsage(async (update) => {
      usage.push(update);
    });
    stub.onPrompt = async () => {
      await stub.fire("session:experimental.idle", { sessionID: helperID, background: [] });
      stub.emit({
        type: "session.usage.updated",
        data: {
          sessionID: helperID,
          cost: 0,
          tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      });
      await stub.settle();
      await submit(stub, { verdict: "pass", notes: "" });
    };
    await host.createHelper(options());
    expect(stops[0]?.session).toEqual({ id: helperID, parentID: "ses_parent" });
    expect(usage[0]?.session).toEqual({ id: helperID, parentID: "ses_parent" });
  });

  test("a fresh adapter reads the parent from the session's metadata", async () => {
    const stub = createStub({
      sessions: [stubSession(helperID, { metadata: { omh: { parentID: "ses_parent" } } })],
    });
    const host = createOpenCodeHost(stub.context, { log: () => {}, home: "/home/user" });
    const usage: UsageUpdate[] = [];
    await host.onUsage(async (update) => {
      usage.push(update);
    });
    stub.emit({
      type: "session.usage.updated",
      data: {
        sessionID: helperID,
        cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    });
    await stub.settle();
    expect(usage[0]?.session).toEqual({ id: helperID, parentID: "ses_parent" });
  });

  test("is held to its own rules, not its agent's: it may submit, and run no script", async () => {
    const closed = { action: "*", resource: "*", effect: "deny" as const };
    const explore = hostAgent("explore", { mode: "subagent", permissions: [closed] });
    const { stub, host } = stubHost({ agents: [explore] });
    await host.transformAgent(AGENT.explore, (agent) => agent);
    stub.agents();
    const call = (tool: string) =>
      stub
        .fire(
          "tool:execute.before",
          toolBefore({}, { tool, sessionID: helperID, agent: AGENT.explore })
        )
        .then(
          () => "ran",
          (error: Error) => error.message
        );
    const read: string[] = [];
    stub.onPrompt = async () => {
      read.push(await call("submit"), await call("execute"));
      await submit(stub, { verdict: "pass", notes: "" });
    };
    await host.createHelper(options({ agent: AGENT.explore }));
    expect(read).toEqual(["ran", toolRefusal(AGENT.explore, "execute")]);
  });

  test("runs a plain line, and none in the background or that sets a variable", async () => {
    const { stub, host } = stubHost();
    const shell = (input: Record<string, unknown>) =>
      stub
        .fire("tool:execute.before", toolBefore(input, { sessionID: helperID, agent: "critic" }))
        .catch((error: unknown) => error);
    let refused: unknown[] = [];
    stub.onPrompt = async () => {
      // Its rules are OMH's own, so they hold even when the host can't read the session.
      stub.sessions.delete(helperID);
      const command = "git diff";
      refused = [
        await shell({ command, background: true }),
        await shell({ command: `export GIT_EXTERNAL_DIFF=evil; ${command}` }),
        await shell({ command }),
      ].filter((result) => result instanceof Error);
      await submit(stub, { verdict: "pass", notes: "" });
    };
    await host.createHelper(options());
    expect(refused).toEqual([
      new ToolRefusal(BACKGROUND_REFUSAL),
      new ToolRefusal("OMH: the critic agent may not run export GIT_EXTERNAL_DIFF=evil."),
    ]);
  });
});

describe("the user's rules in a helper's session", () => {
  /** What `check`, which its session's own rules allow, comes to while a helper lives. */
  async function judged(user: Stub["permission"], action: string, resource: string) {
    const { stub, host } = stubHost();
    stub.permission = user;
    let judged: Record<string, unknown> = {};
    stub.onPrompt = async () => {
      const check = { sessionID: helperID, agent: "critic", action, resources: [resource] };
      const fired = { ...check, effect: "allow" };
      judged = await stub.fire<Record<string, unknown>>("permission:evaluate", fired);
      await submit(stub, { verdict: "pass", notes: "" });
    };
    await host.createHelper(options());
    expect(stub.live()).toEqual({});
    expect(stub.requests.size).toBe(0);
    return {
      effect: judged.effect,
      message: judged.message,
      asked: stub.callsOf("permission.assert"),
    };
  }

  test("what they deny in its parent's session is denied, in the host's words", async () => {
    const { asked, ...denied } = await judged("deny", "read", ".env");
    expect(denied).toEqual({ effect: "deny", message: "Permission denied: read" });
    expect(asked).toEqual([
      {
        sessionID: "ses_parent",
        agent: "critic",
        action: "read",
        resources: [".env"],
        metadata: RULES_ONLY,
      },
    ]);
  });

  test.each(["allow", "ask"] as const)(
    "where they say %s, what the helper may do runs, and nobody is asked",
    async (user) => {
      expect((await judged(user, "shell", "git diff")).effect).toBe("allow");
    }
  );

  test("they lift none of its own denies, and are not asked for those", async () => {
    const { effect, asked } = await judged("allow", "shell", "git push");
    expect(effect).toBe("deny");
    expect(asked).toEqual([]);
  });

  test("they don't hold its `submit`, which is OMH's own", async () => {
    const { effect, asked } = await judged("deny", "submit", "*");
    expect(effect).toBe("allow");
    expect(asked).toEqual([]);
  });
});

describe("a helper's model", () => {
  const { model: _, ...unnamed } = options();
  const own = { providerID: "p", id: "own", variant: "low" };

  /**
   * The model of a helper whose parent's last reply came from `p/last`, at effort level `high`: what
   * its session is created with, and what its result says.
   */
  async function modelOf(helper: HelperOptions<Verdict>, inConfig: Partial<StubAgent> = {}) {
    const { stub, host } = stubHost({ agents: [hostAgent(AGENT.critic, inConfig)] });
    const reply = (id: string) => ({
      type: "assistant",
      model: { providerID: "p", id, variant: "high" },
    });
    const said = [reply("first"), { type: "user" }, reply("last"), { type: "synthetic" }];
    stub.messages.set("ses_parent", said);
    stub.onPrompt = () => submit(stub, { verdict: "pass", notes: "" }).then(() => {});
    const result = await host.createHelper(helper);
    const [created] = stub.callsOf("session.create") as { model: unknown }[];
    return [created?.model, result.model];
  }

  test("is its parent's, from the last reply and without the effort level", async () => {
    expect(await modelOf(unnamed)).toEqual([{ providerID: "p", id: "last" }, "p/last"]);
  });

  test("is the one the user's config gives its agent over that, with the effort level", async () => {
    expect(await modelOf(unnamed, { model: own })).toEqual([own, "p/own#low"]);
  });

  test("is the one its options name over both, with the effort level", async () => {
    const named = { ...unnamed, model: "p/named#max" };
    const ref = { providerID: "p", id: "named", variant: "max" };
    expect(await modelOf(named, { model: own })).toEqual([ref, "p/named#max"]);
  });

  test("is never the host's own pick: with no reply to take one from, no session starts", async () => {
    const { stub, host } = stubHost({ agents: [hostAgent(AGENT.critic)] });
    expect(await host.createHelper(unnamed)).toEqual({
      kind: "failed",
      reason: "no model to run on: its parent has not replied yet",
    });
    expect(stub.calls).toEqual([]);
    expect(stub.live()).toEqual({});
  });
});

describe("submit", () => {
  test("only a live helper's requests offer it, with the helper's schema", async () => {
    const { stub, host } = stubHost();
    const tools: Record<string, string[]> = {};
    let schema: unknown;
    stub.onPrompt = async () => {
      for (const sessionID of [helperID, "ses_other"]) {
        const request = await stub.fire("session:context", {
          sessionID,
          messages: [],
          tools: {
            read: { description: "Read", input: {} },
            submit: { description: "", input: {} },
          },
        });
        tools[sessionID] = Object.keys(request.tools);
        if (sessionID === helperID) schema = request.tools.submit;
      }
      await submit(stub, { verdict: "pass", notes: "" });
    };
    expect(stub.tools()).toEqual([]);
    await host.createHelper(options());
    expect(tools).toEqual({ [helperID]: ["read", "submit"], ses_other: ["read"] });
    expect(schema).toEqual({
      description: "Your verdict.",
      input: z.toJSONSchema(Verdict),
    });
    expect(stub.tools()).toEqual([]);
  });

  test("is registered once, without code mode, and refuses another session", async () => {
    const { stub, host } = stubHost();
    let other: unknown;
    stub.onPrompt = async () => {
      const [tool] = stub.tools();
      expect(stub.tools()).toHaveLength(1);
      expect(tool?.options).toEqual({ codemode: false });
      other = await submit(stub, { verdict: "pass", notes: "" }, "ses_other").catch(
        (error: Error) => error.message
      );
      await submit(stub, { verdict: "pass", notes: "" });
    };
    await host.createHelper(options());
    expect(other).toBe("OMH: submit is only for the helper sessions OMH starts.");
  });

  test("a refused submit returns the schema's issues, and the last one ends the helper", async () => {
    const { stub, host } = stubHost();
    const replies: string[] = [];
    stub.onPrompt = async () => {
      for (const input of [{ verdict: "maybe" }, { verdict: "pass" }]) {
        replies.push((await submit(stub, input).catch((error: Error) => error.message)) as string);
      }
    };
    const result = await host.createHelper(options());
    expect(result).toMatchObject({ kind: "failed", reason: "the schema refused 2 submits" });
    expect(replies.join("\n\n")).toMatchInlineSnapshot(`
      "OMH: the submit does not match its schema.
      ✖ Invalid option: expected one of "pass"|"fail"
        → at verdict
      ✖ Invalid input: expected string, received undefined
        → at notes
      Fix it and call submit again.

      OMH: the submit does not match its schema.
      ✖ Invalid input: expected string, received undefined
        → at notes
      That was the last attempt."
    `);
    expect(stub.callsOf("session.remove")).toEqual([{ sessionID: helperID }]);
  });

  test("an accepted submit is the result", async () => {
    const { stub, host } = stubHost();
    let reply: unknown;
    stub.onPrompt = async () => {
      reply = await submit(stub, { verdict: "fail", notes: "a.ts:3", extra: 1 });
    };
    const result = await host.createHelper(options());
    expect(result).toMatchObject({
      kind: "submitted",
      value: { verdict: "fail", notes: "a.ts:3" },
    });
    expect(reply).toEqual({ content: "Submitted. Nothing else is needed." });
  });
});

describe("a helper ends once, and its session is removed", () => {
  async function outcome(
    run: (stub: Stub, controller: AbortController) => void,
    timeoutMs = 60_000
  ) {
    const { stub, host } = stubHost();
    const controller = new AbortController();
    stub.onPrompt = () => run(stub, controller);
    const result = await host.createHelper(options({ timeoutMs, signal: controller.signal }));
    // A late event or submit after the result changes nothing.
    ended(stub, "session.execution.succeeded");
    await stub.settle();
    return { result, stub };
  }

  test.each([
    [
      "a submit",
      (stub: Stub) => void submit(stub, { verdict: "pass", notes: "" }),
      { kind: "submitted", value: { verdict: "pass", notes: "" } },
    ],
    [
      "a stop without one",
      (stub: Stub) => ended(stub, "session.execution.succeeded"),
      { kind: "failed", reason: "it stopped without a submit its schema accepts" },
    ],
    [
      "a failed run",
      (stub: Stub) =>
        ended(stub, "session.execution.failed", {
          error: { type: "provider", message: "Model not found: x/y" },
        }),
      { kind: "failed", reason: "Model not found: x/y" },
    ],
    [
      "an interrupt",
      (stub: Stub) => ended(stub, "session.execution.interrupted", { reason: "user" }),
      { kind: "failed", reason: "the host interrupted it (user)" },
    ],
    [
      "the signal",
      (_: Stub, controller: AbortController) => controller.abort(),
      { kind: "aborted" },
    ],
  ])("on %s", async (_, run, expected) => {
    const { result, stub } = await outcome(run);
    expect(result).toEqual({ ...(expected as typeof result), model: "anthropic/claude-haiku-5-5" });
    expect(stub.callsOf("session.remove")).toEqual([{ sessionID: helperID }]);
    expect(stub.live()).toEqual({});
    expect(stub.sessions.has(helperID)).toBe(false);
  });

  test("on the timeout", async () => {
    const { result, stub } = await outcome(() => {}, 1);
    expect(result).toMatchObject({ kind: "timedOut" });
    expect(stub.callsOf("session.remove")).toEqual([{ sessionID: helperID }]);
    expect(stub.live()).toEqual({});
  });

  test("on a host call that fails, with the host's message", async () => {
    const { result, stub } = await outcome(() => {
      throw new Error("Model unavailable: stub/ghost");
    });
    expect(result).toMatchObject({ kind: "failed", reason: "Model unavailable: stub/ghost" });
    expect(stub.callsOf("session.remove")).toEqual([{ sessionID: helperID }]);
    expect(stub.live()).toEqual({});
  });

  test("a signal aborted before the start starts nothing", async () => {
    const { stub, host } = stubHost();
    const controller = new AbortController();
    controller.abort();
    expect(await host.createHelper(options({ signal: controller.signal }))).toEqual({
      kind: "aborted",
    });
    expect(stub.calls).toEqual([]);
  });

  test("a model that is not provider/model fails before any session", async () => {
    const { stub, host } = stubHost();
    expect(await host.createHelper(options({ model: "sonnet" }))).toEqual({
      kind: "failed",
      reason: 'the model "sonnet" is not "provider/model"',
    });
    expect(stub.calls).toEqual([]);
  });
});
