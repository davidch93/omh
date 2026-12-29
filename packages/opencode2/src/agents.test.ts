import { describe, expect, test } from "bun:test";
import { AGENT, type AgentDef, ToolRefusal } from "@omh/core";
import { BACKGROUND_REFUSAL, toolRefusal } from "./permissions/unseen";
import { hostAgent, logged, stubHost, stubSession, toolBefore } from "./testing";

const projectRules = [
  { action: "edit", resource: "*", effect: "deny" as const },
  { action: "edit", resource: ".opencode/plans/*.md", effect: "allow" as const },
];

const agents = () => [
  hostAgent("build"),
  hostAgent("plan", {
    instructions: { selected: "Plan only.", unselected: "Plan mode is off." },
    permissions: projectRules,
    color: "#ff8800",
    model: { providerID: "anthropic", id: "claude-opus-5-5" },
  }),
  hostAgent("explore", { mode: "subagent", system: "Search.", instructions: "Find things." }),
];

const sessions = [
  stubSession("ses_1"),
  // A Scout's session copies its parent's rules, which a client of the host can set.
  stubSession("ses_lenient", {
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
  }),
];

describe("a registered agent", () => {
  test("an internal agent is a hidden primary one, with OMH's prompt, model and rules", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.registerAgent({
      id: AGENT.critic,
      mode: "internal",
      name: "Professor Snape — Critic",
      color: "#336699",
      model: "anthropic/claude-sonnet-5-5",
      prompt: "Review the diff.",
      permissions: { edit: "deny", shell: { allow: ["git diff"] } },
    });
    expect(stub.agents().find((agent) => agent.id === AGENT.critic)).toEqual({
      id: AGENT.critic,
      name: "Professor Snape — Critic",
      mode: "primary",
      hidden: true,
      color: "#336699",
      model: { providerID: "anthropic", id: "claude-sonnet-5-5" },
      instructions: expect.anything(),
      permissions: [
        { action: "edit", resource: "*", effect: "deny" },
        { action: "shell", resource: "*", effect: "deny" },
        { action: "shell", resource: "git diff *", effect: "allow" },
        { action: "shell", resource: "*>*", effect: "deny" },
      ],
    });
    expect(stub.callsOf("agent.reload")).toHaveLength(1);
  });

  test("its prompt is framed with its id, since its display name holds a persona", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.registerAgent({
      id: AGENT.critic,
      mode: "internal",
      name: "Professor Snape — Critic",
      prompt: "Review the diff.",
    });
    expect(
      stub.agents().find((agent) => agent.id === AGENT.critic)?.instructions
    ).toMatchInlineSnapshot(`
        {
          "selected": 
        "You are the critic agent. Follow these instructions while you are the critic agent:
        Review the diff."
        ,
          "unselected": "You are no longer the critic agent. Stop following the instructions you were given as the critic agent. Keep following anything the user asked for.",
        }
      `);
  });

  test("its release removes it, and the host reloads", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    const release = await host.registerAgent({ id: AGENT.conductor, mode: "primary" });
    expect(stub.agents().map((agent) => agent.id)).toContain(AGENT.conductor);
    await release();
    expect(stub.agents()).toEqual(agents());
    expect(stub.callsOf("agent.reload")).toHaveLength(2);
    expect(stub.live()).toEqual({});
  });

  test("one registered as the default is the first the host lists, until its release", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    const first = () => stub.agents()[0]?.id;
    await host.registerAgent({ id: AGENT.critic, mode: "internal" });
    expect(first()).toBe("build");
    const release = await host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      default: true,
    });
    expect(first()).toBe(AGENT.conductor);
    await release();
    expect(first()).toBe("build");
  });

  test("the same id twice is a bug", async () => {
    const { host } = stubHost();
    await host.registerAgent({ id: AGENT.critic, mode: "internal" });
    await expect(host.registerAgent({ id: AGENT.critic, mode: "internal" })).rejects.toThrow(
      'agent "critic" is already registered'
    );
  });
});

describe("a transformed host agent", () => {
  test("the transform sees the host's name, colour, model and mode, but no prompt or rules", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    const seen: AgentDef[] = [];
    await host.transformAgent(AGENT.plan, (agent) => {
      seen.push(agent);
      return agent;
    });
    await host.transformAgent(AGENT.explore, (agent) => {
      seen.push(agent);
      return agent;
    });
    stub.agents();
    expect(seen).toEqual([
      {
        id: AGENT.plan,
        mode: "primary",
        name: "plan",
        color: "#ff8800",
        model: "anthropic/claude-opus-5-5",
      },
      { id: AGENT.explore, mode: "subagent", name: "explore" },
    ]);
  });

  test("a transform that changes nothing leaves the agent as the host built it", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.transformAgent(AGENT.plan, (agent) => agent);
    expect(stub.agents()).toEqual(agents());
  });

  test("its prompt follows the agent's instructions, and its rules follow the agent's", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.transformAgent(AGENT.plan, (agent) => ({
      ...agent,
      prompt: "Write the plan file.",
      permissions: { shell: { allow: ["git log"], deny: ["* --output*"] } },
    }));
    await host.transformAgent(AGENT.explore, (agent) => ({
      ...agent,
      name: "Hermione Granger — Scout",
      prompt: "Report what you find.",
    }));
    const [, plan, explore] = stub.agents();
    expect(plan?.instructions).toEqual({
      selected: "Plan only.\n\nWrite the plan file.",
      unselected: "Plan mode is off.",
    });
    expect(plan?.permissions).toEqual([
      ...projectRules,
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "git log *", effect: "allow" },
      { action: "shell", resource: "*>*", effect: "deny" },
      { action: "shell", resource: "* --output*", effect: "deny" },
    ]);
    expect(explore).toMatchObject({
      name: "Hermione Granger — Scout",
      system: "Search.",
      instructions: {
        selected: expect.stringMatching(
          /the explore agent:\nFind things\.\n\nReport what you find\.$/
        ),
      },
      permissions: [],
    });
    expect(JSON.stringify(explore)).not.toMatch(/You are the Hermione/);
  });

  test("a rename alone frames the host's text instructions with the id; other changes leave them", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.transformAgent(AGENT.explore, (agent) => ({
      ...agent,
      name: "Hermione Granger — Scout",
    }));
    await host.transformAgent(AGENT.plan, (agent) => ({ ...agent, color: "#00ff00" }));
    const [, plan, explore] = stub.agents();
    expect(explore?.instructions).toEqual({
      selected: expect.stringMatching(/the explore agent:\nFind things\.$/),
      unselected: expect.stringContaining("no longer the explore agent"),
    });
    expect(plan?.instructions).toEqual({ selected: "Plan only.", unselected: "Plan mode is off." });
  });

  test("a transform that throws or breaks the schema is skipped", async () => {
    const { stub, host, lines } = stubHost({ agents: agents() });
    await host.transformAgent(AGENT.plan, () => {
      throw new Error("boom");
    });
    await host.transformAgent(AGENT.plan, (agent) => ({ ...agent, color: "orange" }));
    expect(stub.agents()).toEqual(agents());
    expect(logged(lines, "error")).toHaveLength(2);
  });
});

describe("rules over the project's", () => {
  async function evaluating() {
    const { stub, host } = stubHost({ agents: agents(), sessions });
    await host.transformAgent(AGENT.explore, (agent) => ({
      ...agent,
      permissions: { edit: "deny", shell: { allow: ["git log", "rg"] } },
    }));
    stub.agents();
    const evaluate = async (check: Record<string, unknown>) =>
      stub.fire<Record<string, unknown>>("permission:evaluate", {
        sessionID: "ses_1",
        agent: AGENT.explore,
        effect: "allow",
        ...check,
      });
    return { stub, evaluate };
  }

  test("a line is refused for any of its commands, by name", async () => {
    const { evaluate } = await evaluating();
    const check = await evaluate({ action: "shell", resources: ["rg TODO", "git push"] });
    expect(check).toMatchObject({
      effect: "deny",
      message: "OMH: the explore agent may not run git push.",
    });
  });

  test("an edit the project allowed is refused", async () => {
    const { evaluate } = await evaluating();
    const check = await evaluate({ action: "edit", resources: ["src/a.ts"] });
    expect(check).toMatchObject({
      effect: "deny",
      message: "OMH: the explore agent may not use edit on src/a.ts.",
    });
  });

  test("a session that allows all lifts no deny, and the host is not asked for its rules", async () => {
    const { stub, evaluate } = await evaluating();
    const sessionID = "ses_lenient";
    const push = await evaluate({ sessionID, action: "shell", resources: ["git push"] });
    expect(push.message).toBe("OMH: the explore agent may not run git push.");
    const edit = await evaluate({ sessionID, action: "edit", resources: ["src/a.ts"] });
    expect(edit.effect).toBe("deny");
    const log = await evaluate({ sessionID, action: "shell", resources: ["git log"] });
    expect(log.effect).toBe("allow");
    expect(stub.callsOf("session.get")).toEqual([]);
  });

  test("the Conductor may start a Scout and the user's own subagent, and never a denied one, whatever its session allows", async () => {
    const { stub, host } = stubHost({ agents: agents(), sessions });
    await host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      permissions: { subagents: { deny: [AGENT.general] } },
    });
    stub.agents();
    const start = (agent: string) =>
      stub.fire<Record<string, unknown>>("permission:evaluate", {
        sessionID: "ses_lenient",
        agent: AGENT.conductor,
        action: "subagent",
        resources: [agent],
        effect: "allow",
      });
    expect((await start("general")).message).toBe(
      "OMH: the conductor agent may not start general."
    );
    for (const agent of [AGENT.explore, "mine"]) {
      expect((await start(agent)).effect).toBe("allow");
    }
  });

  test("a script of an agent that only reads opens a web page, and sends nothing to one", async () => {
    const { evaluate } = await evaluating();
    const web = { action: "webfetch", resources: ["https://example.com/"] };
    const by = (method: string) => ({ ...web, metadata: { method, url: "https://example.com/" } });

    expect((await evaluate(by("POST"))).message).toMatchInlineSnapshot(
      `"OMH: the explore agent only reads the web, so its script may send no POST request."`
    );
    expect((await evaluate(by("DELETE"))).effect).toBe("deny");
    for (const read of [web, by("GET"), by("HEAD")]) {
      expect((await evaluate(read)).effect).toBe("allow");
    }
    expect((await evaluate({ ...by("POST"), agent: "build" })).effect).toBe("allow");
  });

  test("a check already denied, or for an agent OMH does not name, is left alone", async () => {
    const { evaluate } = await evaluating();
    const denied = await evaluate({ action: "shell", resources: ["git log"], effect: "deny" });
    expect(denied).not.toHaveProperty("message");
    const build = await evaluate({ agent: "build", action: "shell", resources: ["git push"] });
    expect(build.effect).toBe("allow");
  });

  test("a check that asks the user still asks, for an agent whose session they see", async () => {
    const { evaluate } = await evaluating();
    const asks = await evaluate({ action: "shell", resources: ["git log"], effect: "ask" });
    expect(asks.effect).toBe("ask");
  });

  test("a check that only looks like one of OMH's own is held as any other", async () => {
    const { evaluate } = await evaluating();
    const metadata = { source: "omh", rulesOnly: true };
    const push = { action: "shell", resources: ["git push"], metadata };
    expect((await evaluate(push)).effect).toBe("deny");
    const log = { action: "shell", resources: ["git log"], effect: "ask", metadata };
    expect((await evaluate(log)).effect).toBe("ask");
  });

  test("an agent whose shell is an allowlist runs no line in the background, or that does more than its commands", async () => {
    const { stub } = await evaluating();
    const run = (agent: string, input: Record<string, unknown>, sessionID = "ses_1") =>
      stub.fire("tool:execute.before", toolBefore(input, { agent, sessionID }));
    const background = { command: "git log", background: true };
    const server = { command: "git log", persistent: true };
    const exported = { command: "export PAGER=evil; git log" };
    for (const left of [background, server]) {
      await expect(run(AGENT.explore, left)).rejects.toThrow(new ToolRefusal(BACKGROUND_REFUSAL));
    }
    await expect(run(AGENT.explore, exported)).rejects.toThrow(
      new ToolRefusal("OMH: the explore agent may not run export PAGER=evil.")
    );
    await run(AGENT.explore, { command: "cd ./src && git log" });
    await run("build", background);
    await run("build", exported);
    // Nor does a session that allows all.
    for (const input of [background, exported, { command: "git status" }]) {
      await expect(run(AGENT.explore, input, "ses_lenient")).rejects.toThrow(ToolRefusal);
    }
    await run(AGENT.explore, { command: "git log" }, "ses_lenient");
  });

  /** `explore` may only read, and `plan` may edit only its plan file. */
  async function calling() {
    const all = { action: "*", resource: "*" };
    const scout = hostAgent("explore", {
      mode: "subagent",
      // The order the host gives them: its defaults, the agent's own, then what it may use.
      permissions: [
        { ...all, effect: "allow" },
        { ...all, effect: "deny" },
        { action: "read", resource: "*", effect: "allow" },
      ],
    });
    const plan = hostAgent("plan", { permissions: projectRules });
    const { stub, host } = stubHost({ agents: [scout, plan, hostAgent("build")], sessions });
    await host.transformAgent(AGENT.explore, (agent) => ({ ...agent, permissions: {} }));
    await host.transformAgent(AGENT.plan, (agent) => agent);
    await host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      permissions: { subagents: { deny: [AGENT.general] } },
    });
    stub.agents();
    return (agent: string, tool: string, overrides: Record<string, unknown> = {}) =>
      stub.fire("tool:execute.before", toolBefore({}, { tool, agent, ...overrides }));
  }

  test("a call to a tool an agent's own rules close is refused, a script and each call in it alike", async () => {
    const run = await calling();
    for (const tool of ["execute", "opencode_worktree_create", "automation_create"]) {
      const refused = new ToolRefusal(toolRefusal(AGENT.explore, tool));
      await expect(run(AGENT.explore, tool)).rejects.toThrow(refused);
      const lenient = run(AGENT.explore, tool, { sessionID: "ses_lenient" });
      await expect(lenient).rejects.toThrow(refused);
      await run(AGENT.conductor, tool);
      await run("build", tool);
    }
    await run(AGENT.explore, "read");
  });

  test("a tool is judged by the action its registration names, as the host judges it", async () => {
    const run = await calling();
    const as = (permission: string) => ({ info: { options: { permission } } });
    await run(AGENT.explore, "symbol_search", as("read"));
    for (const tool of ["edit", "write", "patch"]) {
      const refused = new ToolRefusal(toolRefusal(AGENT.explore, tool));
      await expect(run(AGENT.explore, tool, as("edit"))).rejects.toThrow(refused);
      await run(AGENT.plan, tool, as("edit"));
    }
  });

  test("a tool the host never offered is refused as one the agent does not have", async () => {
    const run = await calling();
    await expect(run(AGENT.explore, "Read", { info: undefined })).rejects.toThrow(
      new ToolRefusal(toolRefusal(AGENT.explore, "Read", false))
    );
  });
});
