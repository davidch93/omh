import { expect, test } from "bun:test";
import { AGENT, ToolCallSchema } from "./types";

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
  });
});

test("a tool call of an unknown kind, or without its id, agent, command, cwd or paths, is refused", () => {
  const agent = AGENT.conductor;
  const calls = [
    { id: "call-1", session, tool: "task", agent, kind: "subagent" },
    { session, tool: "web", agent, kind: "other" },
    { id: "call-1", session, tool: "web", kind: "other" },
    { id: "call-1", session, tool: "shell", agent, kind: "shell", cwd: "/repo" },
    { id: "call-1", session, tool: "shell", agent, kind: "shell", command: "ls" },
    { id: "call-1", session, tool: "edit", agent, kind: "edit" },
  ];

  expect(calls.map((call) => ToolCallSchema.safeParse(call).success)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
});
