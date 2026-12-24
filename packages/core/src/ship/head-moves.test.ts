import { expect, test } from "bun:test";
import type { ToolCall, ToolResult } from "../host/types";
import { createHeadMoves } from "./head-moves";

const call = (id: string, step: string, session = "s1") =>
  ({ id, step, session: { id: session } }) as ToolCall;
const result = (exitCode: number | null, ms: number | null) =>
  ({ exitCode, ms, output: "", failed: false, pipefail: false }) satisfies ToolResult;

test("a call holds every push of its own step, until it ends", () => {
  const moves = createHeadMoves();
  moves.start(call("commit", "m1"));

  expect(moves.hold(call("push", "m1"))).toBe(true);
  expect(moves.hold(call("pr", "m1"))).toBe(true);
  moves.end(call("commit", "m1"), result(1, 80));
  expect(moves.hold(call("tags", "m1"))).toBe(false);
});

test("two at once hold a push until both have ended", () => {
  const moves = createHeadMoves();
  const [commit, checkout] = [call("commit", "m1"), call("checkout", "m1")];
  moves.start(commit);
  moves.start(checkout);

  moves.end(checkout, result(0, 5));
  expect(moves.hold(call("push", "m1"))).toBe(true);
  moves.end(commit, result(0, 900));
  expect(moves.hold(call("push", "m1"))).toBe(false);
});

test("a call that never ends, or that failed, holds no later push", () => {
  const moves = createHeadMoves();
  moves.start(call("rejected", "m1"));
  expect(moves.hold(call("push", "m2"))).toBe(false);

  moves.start(call("interrupted", "m3"));
  moves.end(call("interrupted", "m3"), result(null, null));
  expect(moves.hold(call("push", "m3"))).toBe(false);
});

test("one in the background holds its own step's pushes and those of the next step that pushes, and no more", () => {
  const moves = createHeadMoves();
  moves.start(call("commit", "m1"));
  moves.end(call("commit", "m1"), result(null, 120_000));

  expect(moves.hold(call("beside", "m1"))).toBe(true);
  expect(moves.hold(call("push", "m4"))).toBe(true);
  expect(moves.hold(call("pr", "m4"))).toBe(true);
  expect(moves.hold(call("push", "m5"))).toBe(false);
});

test("a call that also pushes does not hold its own push, even when the host delivers it twice", () => {
  const moves = createHeadMoves();
  const line = call("push && checkout", "m1");
  moves.start(line);

  expect(moves.hold(line)).toBe(false);
  expect(moves.hold(call("pr", "m1"))).toBe(true);
});

test("a call holds no push of another session", () => {
  const moves = createHeadMoves();
  moves.start(call("commit", "m1", "s2"));

  expect(moves.hold(call("push", "m1"))).toBe(false);
  expect(moves.hold(call("push", "m1", "s2"))).toBe(true);
});
