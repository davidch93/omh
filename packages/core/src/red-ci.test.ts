import { expect, test } from "bun:test";

test("fails on purpose, to show that a failing test turns CI red", () => {
  expect(1 + 1).toBe(3);
});
