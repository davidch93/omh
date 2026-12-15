import { expect, test } from "bun:test";
import { cut, short } from "./text";

test("cut puts text on one line, and ends it with an ellipsis past the cap, between characters", () => {
  expect(cut("  two\n  lines ", 9)).toBe("two lines");
  expect(cut("two lines", 8)).toBe("two lin…");
  expect(cut("🧪🧪🧪", 2)).toBe("🧪…");
});

test("short shows a tree as git abbreviates it", () => {
  expect(short("4b825dc642cb6eb9a060e54bf8d69288fbee4904")).toBe("4b825dc");
});
