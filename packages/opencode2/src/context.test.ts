import { expect, test } from "bun:test";
import type { ContextEntry } from "@omh/core";
import { type HostMessage, readRequest } from "./context";

const session = { id: "ses_1" };

function request(): HostMessage[] {
  return [
    { role: "system", content: "You are the build agent." },
    { id: "u1", role: "user", content: [{ type: "text", text: "Fix the test" }] },
    {
      id: "a1",
      role: "assistant",
      content: [
        { type: "reasoning", text: "Look first." },
        { type: "text", text: "Reading it." },
        { type: "tool-call", id: "c1", name: "read", input: { path: "a.ts" } },
        { type: "tool-call", id: "c2", name: "shell", input: { command: "bun test" } },
      ],
    },
    {
      id: "t1",
      role: "tool",
      content: [
        { type: "tool-result", id: "c1", name: "read", result: { type: "text", value: "code" } },
        {
          type: "tool-result",
          id: "c2",
          name: "shell",
          result: { type: "content", value: [{ type: "text", text: "1 fail" }] },
        },
      ],
    },
    {
      id: "a2",
      role: "assistant",
      content: [
        { type: "reasoning", text: "Fix it." },
        { type: "tool-call", id: "c3", name: "mcp_x", input: {} },
      ],
    },
    {
      id: "t2",
      role: "tool",
      content: [
        {
          type: "tool-result",
          id: "c3",
          name: "mcp_x",
          result: { type: "json", value: { ok: 1 } },
        },
      ],
    },
  ];
}

test("text, reasoning and tool outputs become entries, with steps counted by assistant message", () => {
  const read = readRequest(request(), session);
  expect(read.session).toEqual(session);
  expect(read.entries).toEqual([
    { kind: "user", id: "u1:0", step: 0, text: "Fix the test" },
    { kind: "reasoning", id: "a1:0", step: 1, text: "Look first." },
    { kind: "assistant", id: "a1:1", step: 1, text: "Reading it." },
    {
      kind: "tool",
      id: "a1/c1",
      step: 1,
      callId: "a1/c1",
      callKind: "read",
      tool: "read",
      output: "code",
    },
    {
      kind: "tool",
      id: "a1/c2",
      step: 1,
      callId: "a1/c2",
      callKind: "shell",
      tool: "shell",
      output: "1 fail",
    },
    { kind: "reasoning", id: "a2:0", step: 2, text: "Fix it." },
    {
      kind: "tool",
      id: "a2/c3",
      step: 2,
      callId: "a2/c3",
      callKind: "other",
      tool: "mcp_x",
      output: '{"ok":1}',
    },
  ]);
});

test("only a changed tool output and the dropped reasoning are written back", () => {
  const messages = request();
  const read = readRequest(messages, session);
  const result = read.entries
    .filter((entry) => entry.id !== "a1:0")
    .map((entry): ContextEntry => {
      if (entry.kind === "tool" && entry.id === "a1/c1") return { ...entry, output: "[masked]" };
      // A change to anything else is not OMH's to make, so it is not written.
      if (entry.kind === "assistant") return { ...entry, text: "rewritten" };
      return entry;
    });
  read.write(result);

  const assistant = messages[2]?.content as { type: string; text?: string }[];
  expect(assistant.map((part) => part.type)).toEqual(["text", "tool-call", "tool-call"]);
  expect(assistant[0]?.text).toBe("Reading it.");
  const tool = messages[3]?.content as { result: unknown }[];
  expect(tool[0]?.result).toEqual({ type: "text", value: "[masked]" });
  expect(tool[1]?.result).toEqual({ type: "content", value: [{ type: "text", text: "1 fail" }] });
  expect(messages[4]?.content).toHaveLength(2);
});

test("the same entries written back change nothing", () => {
  const messages = request();
  const read = readRequest(messages, session);
  read.write(read.entries);
  expect(messages).toEqual(request());
});

test("a tool result with no assistant message before it is not an entry", () => {
  const messages: HostMessage[] = [
    {
      id: "t0",
      role: "tool",
      content: [
        { type: "tool-result", id: "c0", name: "read", result: { type: "text", value: "" } },
      ],
    },
  ];
  expect(readRequest(messages, session).entries).toEqual([]);
});
