import { expect, test } from "bun:test";
import { AGENT, AgentIdSchema, ToolCallSchema } from "./types";

const session = { id: "s1" };

test("a tool call keeps only the fields of its kind", () => {
  const call = { session, tool: "shell", kind: "shell", command: "ls", paths: ["/repo/a.ts"] };

  expect(ToolCallSchema.parse(call)).toEqual({
    session,
    tool: "shell",
    kind: "shell",
    command: "ls",
  });
});

test("a tool call of an unknown kind, or without its command or paths, is refused", () => {
  const calls = [
    { session, tool: "task", kind: "subagent" },
    { session, tool: "shell", kind: "shell" },
    { session, tool: "edit", kind: "edit" },
  ];

  expect(calls.map((call) => ToolCallSchema.safeParse(call).success)).toEqual([
    false,
    false,
    false,
  ]);
});

test("an agent id is one of the AGENT constants", () => {
  expect(AgentIdSchema.options).toEqual(Object.values(AGENT));
  expect(AgentIdSchema.safeParse("build").success).toBe(false);
});
