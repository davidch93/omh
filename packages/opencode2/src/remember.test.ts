import { expect, test } from "bun:test";
import { remember } from "./remember";

test("remember keeps the newest entries, a key set again counting as new", () => {
  const map = new Map<string, number>();
  remember(map, "a", 1, 2);
  remember(map, "b", 2, 2);
  remember(map, "a", 3, 2);
  remember(map, "c", 4, 2);
  expect([...map]).toEqual([
    ["a", 3],
    ["c", 4],
  ]);
});
