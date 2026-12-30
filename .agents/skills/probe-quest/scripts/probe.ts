// `bun probe.ts [--against <commit>] [--options <json>] [--text] [--json] <event>...`: what OMH does at
// each event of a quest, on the fake host. SKILL.md beside it lists the events.
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Job, Order, Played } from "./play";

const HERE = resolve(import.meta.dir, "../../../..");
/** How many of the orders that differ are shown in full. The rest are counted. */
const SHOWN = 3;
const EVENT =
  /^((prompt|edit|stop)(:|$)|(check|commit|push)$|(sh|user):|(check|critic|answer|remote)=)/;

const { values: flags, positionals: events } = parseArgs({
  allowPositionals: true,
  options: {
    against: { type: "string" },
    options: { type: "string", default: "{}" },
    text: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});
if (events.length === 0) {
  fail("usage: bun probe.ts [--against <commit>] [--options <json>] [--text] [--json] <event>...");
}

const unknown = expand(events)
  .flat()
  .find((event) => !EVENT.test(event));
if (unknown !== undefined) {
  fail(`"${unknown}" is no event: see SKILL.md beside this script's folder`);
}

const job: Job = { orders: expand(events), options: JSON.parse(flags.options) };
const base = flags.against === undefined ? undefined : checkoutOf(flags.against);
const [mine, theirs] = await Promise.all([
  playAll(HERE, job),
  base === undefined ? undefined : playAll(base, job),
]);
if (flags.json) for (const order of mine) console.log(JSON.stringify(order));
else if (theirs) compare(mine, theirs);
else if (mine.length === 1) for (const order of mine) console.log(timeline(order));
else summary(mine);

/** Without the stack that a throw would print, which says nothing to whoever ran this. */
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Every order that `events` stand for: `any2:a,b` is each order of two events out of `a` and `b`. */
function expand(events: readonly string[]): string[][] {
  let orders: string[][] = [[]];
  for (const event of events) {
    const [, times, list = ""] = /^any(\d*):(.+)$/s.exec(event) ?? [];
    if (times === undefined) {
      for (const order of orders) order.push(event);
      continue;
    }
    for (let n = 0; n < Number(times || 1); n++) {
      orders = orders.flatMap((order) => list.split(",").map((one) => [...order, one]));
    }
  }
  return orders;
}

/** The files of `commit` in a directory of their own, with their dependencies, kept for the next run. */
function checkoutOf(commit: string): string {
  const id = must(HERE, "git", "rev-parse", "--verify", `${commit}^{commit}`);
  const dir = join(tmpdir(), `omh-probe-${id}`);
  if (existsSync(dir)) return dir;
  const making = `${dir}.${process.pid}`;
  mkdirSync(making);
  must(HERE, "sh", "-c", `git archive ${id} | tar -x -C '${making}'`);
  must(making, "bun", "install", "--frozen-lockfile");
  if (existsSync(dir)) rmSync(making, { recursive: true });
  else renameSync(making, dir);
  return dir;
}

function must(cwd: string, ...argv: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(argv, { cwd });
  if (exitCode !== 0) fail(`${argv.join(" ")}: ${stderr.toString().trim()}`);
  return stdout.toString().trim();
}

async function playAll(checkout: string, { orders, options }: Job): Promise<Order[]> {
  const workers = Math.min(orders.length, availableParallelism());
  const shares = Array.from({ length: workers }, (_, i) =>
    orders.filter((_, n) => n % workers === i)
  );
  const played = await Promise.all(
    shares.map(async (share) => {
      const worker = Bun.spawn(["bun", join(import.meta.dir, "play.ts"), checkout], {
        stdin: new Blob([JSON.stringify({ orders: share, options })]),
        stderr: "pipe",
      });
      const [out, err] = await Promise.all([
        new Response(worker.stdout).text(),
        new Response(worker.stderr).text(),
      ]);
      const lines = out.split("\n").filter(Boolean);
      if (lines.length !== share.length) {
        fail(`could not play on ${checkout}: ${/^\w*[eE]rror: .+$/m.exec(err)?.[0] ?? err}`);
      }
      return lines.map((line) => JSON.parse(line) as Order);
    })
  );
  return orders.map((_, n) => played[n % workers]?.[Math.floor(n / workers)] as Order);
}

function block({ event, lines, texts }: Played, mark = ""): string {
  const read = flags.text ? texts.flatMap((text) => text.split("\n").map((l) => `    | ${l}`)) : [];
  return [event, ...lines.map((line) => `    ${line}`), ...read].map((l) => mark + l).join("\n");
}

function timeline({ played, end }: Order): string {
  return [...played.map((one) => block(one)), `end: ${end}`].join("\n");
}

/** What an order came to: what became of each push, and where the quest ended. */
function outcome({ played, end }: Order): string {
  const each = played.flatMap(({ push, lines }) => [
    ...(push ? [push] : []),
    ...lines.flatMap((line) => /^(THREW|FAULT)/.exec(line)?.[0] ?? []),
  ]);
  return [...each, `end ${end}`].join(", ");
}

function summary(orders: readonly Order[]): void {
  const groups = Map.groupBy(orders, outcome);
  console.log(`${orders.length} orders, ${groups.size} outcomes (pushes in order, then the end):`);
  for (const [what, alike] of [...groups].toSorted((a, b) => b[1].length - a[1].length)) {
    console.log(
      `${String(alike.length).padStart(5)}  ${what}\n         ${alike[0]?.events.join(" ")}`
    );
  }
}

function compare(mine: readonly Order[], theirs: readonly Order[]): void {
  const same = (a: Played | undefined, b: Played | undefined) =>
    a !== undefined && b !== undefined && block(a) === block(b);
  const pairs = mine.map((order, n) => ({ order, base: theirs[n] as Order }));
  const differ = pairs.filter(
    ({ order, base }) =>
      order.end !== base.end || order.played.some((one, at) => !same(one, base.played[at]))
  );
  console.log(`${differ.length} of ${mine.length} orders differ from ${flags.against}.`);
  if (mine.length === 1 && differ.length === 0) console.log(timeline(mine[0] as Order));
  const groups = Map.groupBy(
    differ,
    ({ order, base }) => `${outcome(base)}  =>  ${outcome(order)}`
  );
  for (const [what, alike] of [...groups].toSorted((a, b) => b[1].length - a[1].length)) {
    console.log(
      `${String(alike.length).padStart(5)}  ${what}\n         ${alike[0]?.order.events.join(" ")}`
    );
  }
  for (const { order, base } of [...groups.values()]
    .flatMap((alike) => alike.slice(0, 1))
    .slice(0, SHOWN)) {
    console.log(`\n== ${order.events.join(" ")}\n   - ${flags.against}, + this checkout`);
    for (const [at, one] of order.played.entries()) {
      const was = base.played[at] as Played;
      console.log(same(one, was) ? `  ${one.event}` : `${block(was, "- ")}\n${block(one, "+ ")}`);
    }
    if (order.end !== base.end) console.log(`- end: ${base.end}\n+ end: ${order.end}`);
  }
}
