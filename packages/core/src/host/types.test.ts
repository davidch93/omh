import { expect, test } from "bun:test";
import { AGENT, type AgentDef, AgentDefSchema, IdleSchema, ToolCallSchema } from "./types";

const session = { id: "s1" };

test("a tool call keeps only the fields of its kind", () => {
  const call = {
    id: "call-1",
    step: "m1",
    session,
    tool: "shell",
    agent: AGENT.conductor,
    kind: "shell",
    command: "ls",
    cwd: "/repo",
    paths: ["/repo/a.ts"],
  };

  expect(ToolCallSchema.parse(call)).toEqual({
    id: "call-1",
    step: "m1",
    session,
    tool: "shell",
    agent: AGENT.conductor,
    kind: "shell",
    command: "ls",
    cwd: "/repo",
  });
});

test("a tool call of an unknown kind, or without one of its kind's fields, is refused", () => {
  const agent = AGENT.conductor;
  const ids = { id: "call-1", step: "m1" };
  const shell = { ...ids, session, tool: "shell", agent, kind: "shell" };
  const calls = [
    { ...ids, session, tool: "task", agent, kind: "subagent" },
    { step: "m1", session, tool: "web", agent, kind: "other" },
    { id: "call-1", session, tool: "web", agent, kind: "other" },
    { ...ids, session, tool: "web", kind: "other" },
    { ...shell, cwd: "/repo" },
    { ...shell, command: "ls" },
    { ...ids, session, tool: "edit", agent, kind: "edit" },
  ];

  expect(calls.map((call) => ToolCallSchema.safeParse(call).success)).toEqual(
    calls.map(() => false)
  );
});

test("a stop without the session's agent is refused", () => {
  const rest = { cwd: "/repo", background: { reports: 0, shells: [] } };
  const stops = [
    { session, agent: AGENT.explore, ...rest },
    { session, agent: "", ...rest },
    { session, ...rest },
  ];

  expect(stops.map((stop) => IdleSchema.safeParse(stop).success)).toEqual([true, false, false]);
});

test("an agent's shell allowlist keeps its deny patterns", () => {
  const scout: AgentDef = {
    id: AGENT.explore,
    mode: "subagent",
    permissions: { shell: { allow: ["git diff"], deny: ["*--output*"] } },
  };

  expect(AgentDefSchema.parse(scout)).toEqual(scout);
});
