import { expect, test } from "bun:test";
import { cut } from "./text";

test("cut puts text on one line, and ends it with an ellipsis past the cap, between characters", () => {
  expect(cut("  two\n  lines ", 9)).toBe("two lines");
  expect(cut("two lines", 8)).toBe("two lin…");
  expect(cut("🧪🧪🧪", 2)).toBe("🧪…");
});
