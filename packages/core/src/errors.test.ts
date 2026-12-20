import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isMissing, messageOf } from "./errors";
import { tempDir } from "./testing";

test("the message of an error is its own, and of any other value its text", () => {
  expect(messageOf(new TypeError("no such tree"))).toBe("no such tree");
  expect(messageOf("stopped")).toBe("stopped");
  expect(messageOf(undefined)).toBe("undefined");
});

test("only a file that is not there is missing, not one that cannot be read", async () => {
  await using dir = await tempDir();
  const failureOf = (path: string) => readFile(path).catch((failure: unknown) => failure);

  expect(isMissing(await failureOf(join(dir.path, "none")))).toBe(true);
  expect(isMissing(await failureOf(dir.path))).toBe(false);
  expect(isMissing(undefined)).toBe(false);
});
