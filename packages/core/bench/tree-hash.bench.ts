// `bun run bench`. Not a test file by name, so `bun test` and CI skip it.
// Times `treeHash` on a generated repo of 10,000 files with a dirty tree: first with a fresh stat
// cache, then after every file is touched and the real index not refreshed, which makes every hash
// read every file. The spike (#5) measured the same two cases on its own repos.
import { expect, test } from "bun:test";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { treeHash } from "../src/git";
import { gitRepo } from "../src/testing";

const FILES = 10_000;
const RUNS = 10;

const pathOf = (i: number) => join(`d${i % 100}`, `f${i}.txt`);

async function timeHashes(cwd: string): Promise<{ tree: string; ms: number[] }> {
  const warm = await treeHash(cwd);
  if (warm.kind !== "ok") throw new Error(warm.reason);
  const ms: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const started = performance.now();
    const hash = await treeHash(cwd);
    ms.push(performance.now() - started);
    expect(hash).toEqual(warm);
  }
  return { tree: warm.tree, ms: ms.sort((a, b) => a - b) };
}

const at = (sorted: number[], quantile: number) =>
  Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * quantile))] ?? NaN);

test(
  `treeHash on ${FILES} files`,
  async () => {
    await using repo = await gitRepo();
    for (let d = 0; d < 100; d++) await mkdir(join(repo.path, `d${d}`));
    await Promise.all(
      Array.from({ length: FILES }, (_, i) =>
        writeFile(join(repo.path, pathOf(i)), `file ${i}\n`.repeat(100 + (i % 300)))
      )
    );
    await writeFile(join(repo.path, ".gitignore"), "node_modules/\n");
    await repo.git("add", "-A");
    await repo.git("commit", "-q", "-m", "generated");

    // The spike's dirty tree: 60 modified, 25 new, 5 deleted, and an ignored node_modules/.
    for (let i = 0; i < 60; i++) await writeFile(join(repo.path, pathOf(i)), `changed ${i}\n`);
    for (let i = 0; i < 25; i++) await writeFile(join(repo.path, `new-${i}.txt`), `new ${i}\n`);
    for (let i = 60; i < 65; i++) await rm(join(repo.path, pathOf(i)));
    await mkdir(join(repo.path, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(repo.path, "node_modules", "pkg", "index.js"), "ignored\n");
    // As an editor or the agent would, which refreshes the real index's stat cache.
    await repo.git("status", "--porcelain");
    const fresh = await timeHashes(repo.path);

    const touched = new Date();
    await Promise.all(
      Array.from({ length: FILES }, (_, i) =>
        utimes(join(repo.path, pathOf(i)), touched, touched).catch(() => undefined)
      )
    );
    const stale = await timeHashes(repo.path);

    expect(stale.tree).toBe(fresh.tree);
    const rows = { fresh: fresh.ms, "stale, every file touched": stale.ms };
    for (const [cache, ms] of Object.entries(rows)) {
      console.log(`${cache.padEnd(26)} p50 ${at(ms, 0.5)} ms  p95 ${at(ms, 0.95)} ms`);
    }
  },
  { timeout: 300_000 }
);
