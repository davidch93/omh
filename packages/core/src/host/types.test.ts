import { expect, test } from "bun:test";
import { AGENT, AgentIdSchema, ToolCallSchema } from "./types";

const session = { id: "s1" };

test("a tool call keeps only the fields of its kind", () => {
  const call = {
    id: "call-1",
    session,
    tool: "shell",
    kind: "shell",
    command: "ls",
    cwd: "/repo",
    paths: ["/repo/a.ts"],
  };

  expect(ToolCallSchema.parse(call)).toEqual({
    id: "call-1",
    session,
    tool: "shell",
    kind: "shell",
    command: "ls",
    cwd: "/repo",
  });
});

test("a tool call of an unknown kind, or without its id, command, cwd or paths, is refused", () => {
  const calls = [
    { id: "call-1", session, tool: "task", kind: "subagent" },
    { session, tool: "web", kind: "other" },
    { id: "call-1", session, tool: "shell", kind: "shell", cwd: "/repo" },
    { id: "call-1", session, tool: "shell", kind: "shell", command: "ls" },
    { id: "call-1", session, tool: "edit", kind: "edit" },
  ];

  expect(calls.map((call) => ToolCallSchema.safeParse(call).success)).toEqual([
    false,
    false,
    false,
    false,
    false,
  ]);
});

test("an agent id is one of the AGENT constants", () => {
  expect(AgentIdSchema.options).toEqual(Object.values(AGENT));
  expect(AgentIdSchema.safeParse("build").success).toBe(false);
});
