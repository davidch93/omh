import { expect, test } from "bun:test";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendPrivate, replacePrivate, restrictDir } from "./files";
import { openBits, tempDir } from "./testing";

test.each([
  ["appendPrivate", appendPrivate],
  ["replacePrivate", replacePrivate],
])(
  "%s makes the file and each directory it lacks for the user alone, and leaves the one that is there",
  async (_, write) => {
    await using dir = await tempDir();
    const git = join(dir.path, ".git");
    await mkdir(git);
    await chmod(git, 0o755);
    const file = join(git, "omh", "runs", "file");

    await write(file, "text\n");

    expect(await readFile(file, "utf8")).toBe("text\n");
    expect(await openBits(file)).toBe(0);
    expect(await openBits(join(git, "omh", "runs"))).toBe(0);
    expect(await openBits(join(git, "omh"))).toBe(0);
    expect(await openBits(git)).toBe(0o055);
  }
);

test("replacePrivate leaves a file that others could read closed to them", async () => {
  await using dir = await tempDir();
  const file = join(dir.path, "file");
  await writeFile(file, "old");
  await chmod(file, 0o644);

  await replacePrivate(file, "new");

  expect(await readFile(file, "utf8")).toBe("new");
  expect(await openBits(file)).toBe(0);
});

test("restrictDir closes an open directory, and one that isn't there is no failure", async () => {
  await using dir = await tempDir();
  const open = join(dir.path, "open");
  await mkdir(open);
  await chmod(open, 0o755);

  await restrictDir(open);
  await restrictDir(join(dir.path, "missing"));

  expect(await openBits(open)).toBe(0);
  expect(await readdir(dir.path)).toEqual(["open"]);
});
