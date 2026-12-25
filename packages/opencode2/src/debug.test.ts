import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gitRepo, openBits, tempDir } from "@omh/core/testing";
import { createDebugLog, openDebugLog, silent } from "./debug";

test("each event is one line, in the order it was logged", async () => {
  await using dir = await tempDir();
  const file = join(dir.path, "omh", "debug.log");
  const log = createDebugLog(file, () => new Date("2026-12-13T10:00:00.000Z"));
  log("prompt", { session: "ses_1" });
  log("tool.before", { tool: "shell", call: "m/c" });
  log("idle");
  await log.flushed();
  expect(await readFile(file, "utf8")).toBe(
    [
      '2026-12-13T10:00:00.000Z prompt {"session":"ses_1"}',
      '2026-12-13T10:00:00.000Z tool.before {"tool":"shell","call":"m/c"}',
      "2026-12-13T10:00:00.000Z idle {}",
      "",
    ].join("\n")
  );
});

test("a field that cannot be written as JSON still leaves a line", async () => {
  await using dir = await tempDir();
  const file = join(dir.path, "debug.log");
  const log = createDebugLog(file, () => new Date(0));
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  log("context", cycle);
  await log.flushed();
  expect(await readFile(file, "utf8")).toStartWith(
    '1970-01-01T00:00:00.000Z context {"unloggable":'
  );
});

test("the log's first line makes it, and its directory, for the user alone", async () => {
  await using dir = await tempDir();
  const omh = join(dir.path, "omh");
  const log = createDebugLog(join(omh, "debug.log"));

  log("idle");
  await log.flushed();

  expect([await openBits(omh), await openBits(join(omh, "debug.log"))]).toEqual([0, 0]);
});

test("the log lives in the repo's git common dir", async () => {
  await using repo = await gitRepo();
  const log = await openDebugLog(repo.path);
  log("prompt", { session: "ses_1" });
  await (log as ReturnType<typeof createDebugLog>).flushed();
  const text = await readFile(join(repo.path, ".git", "omh", "debug.log"), "utf8");
  expect(text).toContain('prompt {"session":"ses_1"}');
});

test("outside a git repo nothing is logged", async () => {
  await using dir = await tempDir();
  expect(await openDebugLog(dir.path)).toBe(silent);
});
