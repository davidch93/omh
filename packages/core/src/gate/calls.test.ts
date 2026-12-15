import { expect, test } from "bun:test";
import type { ToolCall } from "../host/types";
import { createCalls } from "./calls";

const call = (id: string, session = "s1") => ({ id, session: { id: session } }) as ToolCall;

test("a call's value is taken once, and belongs to its session", () => {
  const calls = createCalls<string>();
  calls.set(call("c1"), "tree");

  expect(calls.take(call("c1", "s2"))).toBeUndefined();
  expect(calls.take(call("c1"))).toBe("tree");
  expect(calls.take(call("c1"))).toBeUndefined();
});

test("calls that never end are forgotten, the oldest first", () => {
  const calls = createCalls<number>();
  for (let i = 0; i <= 32; i++) calls.set(call(`c${i}`), i);

  expect(calls.take(call("c0"))).toBeUndefined();
  expect(calls.take(call("c1"))).toBe(1);
  expect(calls.take(call("c32"))).toBe(32);
});
