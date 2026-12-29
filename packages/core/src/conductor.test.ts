import { describe, expect, test } from "bun:test";
import { CAST, PROMPTS } from "@omh/assets";
import { conductor } from "./conductor";
import { AGENT, type AgentDef, type SessionRef, type ToolCall } from "./host/types";
import { startOnFake } from "./testing";

const TOOL = { schedule: "automation_create", session: "opencode_session_create" };
const call = (
  kind: "schedule" | "session" | "shell",
  agent: string,
  session: SessionRef = { id: "s1" }
): ToolCall => {
  const by = { step: "m", session, agent };
  return kind === "shell"
    ? { ...by, id: "m/c1", tool: "shell", kind, command: "ls", cwd: "/r" }
    : { ...by, id: "m/c2", tool: TOOL[kind], kind };
};

test("the Conductor is the default agent, a primary one in the cast's name and colour, on the host's model, tools and rules, which may start any subagent but `general`", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const registered = started.driver.calls.flatMap((c) =>
    c.method === "registerAgent" ? [c.args[0]] : []
  );

  expect(registered).toEqual([
    {
      id: AGENT.conductor,
      mode: "primary",
      default: true,
      prompt: expect.any(String),
      name: CAST.conductor.name,
      color: CAST.conductor.color,
      permissions: { subagents: { deny: [AGENT.general] } },
    } satisfies AgentDef,
  ]);
});

test("its prompt names the Scouts' agent, which code fills in from AGENT, so conductor.md spells no host id", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const prompt = started.driver.agent(AGENT.conductor)?.prompt;

  expect(PROMPTS.conductor).toContain("(subagent: {{scout}})");
  expect(PROMPTS.conductor).not.toMatch(new RegExp(`\\b${AGENT.explore}\\b`));
  expect(prompt).toContain(`(subagent: ${AGENT.explore})`);
  expect(prompt).not.toContain("{{");
});

test("an automation call by the Conductor is refused, with a reason it can act on", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const outcome = await started.driver.emitToolBefore(call("schedule", AGENT.conductor));

  expect(outcome).toMatchInlineSnapshot(`
    {
      "kind": "refused",
      "reason": "OMH: the Conductor may not use automations or change a project's setup script, because both run a command later, where OMH cannot check it. Run the command now, or tell the user what to set up.",
    }
  `);
});

test("a call by the Conductor that starts or prompts another session is refused, with a reason it can act on", async () => {
  await using started = await startOnFake({ modules: [conductor] });

  const outcome = await started.driver.emitToolBefore(call("session", AGENT.conductor));

  expect(outcome).toMatchInlineSnapshot(`
    {
      "kind": "refused",
      "reason": "OMH: the Conductor may not start or prompt another session, because OMH cannot check the work done there. Do the work in this session, or tell the user what to ask in the other one.",
    }
  `);
});

describe("a subagent", () => {
  const below = { id: "s2", parentID: "s1" };
  const under = (top: string | undefined) =>
    startOnFake({ modules: [conductor], script: { topAgent: () => top } });

  test("of the Conductor's gets the same refusals, with a reason it can put in its report", async () => {
    await using started = await under(AGENT.conductor);
    const { driver } = started;

    expect(await driver.emitToolBefore(call("schedule", "mine", below))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": "OMH: a subagent may not use automations or change a project's setup script, because both run a command later, where OMH cannot check it. Run the command now, or say in your report what to set up.",
      }
    `);
    expect(await driver.emitToolBefore(call("session", "mine", below))).toMatchInlineSnapshot(`
      {
        "kind": "refused",
        "reason": "OMH: a subagent may not start or prompt another session, because OMH cannot check the work done there. Do the work in this session, or say in your report what to ask in the other one.",
      }
    `);
  });

  test("that the host can't place is refused too, and one of another agent's is not", async () => {
    await using unknown = await under(undefined);
    await using other = await under("build");

    for (const kind of ["schedule", "session"] as const) {
      const made = call(kind, "mine", below);
      expect(await unknown.driver.emitToolBefore(made)).toMatchObject({ kind: "refused" });
      expect(await other.driver.emitToolBefore(made)).toEqual({ kind: "allowed" });
    }
  });

  test("makes its other calls with no question to the host about who it works for", async () => {
    // The fake rejects a question that no script answers.
    await using started = await startOnFake({ modules: [conductor] });

    const outcome = await started.driver.emitToolBefore(call("shell", "mine", below));

    expect(outcome).toEqual({ kind: "allowed" });
  });
});

test("another agent's automation and session calls, and the Conductor's other calls, run", async () => {
  await using started = await startOnFake({ modules: [conductor] });
  const { driver } = started;

  expect(await driver.emitToolBefore(call("schedule", "build"))).toEqual({ kind: "allowed" });
  expect(await driver.emitToolBefore(call("session", "build"))).toEqual({ kind: "allowed" });
  expect(await driver.emitToolBefore(call("shell", AGENT.conductor))).toEqual({ kind: "allowed" });
});
