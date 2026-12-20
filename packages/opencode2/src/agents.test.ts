import { describe, expect, test } from "bun:test";
import { AGENT, type AgentDef, ToolRefusal } from "@omh/core";
import { BACKGROUND_REFUSAL, toolRefusal } from "./hooks/tools";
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
  stubSession("ses_lenient", {
    permissions: [{ action: "shell", resource: "git status *", effect: "allow" }],
  }),
];

describe("a registered agent", () => {
  test("an internal agent is a hidden primary one, with OMH's prompt, model and rules", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.registerAgent({
      id: AGENT.critic,
      mode: "internal",
      name: "Moody — Critic",
      color: "#336699",
      model: "anthropic/claude-sonnet-5-5",
      prompt: "Review the diff.",
      permissions: { edit: "deny", shell: { allow: ["git diff"] } },
    });
    expect(stub.agents().find((agent) => agent.id === AGENT.critic)).toEqual({
      id: AGENT.critic,
      name: "Moody — Critic",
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
      name: "Moody — Critic",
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
      name: "Hedwig — Scout",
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
      name: "Hedwig — Scout",
      system: "Search.",
      instructions: {
        selected: expect.stringMatching(
          /the explore agent:\nFind things\.\n\nReport what you find\.$/
        ),
      },
      permissions: [],
    });
    expect(JSON.stringify(explore)).not.toMatch(/You are the Hedwig/);
  });

  test("a rename alone frames the host's text instructions with the id; other changes leave them", async () => {
    const { stub, host } = stubHost({ agents: agents() });
    await host.transformAgent(AGENT.explore, (agent) => ({ ...agent, name: "Hedwig — Scout" }));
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

  test.each([
    [["git log"], "allow", undefined],
    [["git log --oneline -5"], "allow", undefined],
    [["git logs"], "deny", "OMH: the explore agent may not run git logs."],
    [["rg TODO", "git push"], "deny", "OMH: the explore agent may not run git push."],
    [["git log > out.txt"], "deny", "OMH: the explore agent may not run git log > out.txt."],
  ])("shell %j is %s", async (resources, effect, message) => {
    const { evaluate } = await evaluating();
    const check = await evaluate({ action: "shell", resources });
    expect(check.effect).toBe(effect);
    expect(check.message).toBe(message);
  });

  test("an edit the project allowed is refused", async () => {
    const { evaluate } = await evaluating();
    const check = await evaluate({ action: "edit", resources: ["src/a.ts"] });
    expect(check).toMatchObject({
      effect: "deny",
      message: "OMH: the explore agent may not use edit on src/a.ts.",
    });
  });

  test("the session's own rules come last, so they may lift a deny of the agent's", async () => {
    const { evaluate } = await evaluating();
    const lifted = await evaluate({
      sessionID: "ses_lenient",
      action: "shell",
      resources: ["git status"],
    });
    expect(lifted.effect).toBe("allow");
    const kept = await evaluate({ sessionID: "ses_1", action: "shell", resources: ["git status"] });
    expect(kept.effect).toBe("deny");
  });

  test("a check the agent's rules allow reads nothing of the session", async () => {
    const { stub, evaluate } = await evaluating();
    await evaluate({ action: "shell", resources: ["git log -1"] });
    expect(stub.callsOf("session.get")).toEqual([]);
    await evaluate({ action: "shell", resources: ["git push"] });
    expect(stub.callsOf("session.get")).toEqual([{ sessionID: "ses_1" }]);
  });

  test("a check already denied, or for an agent OMH does not name, is left alone", async () => {
    const { evaluate } = await evaluating();
    const denied = await evaluate({ action: "shell", resources: ["git log"], effect: "deny" });
    expect(denied).not.toHaveProperty("message");
    const build = await evaluate({ agent: "build", action: "shell", resources: ["git push"] });
    expect(build.effect).toBe("allow");
  });

  test("an agent whose shell is an allowlist runs no line in the background, or that does more than its commands", async () => {
    const { stub } = await evaluating();
    const run = (agent: string, input: Record<string, unknown>, sessionID = "ses_1") =>
      stub.fire("tool:execute.before", toolBefore(input, { agent, sessionID }));
    const background = { command: "git log", background: true };
    const exported = { command: "export PAGER=evil; git log" };
    await expect(run(AGENT.explore, background)).rejects.toThrow(
      new ToolRefusal(BACKGROUND_REFUSAL)
    );
    await expect(run(AGENT.explore, exported)).rejects.toThrow(
      new ToolRefusal("OMH: the explore agent may not run export PAGER=evil.")
    );
    await run(AGENT.explore, { command: "cd src && git log" });
    await run("build", background);
    await run("build", exported);
    // The session's own rules may lift a deny, as they do in the host's check.
    const status = { command: "git status" };
    await expect(run(AGENT.explore, status)).rejects.toThrow("may not run git status");
    await run(AGENT.explore, status, "ses_lenient");
  });

  test("a session the host can't read lifts no deny", async () => {
    const { stub, evaluate } = await evaluating();
    const sessionID = "ses_gone";
    const run = (input: Record<string, unknown>) =>
      stub.fire("tool:execute.before", toolBefore(input, { agent: AGENT.explore, sessionID }));
    const check = await evaluate({ sessionID, action: "shell", resources: ["git push"] });
    expect(check.effect).toBe("deny");
    await expect(run({ command: "git log", background: true })).rejects.toThrow(BACKGROUND_REFUSAL);
    await expect(run({ command: "PAGER=evil; git log" })).rejects.toThrow("may not run PAGER=evil");
    await run({ command: "git log" });
  });

  test("a call to a tool an agent's own rules close is refused, a script and each call in it alike", async () => {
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
    const lenient = stubSession("ses_allows_all", { permissions: [{ ...all, effect: "allow" }] });
    const { stub, host } = stubHost({
      agents: [scout, hostAgent("build")],
      sessions: [...sessions, lenient],
    });
    await host.transformAgent(AGENT.explore, (agent) => ({ ...agent, permissions: {} }));
    await host.registerAgent({
      id: AGENT.conductor,
      mode: "primary",
      permissions: { subagents: [AGENT.explore] },
    });
    stub.agents();
    const run = (agent: string, tool: string, sessionID = "ses_1") =>
      stub.fire("tool:execute.before", toolBefore({}, { tool, agent, sessionID }));
    const beyondReading = ["execute", "opencode_worktree_create", "automation_create", "write"];
    for (const tool of beyondReading) {
      const refused = new ToolRefusal(toolRefusal(AGENT.explore, tool));
      await expect(run(AGENT.explore, tool)).rejects.toThrow(refused);
      // A Scout only reads, whatever its session allows.
      await expect(run(AGENT.explore, tool, lenient.id)).rejects.toThrow(refused);
      await run(AGENT.conductor, tool);
      await run("build", tool);
    }
    await run(AGENT.explore, "read");
  });
});
