import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openBits, tempDir } from "../testing";
import { keepCheck, keptFile, keptNote, readKept } from "./kept-check";

test("an answer reads back as it was given, a later one in place of it, and only the user can open the file", async () => {
  await using temp = await tempDir();
  const dir = join(temp.path, "omh");
  expect(await readKept(dir)).toBeUndefined();

  await keepCheck(dir, "npm run check", 1_797_951_326_250);
  expect(await readKept(dir)).toBe("npm run check");
  expect(await readFile(keptFile(dir), "utf8")).toBe(
    '{"v":1,"command":"npm run check","at":1797951326250}\n'
  );
  expect([await openBits(dir), await openBits(keptFile(dir))]).toEqual([0, 0]);

  await keepCheck(dir, null, 1);
  expect(await readKept(dir)).toBeNull();
  expect(await readdir(dir)).toEqual(["check.json"]);
});

test.each([
  ["that is no JSON", "npm test"],
  ["with no command", '{"v":1,"at":0}'],
  ["with an empty command", '{"v":1,"command":"","at":0}'],
  ["from another version", '{"v":2,"command":"npm test","at":0}'],
])("a file %s is set aside, and no answer is kept", async (_, text) => {
  await using temp = await tempDir();
  const file = keptFile(temp.path);
  await writeFile(file, text);

  expect(await readKept(temp.path)).toBeUndefined();
  expect(await readdir(temp.path)).toEqual(["check.json.invalid.bak"]);
  expect(await readFile(`${file}.invalid.bak`, "utf8")).toBe(text);
});

test("a file that can't be read stays where it is", async () => {
  await using temp = await tempDir();
  await mkdir(keptFile(temp.path));
  expect(await readKept(temp.path)).toBeUndefined();
  expect(await readdir(temp.path)).toEqual(["check.json"]);
});

test("the Conductor is told whose check it is, and what has OMH ask again", () => {
  expect(keptNote("/repo/.git/omh")).toMatchInlineSnapshot(
    `"This check is what the user answered when OMH asked them for one, kept in \`/repo/.git/omh/check.json\`. If that is not a command that checks this project, delete that file: OMH asks them again at the next push."`
  );
});
