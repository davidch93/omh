import { expect, test } from "bun:test";
import { capital, cut, lastLines } from "./text";

test("capital starts a sentence, and changes no other letter", () => {
  expect(capital("the Critic read it")).toBe("The Critic read it");
  expect(capital("")).toBe("");
});

test("cut puts text on one line, and ends it with an ellipsis past the cap, between characters", () => {
  expect(cut("  two\n  lines ", 9)).toBe("two lines");
  expect(cut("two lines", 8)).toBe("two lin…");
  expect(cut("🧪🧪🧪", 2)).toBe("🧪…");
});

test("lastLines drops the blank lines at the end of the output only", () => {
  expect(lastLines("one\n\ntwo\nthree\n\n", 3)).toBe("\ntwo\nthree");
  expect(lastLines("one\n", 3)).toBe("one");
  expect(lastLines("\n", 3)).toBe("");
});
