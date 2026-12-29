import { expect, test } from "bun:test";
import { appendFile, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../src/proc";
import { gitRepo, tempDir } from "../src/testing";
import { createTrace } from "../src/trace/file";
import type { TraceEntry } from "../src/trace/rows";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SCRIPT = join(import.meta.dir, "report.ts");

const omhReport = (...args: string[]) =>
  run([process.execPath, "run", "--silent", "omh:report", ...args], {
    cwd: ROOT,
    timeoutMs: 30_000,
  });

/** A trace in `dir` with one quest, which started at `ts`. */
async function traceIn(dir: string, session: string, ts: number): Promise<string> {
  const of = { session, quest: 1 };
  const entries: TraceEntry[] = [
    { kind: "start", ts, ...of, node: "build", tree: "t0" },
    { kind: "ship", ts, ...of, command: "git push secret", verdict: "refused", rule: "red" },
  ];
  for (const entry of entries) expect(await createTrace(dir).append(entry)).toEqual({ kind: "ok" });
  return dir;
}

test("omh:report prints one report over the traces of every directory, and names nothing in them", async () => {
  await using dir = await tempDir();
  const first = await traceIn(join(dir.path, "a"), "ses_a", 1_000);
  const second = await traceIn(join(dir.path, "b"), "ses_b", 1_000);
  const printed = await omhReport(first, second);

  expect(printed.stderr).toBe("");
  expect(printed.exitCode).toBe(0);
  expect(printed.stdout).toStartWith("OMH report on every quest in the trace\n\n| Metric ");
  expect(printed.stdout).toMatch(/\| How the quests ended +\| unfinished: 2 +\| +\| 2 quests /);
  expect(printed.stdout).toContain("| red: 2 refused, 0 asked ");
  expect(printed.stdout).not.toMatch(/secret|ses_|omh-|can't read/);
});

test("a session that worked in two repos has a quest 1 in each, and a trace given twice is read once", async () => {
  await using dir = await tempDir();
  const first = await traceIn(join(dir.path, "a"), "ses_a", 1_000);
  await traceIn(first, "ses_b", 1_000);
  const second = await traceIn(join(dir.path, "b"), "ses_a", 2_000);
  const link = join(dir.path, "link");
  await symlink(first, link);
  const printed = await omhReport(first, second, first, link);

  expect(printed.stdout).toMatch(/\| How the quests ended +\| unfinished: 3 +\| +\| 3 quests /);
  expect(printed.stdout).toContain("| red: 3 refused, 0 asked ");
});

test("--since takes a day, from the user's midnight on", async () => {
  await using dir = await tempDir();
  // In Jakarta, 7 hours ahead of UTC.
  const midnight = Date.UTC(2026, 11, 13, 17);
  const before = await traceIn(join(dir.path, "a"), "ses_a", midnight - 1);
  const after = await traceIn(join(dir.path, "b"), "ses_b", midnight);
  const argv = ["env", "TZ=Asia/Jakarta", process.execPath, SCRIPT, "--since", "2026-12-14"];
  const printed = await run([...argv, before, after], { cwd: ROOT, timeoutMs: 30_000 });

  expect(printed.stdout).toStartWith("OMH report on quests started since 2026-12-14\n");
  expect(printed.stdout).toContain("| unfinished: 1 ");
});

test("a directory with no trace is named, and no report is printed", async () => {
  await using dir = await tempDir();
  const good = await traceIn(join(dir.path, "a"), "ses_a", 1_000);
  const printed = await omhReport(good, join(dir.path, "typo"));

  expect(printed.exitCode).toBe(1);
  expect(printed.stdout).toBe("");
  expect(printed.stderr).toContain(`${join(dir.path, "typo")}: no trace there `);
});

test("lines that are no row are counted under the report", async () => {
  await using dir = await tempDir();
  await appendFile(join(await traceIn(dir.path, "ses_a", 1_000), "events.jsonl"), "{}\n");
  const printed = await omhReport(dir.path);

  expect(printed.stdout).toEndWith("\n\nLines of the trace that this version can't read: 1.\n");
});

test("with no directory it reads the repo it runs in, and outside one it says why not", async () => {
  await using repo = await gitRepo();
  await using outside = await tempDir();
  await traceIn(join(repo.path, ".git", "omh"), "ses_a", 1_000);
  const sub = join(repo.path, "sub");
  await mkdir(sub);
  const argv = [process.execPath, SCRIPT];
  const inside = await run(argv, { cwd: sub, timeoutMs: 30_000 });
  const failed = await run(argv, { cwd: outside.path, timeoutMs: 30_000 });

  expect(inside.stdout).toContain("| unfinished: 1 ");
  expect(failed.exitCode).toBe(1);
  expect(failed.stdout).toBe("");
  expect(failed.stderr).toStartWith("No repo to read a trace from: ");
});

test.each([[["--since", "yesterday"]], [["--since", "2026-02-30"]], [["--json"]]])(
  "%p prints the usage",
  async (args) => {
    const printed = await omhReport(...args);

    expect(printed.exitCode).toBe(1);
    expect(printed.stderr).toStartWith("usage: bun run omh:report ");
  }
);
