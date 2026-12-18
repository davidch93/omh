import { expect, test } from "bun:test";
import {
  AGENT,
  type AgentDef,
  AgentDefSchema,
  ContextEntrySchema,
  IdleSchema,
  type ToolCall,
  ToolCallSchema,
} from "./types";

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

test("a tool output carries the kind of call it answers, so a mask can tell a read from a skill", () => {
  const output = {
    id: "e1",
    step: 3,
    kind: "tool",
    callId: "call-1",
    tool: "grep",
    output: "a.ts:1",
  };
  const read: ToolCall = {
    id: "call-1",
    step: "m1",
    session,
    tool: "grep",
    agent: AGENT.conductor,
    kind: "read",
  };

  expect(ContextEntrySchema.safeParse({ ...output, callKind: "read" }).success).toBe(true);
  expect(ContextEntrySchema.safeParse(output).success).toBe(false);
  expect(ToolCallSchema.parse(read)).toEqual(read);
});

test("a stop without the session's agent is refused", () => {
  const background = { reports: 0, shells: 0 };
  const stops = [
    { session, agent: AGENT.explore, background },
    { session, agent: "", background },
    { session, background },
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
