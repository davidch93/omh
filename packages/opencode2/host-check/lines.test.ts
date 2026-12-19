import { expect, test } from "bun:test";
import { jsonLines, wholeLines } from "./lines";

test("a file that ends in half a row gives the rows before it", () => {
  expect(jsonLines('{"a":1}\n{"a":2}\n{"a":')).toEqual([{ a: 1 }, { a: 2 }]);
});

test("the same file, once the row is complete, gives that row too", () => {
  expect(jsonLines('{"a":1}\n{"a":2}\n{"a":3}\n')).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
});

test("a whole line that is not JSON still throws", () => {
  expect(() => jsonLines('{"a":1}\nnot json\n')).toThrow();
});

test("an empty file gives no rows", () => {
  expect(jsonLines("")).toEqual([]);
  expect(wholeLines("")).toEqual([]);
});

test("text with no newline yet gives no lines", () => {
  expect(wholeLines("echo one")).toEqual([]);
});

test("a log of whole lines gives each one", () => {
  expect(wholeLines("one\ntwo\n")).toEqual(["one", "two"]);
});
