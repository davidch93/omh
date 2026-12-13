import { expect, test } from "bun:test";
import { AGENT, IdleSchema, ToolCallSchema } from "./types";

const session = { id: "s1" };

test("a tool call keeps only the fields of its kind", () => {
  const call = {
    id: "call-1",
    session,
    tool: "shell",
    agent: AGENT.conductor,
    kind: "shell",
    command: "ls",
    cwd: "/repo",
    background: false,
    paths: ["/repo/a.ts"],
  };

  expect(ToolCallSchema.parse(call)).toEqual({
    id: "call-1",
    session,
    tool: "shell",
    agent: AGENT.conductor,
    kind: "shell",
    command: "ls",
    cwd: "/repo",
    background: false,
  });
});

test("a tool call of an unknown kind, or without one of its kind's fields, is refused", () => {
  const agent = AGENT.conductor;
  const shell = { id: "call-1", session, tool: "shell", agent, kind: "shell" };
  const calls = [
    { id: "call-1", session, tool: "task", agent, kind: "subagent" },
    { session, tool: "web", agent, kind: "other" },
    { id: "call-1", session, tool: "web", kind: "other" },
    { ...shell, cwd: "/repo", background: false },
    { ...shell, command: "ls", background: false },
    { ...shell, command: "ls", cwd: "/repo" },
    { id: "call-1", session, tool: "edit", agent, kind: "edit" },
  ];

  expect(calls.map((call) => ToolCallSchema.safeParse(call).success)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test("a stop without the session's agent or reply is refused", () => {
  const background = { reports: 0, shells: 0 };
  const stops = [
    { session, agent: AGENT.explore, reply: "", background },
    { session, reply: "Done.", background },
    { session, agent: AGENT.conductor, background },
  ];

  expect(stops.map((stop) => IdleSchema.safeParse(stop).success)).toEqual([true, false, false]);
});
