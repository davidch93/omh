import { expect, test } from "bun:test";
import { jsonLines, wholeLines } from "./lines";

test("a file that ends in half a row gives the rows before it", () => {
  expect(jsonLines('{"a":1}\n{"a":2}\n{"a":')).toEqual([{ a: 1 }, { a: 2 }]);
});

test("the same file, once the row is complete, gives that row too", () => {
  expect(jsonLines('{"a":1}\n{"a":2}\n{"a":3}\n')).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
});

test("a whole line that is not JSON throws, and the error quotes all of it", () => {
  const broken = `{"a":"${"x".repeat(2000)}"`;
  expect(() => jsonLines(`{"a":1}\n${broken}\n`)).toThrow(`a line is not JSON: ${broken}`);
});

test("an empty file gives no rows", () => {
  expect(jsonLines("")).toEqual([]);
});

test("text with no newline yet gives no lines", () => {
  expect(wholeLines("echo one")).toEqual([]);
});
