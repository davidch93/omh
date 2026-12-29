// `bun run omh:report [--since <yyyy-mm-dd>] [<directory>…]`: prints the metrics report over the
// `events.jsonl` in each directory, one report for them all. With none given, it reads the trace of
// the repo it runs in. A trace it can't read stops it: a report that left one out would look complete.
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { omhDir } from "../src/paths";
import { formatReport } from "../src/report/format";
import { report } from "../src/report/report";
import { createTrace } from "../src/trace/file";
import type { TraceRow } from "../src/trace/rows";

const USAGE = "usage: bun run omh:report [--since <yyyy-mm-dd>] [<directory>…]";

function fail(...reasons: string[]): never {
  for (const reason of reasons) console.error(reason);
  process.exit(1);
}

function argsOf(argv: string[]): { day: string | undefined; given: string[] } {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: { since: { type: "string" } },
      allowPositionals: true,
    });
    return { day: z.iso.date().optional().parse(values.since), given: positionals };
  } catch {
    return fail(USAGE);
  }
}

async function ownDir(): Promise<string> {
  const own = await omhDir(process.cwd());
  return own.kind === "ok" ? own.dir : fail(`No repo to read a trace from: ${own.reason}`, USAGE);
}

/** Its real path, so that a trace given under two names is read once. A missing one keeps its name. */
const realDir = (dir: string) => realpath(dir).catch(() => resolve(dir));

const { day, given } = argsOf(process.argv.slice(2));
const dirs = new Set(given.length > 0 ? await Promise.all(given.map(realDir)) : [await ownDir()]);

const rows: TraceRow[] = [];
const unread: string[] = [];
let skipped = 0;
for (const dir of dirs) {
  const read = await createTrace(dir).read();
  if (read.kind === "failed") {
    unread.push(`${dir}: ${read.reason}`);
  } else if (given.length > 0 && read.rows.length === 0) {
    unread.push(
      `${dir}: no trace there that this version can read. Name the directory that holds it, <repo>/.git/omh.`
    );
  } else {
    // Each repo numbers a session's quests from 1, so one that worked in two has a quest 1 in each.
    for (const row of read.rows) rows.push({ ...row, session: `${dir}:${row.session}` });
    skipped += read.skipped;
  }
}
if (unread.length > 0) fail(...unread);

// The user's own midnight, as they read the date.
const since = day === undefined ? 0 : new Date(`${day}T00:00`).getTime();
console.log(
  `OMH report on ${day === undefined ? "every quest in the trace" : `quests started since ${day}`}\n`
);
console.log(formatReport(report(rows, { since })));
if (skipped > 0) console.log(`\nLines of the trace that this version can't read: ${skipped}.`);
