import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { receipts } from "../gate/receipts";
import { EDGES } from "../graph/edges";
import { wire } from "../plugin";
import { shipGuard } from "../ship/guard";
import {
  conductorIdle,
  type GitRepo,
  linkedWorktree,
  ran,
  type Started,
  shell,
  startOnFake,
  userPrompt,
} from "../testing";
import { createTrace } from "../trace/file";
import type { RowOf, TraceRow } from "../trace/rows";
import { formatReport } from "./format";
import { type Report, report } from "./report";

/** The hand run's first three quests (#64, #20 and #66), their commands and sessions replaced. */
async function handRun(): Promise<TraceRow[]> {
  const read = await createTrace(join(import.meta.dir, "fixture")).read();
  if (read.kind === "failed") throw new Error(read.reason);
  expect(read.skipped).toBe(0);
  return read.rows;
}

/** Rows of `session`'s first quest, on tree `t0` at second 0. Every time is in seconds. */
function questOf(session: string) {
  const at = (seconds: number) => ({ v: 1, ts: seconds * 1_000, session, quest: 1 }) as const;
  const totals = (edit_calls: number) =>
    ({ tokens: 0, usd: 0, tool_calls: 10, edit_calls, tool_ms: 0, steps: 1 }) as const;
  type Move = Pick<RowOf<"transition">, "from" | "on" | "to"> & { note?: string; tree?: string };
  const move = (seconds: number, { note = "", ...edge }: Move, edits = 1): TraceRow => {
    return { kind: "transition", ...at(seconds), note, ...edge, ...totals(edits) };
  };
  return {
    start: (of: Pick<RowOf<"start">, "round"> = {}): TraceRow => {
      return { kind: "start", ...at(0), node: "build", tree: "t0", ...of };
    },
    prompt: (seconds: number, node: RowOf<"prompt">["node"]): TraceRow => {
      return { kind: "prompt", ...at(seconds), node };
    },
    request: (seconds: number, of: Partial<RowOf<"request">> = {}): TraceRow => {
      const size = { input: 10, cache_read: 90, output: 5, usd: 0 };
      return { kind: "request", ...at(seconds), ...size, ...of };
    },
    move,
    stop: (seconds: number, tree: string) =>
      move(seconds, { from: "build", on: "idle", to: "verify", tree }),
    green: (seconds: number, tree: string, edits?: number) =>
      move(seconds, { from: "verify", on: "joined", to: "ready", note: "green", tree }, edits),
    /** A run of the check that ends at `seconds`. */
    check: (
      seconds: number,
      by: "agent" | "omh",
      { tree = "t1", exit = 0, took = 10, counted = true } = {}
    ): TraceRow => {
      const ran = { ...at(seconds), command: "check", exit, tree, by, ms: took * 1_000 };
      return counted
        ? { kind: "receipt", ...ran, counted }
        : { kind: "receipt", ...ran, counted, reason: "form" };
    },
    ship: (
      seconds: number,
      verdict: RowOf<"ship">["verdict"],
      of: Partial<Pick<RowOf<"ship">, "tree" | "rule">> = { tree: "t1" }
    ): TraceRow => ({ kind: "ship", ...at(seconds), command: "git push", verdict, ...of }),
    /** A review that ends at `seconds`. */
    review: (
      seconds: number,
      verdict: RowOf<"review">["verdict"],
      took: number,
      tree = "t1",
      of: Pick<RowOf<"review">, "model" | "lines"> = {}
    ): TraceRow => {
      const found = { verdict, blocking: verdict === "fix" ? 1 : 0, minor: 0, ms: took * 1_000 };
      return { kind: "review", ...at(seconds), mode: "review", tree, ...found, ...of };
    },
    fault: (seconds: number, node: RowOf<"fault">["node"]): TraceRow => {
      return { kind: "fault", ...at(seconds), node, during: "verify", reason: "it threw" };
    },
    done: (seconds: number, outcome: RowOf<"done">["outcome"], edits = 1): TraceRow => {
      const end = { outcome, wall_ms: seconds * 1_000 } as const;
      return { kind: "done", ...at(seconds), ...end, ...totals(edits) };
    },
  };
}

type Rows = ReturnType<typeof questOf>;

/** Each quest's time and overhead, in seconds. */
const secondsOf = ({ quests }: Report) =>
  quests.map(({ wallMs = Number.NaN, overheadMs }) => [wallMs / 1_000, overheadMs / 1_000]);

/** The report's lines whose metric matches, without the padding. */
const linesOf = (found: Report, metric: RegExp) =>
  formatReport(found)
    .split("\n")
    .filter((line) => metric.test(line.split("|")[1] ?? ""))
    .map((line) => line.replace(/ +/g, " "));

test("the hand run's quests leave out the waits, and cost OMH's second run of the check", async () => {
  const found = report(await handRun());

  expect(secondsOf(found).map((quest) => quest.map((s) => s.toFixed(1)))).toEqual([
    ["363.8", "0.0"],
    ["236.1", "31.8"],
    ["102.3", "33.2"],
  ]);
  expect(found.requests).toHaveLength(52);
  expect(formatReport(found)).toMatchInlineSnapshot(`
    "| Metric                                               | Value                           | Target            | n                     |
    | ---------------------------------------------------- | ------------------------------- | ----------------- | --------------------- |
    | How the quests ended                                 | shipped: 3                      |                   | 3 quests              |
    | Quests that went on after another, with no prompt    | 0                               |                   | 3 quests              |
    | Wall clock of a quest that changed something, median | 3.9 min                         | ≤ 20 min ✓        | 3 quests              |
    | The same, with at most 150 changed lines             | n/a (no rows)                   | ≤ 10 min          | 0                     |
    | Its tool calls, median                               | 22                              | ≤ 120 ✓           | 3 quests              |
    | Time to the first edit, median                       | 46 s                            | ≤ 3 min ✓         | 2 quests              |
    | Wall clock of a quest that changed nothing, median   | n/a (no rows)                   |                   | 0                     |
    | Stretches over 5 min with no row to explain them     | 0                               |                   | 3 quests              |
    | Quests that sent a subagent, such as a Scout         | 0                               |                   | 3 quests              |
    | OMH's overhead where it had work to check, median    | 13.5%                           |                   | 3 quests              |
    | The same, quests over a minute                       | 13.5%                           | ≤ 10% ✗           | 3 quests              |
    | Faults                                               | 0                               | 0 ✓               | 3 quests              |
    | Stops where OMH found the check red                  | 0                               |                   | 3 stops               |
    | Check runs by the Conductor, mean time               | 23 s a run                      |                   | 6 runs                |
    | Check runs by OMH, mean time                         | 29 s a run                      |                   | 2 runs                |
    | Check runs by OMH that repeated the Conductor's      | 2, 58 s in all, 58 s waited for | 0 s waited for ✗  | 2 runs                |
    | Commits sent out on OMH's pass                       | 3                               |                   | 3 commits             |
    | Commits sent out with no passing check               | 0                               | 0 without a yes ✓ | 3 commits             |
    | Commits sent out that no review had read             | 3                               |                   | 3 commits             |
    | Commits sent out over a review that refused them     | 0                               |                   | 3 commits             |
    | What the ship guard refused or asked, by rule        | none                            |                   | 5 push or PR commands |
    | Reviews by the Critic before a push, mean time       | n/a (no rows)                   |                   | 0                     |
    | Size of a model request, p90                         | 99.3 K tokens                   | < 100 K ✓         | 52 requests           |
    | Requests of 100 K tokens or more                     | 5                               |                   | 52 requests           |

    The trace doesn't show a wait on the Conductor's question tool, on a permission, or after the user interrupts the Conductor or closes OpenCode: all count as work, and a long one shows as a stretch with no row. A check in \`AGENTS.md\` other than OMH's leaves no row, whether it ran or not. Two check runs that overlap, as when OpenCode moved the first to the background, read as one after the other."
  `);
});

/** One quest of each kind the hand run had none of. */
function fiveQuests(): TraceRow[] {
  const short = questOf("short");
  const red = questOf("red");
  const open = questOf("open");
  const left = questOf("left");
  const yes = questOf("yes");
  return [
    // Under a minute, with a check that ran twice: 12 of 40 s.
    short.start(),
    short.check(18, "agent", { counted: false }),
    short.stop(20, "t1"),
    short.check(30, "omh"),
    short.green(30, "t1"),
    short.request(32),
    short.ship(38, "ok"),
    short.move(40, { from: "ready", on: "shipped", to: "done", tree: "t1" }),
    short.done(40, "shipped"),
    // Red at a stop, then 1,000 s of the user's time at `ask`.
    red.start(),
    red.stop(100, "t1"),
    red.check(110, "omh", { exit: 1 }),
    red.move(110, { from: "verify", on: "joined", to: "ask", note: "still red", tree: "t1" }),
    red.move(1_110, { from: "ask", on: "answered", to: "done", note: "you stop" }),
    red.done(1_110, "abandoned"),
    // At `ready`, and then the user opened a new session.
    open.start(),
    open.check(290, "agent"),
    open.stop(300, "t1"),
    open.green(300, "t1", 9),
    // Given up at `build`, after a red.
    left.start(),
    left.request(5, { input: 150_000 }),
    left.stop(60, "t1"),
    left.check(70, "omh", { exit: 1 }),
    left.move(70, { from: "verify", on: "joined", to: "build", note: "red", tree: "t1" }),
    // A red commit that went out on the user's yes, 60 s after the question, and then its PR.
    yes.start(),
    yes.check(100, "agent", { exit: 1 }),
    yes.request(140),
    yes.ship(200, "confirmed", { tree: "t1", rule: "red" }),
    yes.ship(220, "ok"),
    yes.move(230, { from: "build", on: "idle", to: "done", tree: "t1" }),
    yes.done(230, "shipped"),
  ];
}

test("a short quest, a wait at ask, one left at ready, one given up and a red push each count once", async () => {
  const found = report([...(await handRun()), ...fiveQuests()]);

  expect(secondsOf(found).slice(3)).toEqual([
    [40, 12],
    [110, 0],
    [300, 0],
    [Number.NaN, 0],
    [170, 0],
  ]);
  expect(found.commits).toEqual({ sent: 5, checked: 4, allowed: 1, unexplained: 0 });
  expect(formatReport(found)).toMatchInlineSnapshot(`
    "| Metric                                               | Value                                             | Target            | n                     |
    | ---------------------------------------------------- | ------------------------------------------------- | ----------------- | --------------------- |
    | How the quests ended                                 | shipped: 5; abandoned: 1; ready: 1; unfinished: 1 |                   | 8 quests              |
    | Quests that went on after another, with no prompt    | 0                                                 |                   | 8 quests              |
    | Wall clock of a quest that changed something, median | 2.8 min                                           | ≤ 20 min ✓        | 7 quests              |
    | The same, with at most 150 changed lines             | n/a (no rows)                                     | ≤ 10 min          | 0                     |
    | Its tool calls, median                               | 10                                                | ≤ 120 ✓           | 7 quests              |
    | Time to the first edit, median                       | 46 s                                              | ≤ 3 min ✓         | 2 quests              |
    | Wall clock of a quest that changed nothing, median   | n/a (no rows)                                     |                   | 0                     |
    | Stretches over 5 min with no row to explain them     | 0                                                 |                   | 7 quests              |
    | Quests that sent a subagent, such as a Scout         | 0                                                 |                   | 8 quests              |
    | OMH's overhead where it had work to check, median    | 0%                                                |                   | 7 quests              |
    | The same, quests over a minute                       | 0%                                                | ≤ 10% ✓           | 6 quests              |
    | Faults                                               | 0                                                 | 0 ✓               | 8 quests              |
    | Stops where OMH found the check red                  | 2                                                 |                   | 7 stops               |
    | Check runs by the Conductor, mean time               | 19 s a run                                        |                   | 9 runs                |
    | Check runs by OMH, mean time                         | 18 s a run                                        |                   | 5 runs                |
    | Check runs by OMH that repeated the Conductor's      | 3, 1.1 min in all, 1.1 min waited for             | 0 s waited for ✗  | 5 runs                |
    | Commits sent out on OMH's pass                       | 4                                                 |                   | 5 commits             |
    | Commits sent out with no passing check               | 1, 1 on the user's yes                            | 0 without a yes ✓ | 5 commits             |
    | Commits sent out that no review had read             | 5                                                 |                   | 5 commits             |
    | Commits sent out over a review that refused them     | 0                                                 |                   | 5 commits             |
    | What the ship guard refused or asked, by rule        | red: 0 refused, 1 asked                           |                   | 8 push or PR commands |
    | Reviews by the Critic before a push, mean time       | n/a (no rows)                                     |                   | 0                     |
    | Size of a model request, p90                         | 100.5 K tokens                                    | < 100 K ✗         | 55 requests           |
    | Requests of 100 K tokens or more                     | 6, 1 in a quest that began there                  |                   | 55 requests           |

    The trace doesn't show a wait on the Conductor's question tool, on a permission, or after the user interrupts the Conductor or closes OpenCode: all count as work, and a long one shows as a stretch with no row. A check in \`AGENTS.md\` other than OMH's leaves no row, whether it ran or not. Two check runs that overlap, as when OpenCode moved the first to the background, read as one after the other."
  `);
});

describe("a quest that stops on the tree it started on", () => {
  /** Commits a new file in `cwd`, and pushes it from there. */
  async function ship(omh: Started, repo: GitRepo): Promise<void> {
    await writeFile(join(repo.path, "b.ts"), "export const b = 1;\n");
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "b");
    await ran(omh, shell({ repo }, "check"));
    expect(await ran(omh, shell({ repo }, "git push"))).toEqual({ kind: "allowed" });
  }

  test.each<[string, (omh: Started) => Promise<void>]>([
    [
      "worked in another worktree",
      async (omh) => {
        await using other = await linkedWorktree(omh.repo);
        // The quest's first push from there is refused (#128), and later ones are the user's to allow.
        await ran(omh, shell({ repo: other }, "git push"));
        await ship(omh, other);
      },
    ],
    [
      "went back to its first branch",
      async (omh) => {
        await omh.repo.git("checkout", "-qb", "other");
        await ship(omh, omh.repo);
        await omh.repo.git("checkout", "-q", "-");
      },
    ],
  ])("changed something when it %s after a push", async (_, work) => {
    await using omh = await startOnFake({
      options: { check: "check", flags: { critic: false } },
      modules: [shipGuard, receipts],
      parts: wire,
      script: { ask: () => ({ kind: "option", id: "push" }) },
    });
    await omh.repo.git("commit", "-q", "--allow-empty", "-m", "a");
    await omh.driver.emitUserPrompt(userPrompt("Add b.ts on a branch of its own, and push it"));
    await work(omh);
    await omh.driver.emitIdle(conductorIdle());

    const [quest] = report(await omh.rows()).quests;
    expect(quest).toMatchObject({ outcome: "shipped", changed: true });
  });

  test.each([
    ["went out on a pass", "ok", "t1", true],
    ["went out on a yes", "confirmed", "t1", true],
    ["was refused", "refused", "t1", false],
    ["was declined", "declined", "t1", false],
    ["sent only what was there before it", "ok", "t0", false],
  ] as const)("and whose push %s", (_, verdict, tree, changed) => {
    const q = questOf("s");
    const stop = q.move(30, { from: "build", on: "idle", to: "done", tree: "t0" });
    const found = report([q.start(), q.ship(20, verdict, { tree }), stop, q.done(30, "no-change")]);

    expect(found.quests.map((quest) => quest.changed)).toEqual([changed]);
  });
});

test("with no rows, no metric has a value", () => {
  const text = formatReport(report([]));
  const [, , ...metrics] = text.split("\n").filter((line) => line.startsWith("|"));

  expect(metrics).not.toBeEmpty();
  for (const metric of metrics) expect(metric).toContain("| n/a (no rows) |");
  expect(text).not.toMatch(/[✓✗]|NaN/);
});

test("each way out of verify reads as green or red, as the notice it posts says", () => {
  const q = questOf("s");
  for (const { from, on, to, note, effects = [] } of EDGES) {
    if (from !== "verify" || on !== "joined") continue;
    const passed = effects.some((e) => e.kind === "notice" && e.template === "green");
    const { stops } = report([q.start(), q.move(10, { from, on, to, note })]);

    expect([note, stops]).toEqual([note, { verified: 1, red: passed ? 0 : 1 }]);
  }
});

test("in an older trace, a green join that led on to the plan's next step reads as green", () => {
  const q = questOf("s");
  const note = "green, plan steps left";
  const joined = q.move(10, { from: "verify", on: "joined", to: "build", note });

  expect(report([q.start(), joined]).stops).toEqual({ verified: 1, red: 0 });
});

test("a quest with no start row is left out", () => {
  const q = questOf("s");

  expect(report([q.check(5, "agent"), q.green(10, "t1"), q.done(10, "ready")]).quests).toEqual([]);
});

test("since keeps the quests that started then, and an earlier pass or review still counts", () => {
  const q = questOf("s");
  const first = [q.start(), q.check(10, "agent"), q.review(10, "ship", 5)];
  const second = asSecond([q.start(), q.ship(20, "ok"), q.done(30, "ready")], 50);
  const found = report([...first, ...second], { since: 50_000 });

  expect(found.quests.map((quest) => quest.outcome)).toEqual(["ready"]);
  expect(found.checks.agent.count).toBe(0);
  expect(found.commits).toEqual({ sent: 1, checked: 1, allowed: 0, unexplained: 0 });
  expect(found.unread.commits).toBe(0);
});

test("rows out of order in the file read in the order they happened", () => {
  const q = questOf("s");
  const rows = [q.start(), q.request(10), q.prompt(100, "ready"), q.done(120, "shipped")];

  expect(secondsOf(report(rows.toReversed()))).toEqual([[30, 0]]);
});

const working = { from: "build", on: "idle", to: "verify" } as const;
const judged = { from: "build", on: "idle", to: "build" } as const;
const interrupted = { from: "verify", on: "interrupted", to: "build" } as const;
const prompted = { from: "verify", on: "prompted", to: "build" } as const;
const red = { from: "verify", on: "joined", to: "build" } as const;

test.each([
  ["at ready", [], "ready", 30],
  ["at ask", [], "ask", 30],
  ["at build, while the Conductor works", [], "build", 100],
  ["at build, after a stop on a tree already judged", [judged], "build", 30],
  ["at build, after an interrupt", [working, interrupted], "build", 30],
  ["at build, after a prompt ended the check", [working, prompted], "build", 100],
  ["at build, after a red sent the work back", [working, red], "build", 100],
  ["at verify, while the check runs", [working], "verify", 100],
] as const)("a prompt %s", (_, moves, node, seconds) => {
  const q = questOf("s");
  const before = moves.map((move, i) => q.move(8 + i, move));
  const rows = [q.start(), q.request(5), ...before, q.request(10), q.prompt(80, node)];

  expect(secondsOf(report([...rows, q.done(100, "abandoned")]))).toEqual([[seconds, 0]]);
});

test.each([
  ["", false],
  [" after a restart", true],
] as const)(
  "a prompt%s that frees a verify that failed ends a wait, and the next one typed at work doesn't",
  (_, restarted) => {
    const q = questOf("s");
    const stalled = [q.start(), q.stop(10, "t1"), q.fault(10, "verify")];
    // A restarted OMH takes the quest back to `build` as it loads it, before it writes the prompt's row.
    const freed = restarted
      ? [q.move(80, interrupted), q.prompt(80, "build")]
      : [q.prompt(80, "verify"), q.move(80, prompted)];
    const after = [q.request(90), q.prompt(95, "build"), q.done(100, "abandoned")];
    const rows = [...stalled, ...freed, ...after];

    expect(secondsOf(report(rows))).toEqual([[30, 0]]);
    expect(formatReport(report(rows))).toMatch(/\| Faults +\| verify: 1 +\| 0 ✗/);
  }
);

test("what the user waited on after ready isn't taken from the time before it", () => {
  const q = questOf("s");
  const ready = [q.start(), q.check(90, "agent"), q.stop(100, "t1"), q.green(100, "t1")];
  const closed = { ...q.done(5_000, "ready"), wall_ms: 100_000 } as TraceRow;

  expect(secondsOf(report([...ready, q.prompt(4_000, "ready"), closed]))).toEqual([[100, 0]]);
});

test.each([
  ["on a tree the Conductor had checked in a form that doesn't count", "agent", "t1", 1, 0, 10],
  ["on a tree the Conductor had not checked", "agent", "t0", 0, 0, 0],
  ["on a tree only OMH had checked", "omh", "t1", 1, 0, 0],
  ["that fails", "agent", "t1", 0, 1, 0],
] as const)("OMH's run of the check %s", (_, by, tree, firstExit, exit, seconds) => {
  const q = questOf("s");
  const first = q.check(20, by, { tree, exit: firstExit, counted: false });

  const rows = [q.start(), first, q.check(40, "omh", { exit }), q.done(50, "abandoned")];
  expect(secondsOf(report(rows))).toEqual([[50, seconds]]);
});

/** A quest that ended at `seconds` on the tree it started on. */
function reading(session: string, seconds: number, rows: TraceRow[] = []): TraceRow[] {
  const q = questOf(session);
  const stop = q.move(seconds, { from: "build", on: "idle", to: "done", tree: "t0" }, 0);
  return [q.start(), ...rows, stop, q.done(seconds, "no-change", 0)];
}

/** `rows` as the session's second quest, `seconds` later. */
const asSecond = (rows: TraceRow[], seconds: number): TraceRow[] =>
  rows.map((row) => ({ ...row, quest: 2, ts: row.ts + seconds * 1_000 }));

/** Each of `quests` as the session's next one, hours after the one before. */
const inTurn = (...quests: TraceRow[][]): TraceRow[] =>
  quests.flatMap((rows, i) =>
    rows.map((row) => ({ ...row, quest: i + 1, ts: row.ts + i * 10_000_000 }))
  );

test("a quest is small when its last review read at most 150 changed lines, whatever its edit calls", () => {
  /** Its reviews read a change of each of `sizes` in turn. */
  const quest = (minutes: number, edits: number, sizes: (number | undefined)[], tree = "t1") => {
    const q = questOf(`${minutes} min`);
    const reviews = sizes.map((lines, i) =>
      q.review(60 + i, "fix", 10, tree, lines === undefined ? {} : { lines })
    );
    return [q.start(), ...reviews, q.green(minutes * 60, tree, edits)];
  };
  const small = [quest(4, 0, [150]), quest(8, 9, [400, 100])];
  const large = [quest(20, 1, [151]), quest(30, 1, [100, 400])];
  const unsized = [quest(40, 1, []), quest(50, 1, [undefined]), quest(60, 1, [100, undefined])];
  // It only pushed what was there.
  const unchanged = quest(1, 0, [10], "t0");
  const found = report([...small, ...large, ...unsized, unchanged].flat());

  expect(linesOf(found, /that changed something|with at most 150/)).toEqual([
    "| Wall clock of a quest that changed something, median | 30 min | ≤ 20 min ✗ | 7 quests |",
    "| The same, with at most 150 changed lines | 6 min | ≤ 10 min ✓ | 2 quests |",
  ]);
});

test("a session that only read meets no target of the work OMH checks", () => {
  const q = questOf("s");
  const first = reading("s", 120, [
    q.request(5, { input: 209 }),
    q.request(90, { input: 150_000 }),
  ]);
  const second = reading("s", 900, [q.request(10, { input: 160_000 }), q.request(800)]);

  expect(formatReport(report([...first, ...asSecond(second, 200)]))).toMatchInlineSnapshot(`
    "| Metric                                               | Value                            | Target          | n          |
    | ---------------------------------------------------- | -------------------------------- | --------------- | ---------- |
    | How the quests ended                                 | no-change: 2                     |                 | 2 quests   |
    | Quests that went on after another, with no prompt    | 0                                |                 | 2 quests   |
    | Wall clock of a quest that changed something, median | n/a (no rows)                    | ≤ 20 min        | 0          |
    | The same, with at most 150 changed lines             | n/a (no rows)                    | ≤ 10 min        | 0          |
    | Its tool calls, median                               | n/a (no rows)                    | ≤ 120           | 0          |
    | Time to the first edit, median                       | n/a (no rows)                    | ≤ 3 min         | 0          |
    | Wall clock of a quest that changed nothing, median   | 8.5 min                          |                 | 2 quests   |
    | Stretches over 5 min with no row to explain them     | 1, 13.2 min in all               |                 | 2 quests   |
    | Quests that sent a subagent, such as a Scout         | 0                                |                 | 2 quests   |
    | OMH's overhead where it had work to check, median    | n/a (no rows)                    |                 | 0          |
    | The same, quests over a minute                       | n/a (no rows)                    | ≤ 10%           | 0          |
    | Faults                                               | 0                                | 0 ✓             | 2 quests   |
    | Stops where OMH found the check red                  | n/a (no rows)                    |                 | 0          |
    | Check runs by the Conductor, mean time               | n/a (no rows)                    |                 | 0          |
    | Check runs by OMH, mean time                         | n/a (no rows)                    |                 | 0          |
    | Check runs by OMH that repeated the Conductor's      | n/a (no rows)                    | 0 s waited for  | 0          |
    | Commits sent out on OMH's pass                       | n/a (no rows)                    |                 | 0          |
    | Commits sent out with no passing check               | n/a (no rows)                    | 0 without a yes | 0          |
    | Commits sent out that no review had read             | n/a (no rows)                    |                 | 0          |
    | Commits sent out over a review that refused them     | n/a (no rows)                    |                 | 0          |
    | What the ship guard refused or asked, by rule        | n/a (no rows)                    |                 | 0          |
    | Reviews by the Critic before a push, mean time       | n/a (no rows)                    |                 | 0          |
    | Size of a model request, p90                         | 160.1 K tokens                   | < 100 K ✗       | 4 requests |
    | Requests of 100 K tokens or more                     | 2, 1 in a quest that began there |                 | 4 requests |

    The trace doesn't show a wait on the Conductor's question tool, on a permission, or after the user interrupts the Conductor or closes OpenCode: all count as work, and a long one shows as a stretch with no row. A check in \`AGENTS.md\` other than OMH's leaves no row, whether it ran or not. Two check runs that overlap, as when OpenCode moved the first to the background, read as one after the other."
  `);
});

test("quests that only read don't dilute what OMH cost the others", () => {
  const q = questOf("work");
  const work = [q.start(), q.check(40, "agent", { counted: false }), q.stop(50, "t1")];
  const checked = [
    ...work,
    q.check(80, "omh", { took: 30 }),
    q.green(80, "t1"),
    q.done(80, "ready"),
  ];
  const text = formatReport(report([...checked, ...reading("a", 100), ...reading("b", 100)]));

  expect(text).toMatch(/OMH's overhead where .* 37\.5% .*\| 1 quest /);
  expect(text).toMatch(/Its tool calls, median .*\| 1 quest /);
  expect(text).toMatch(/changed nothing, median +\| 1\.7 min .*\| 2 quests /);
});

test("a quest that ended on what others had pushed changed nothing, also after a push of its first tree (#165)", () => {
  const q = questOf("s");
  const stop = q.move(100, { from: "build", on: "idle", to: "done", tree: "t1" }, 0);
  const pulled = report([q.start(), stop, q.done(100, "no-change", 0)]);
  const push = q.ship(20, "ok", { tree: "t0" });
  const pushed = report([q.start(), push, stop, q.done(100, "shipped", 0)]);

  expect(pulled.quests).toMatchObject([{ changed: false, guarded: false }]);
  expect(pushed.quests).toMatchObject([{ changed: false, guarded: true }]);
});

test("a quest that only pushed counts in the overhead: OMH had its commit to check", () => {
  const q = questOf("s");
  const refused = q.ship(20, "refused", { tree: "t0", rule: "no-receipt" });
  const found = report(reading("s", 100, [refused, q.ship(60, "ok", { tree: "t0" })]));

  expect(formatReport(found)).toMatch(/OMH's overhead where .* 40% .*\| 1 quest /);
});

const minutes = (count: number) => count * 60;

test.each([
  ["of five minutes", (q) => [q.request(minutes(5)), q.request(minutes(10))], []],
  ["past five minutes", (q) => [q.request(minutes(1)), q.request(minutes(7))], [6]],
  ["that ends in a long run of the check", (q) => [q.check(540, "agent", { took: 500 })], []],
  ["that ends in the user's answer to the guard", (q) => [q.ship(540, "confirmed")], []],
  ["after the work ended", (q) => [q.request(minutes(5)), q.request(minutes(20))], []],
] as const satisfies [string, (q: Rows) => TraceRow[], number[]][])(
  "a stretch with no row %s",
  (_, rows, silent) => {
    const [quest] = report(reading("s", minutes(10), rows(questOf("s")))).quests;

    expect(quest?.silentMs).toEqual(silent.map((count) => minutes(count) * 1_000));
  }
);

test("what the Conductor did on a prompt typed at ready counts in the quest that prompt started", () => {
  const q = questOf("s");
  const size = { input: 150_000 };
  const first = [q.start(), q.request(5), q.stop(100, "t1"), q.green(100, "t1")];
  // Its first edit opens the next quest, at 1,600 s, so the rows until then name the one before.
  const held = [
    q.prompt(1_000, "ready"),
    q.request(1_200, size),
    q.request(1_250, { helper: "scout" }),
    q.check(1_590, "agent", { took: 330 }),
    { ...q.done(1_600, "ready"), wall_ms: 100_000 } as TraceRow,
  ];
  const opened = [q.start(), q.request(601, size), q.stop(700, "t2"), q.green(700, "t2")];
  const found = report([...first, ...held, ...asSecond(opened, 1_000)]);

  expect(found.quests).toMatchObject([
    { wallMs: 100_000, silentMs: [], helped: false },
    { wallMs: 700_000, silentMs: [], helped: true },
  ]);
  expect(found.requests.map(({ began }) => began)).toEqual([100, 150_090, 150_090]);
});

test("a request after a quiet pass is another agent's, not a reply to it", () => {
  const q = questOf("s");
  const ready = [q.start(), q.check(90, "agent"), q.stop(100, "t1"), q.green(100, "t1")];

  expect(secondsOf(report([...ready, q.request(4_000)]))).toEqual([[100, 0]]);
});

test("a Scout's request is no reply, and its size is left out", () => {
  const q = questOf("s");
  const ready = [q.start(), q.stop(100, "t1"), q.check(110, "omh"), q.green(110, "t1")];
  const found = report([...ready, q.request(111, { helper: "scout" }), q.request(115)]);

  expect(secondsOf(found)).toEqual([[110, 5]]);
  expect(found.requests).toEqual([{ tokens: 100, began: 100 }]);
  expect(formatReport(found)).toMatch(/sent a subagent, such as a Scout +\| 1 +\|/);
});

test("a review costs its time, once where OMH's run of the check repeated one beside it", () => {
  const [q, other] = [questOf("s"), questOf("other")];
  const found = report([
    q.start(),
    q.check(50, "agent", { counted: false }),
    q.request(70, { helper: "critic" }),
    q.check(80, "omh", { took: 20 }),
    q.review(100, "fix", 40),
    q.ship(100, "refused", { tree: "t1", rule: "review" }),
    q.done(200, "shipped"),
    other.start(),
    other.request(20, { helper: "scout" }),
    other.request(30, { helper: "critic" }),
    other.review(80, "ship", 60),
    other.ship(80, "ok"),
    other.done(200, "shipped"),
  ]);

  expect(secondsOf(found)).toEqual([
    [200, 40],
    [200, 60],
  ]);
  expect(found.quests.map((quest) => quest.helped)).toEqual([false, true]);
  expect(linesOf(found, /Reviews by the Critic/)).toMatchInlineSnapshot(`
    [
      "| Reviews by the Critic on a model that the trace doesn't name, mean time | 50 s a review, 1 request at the median, 1 refused the push, 0 overruled by the user, 0 never came back | | 2 reviews |",
    ]
  `);
});

test("the user's prompt right after a green leaves no reply to count", () => {
  const q = questOf("s");
  const ready = [q.start(), q.stop(100, "t1"), q.check(110, "omh"), q.green(110, "t1")];
  const rows = [...ready, q.prompt(200, "ready"), q.request(215), q.done(220, "shipped")];

  expect(secondsOf(report(rows))).toEqual([[130, 0]]);
});

test.each(["commit-first", "no-receipt", "other-commit", "unreadable", "elsewhere"] as const)(
  "the way round a push refused as %s costs its time, once, without the user's",
  (rule) => {
    const q = questOf("s");
    const rows = [
      q.start(),
      q.check(50, "agent", { counted: false }),
      q.ship(100, "refused", { rule }),
      q.request(110),
      q.prompt(200, "ready"),
      q.check(230, "omh"),
      q.ship(240, "ok"),
      q.done(250, "shipped"),
    ];
    const found = report(rows);

    // 100 to 110, then 200 to 240, with OMH's run of the check inside it.
    expect(secondsOf(found)).toEqual([[160, 50]]);
    expect(found.guard.rules).toEqual(new Map([[rule, { refused: 1, asked: 0 }]]));
  }
);

test("the user's answer to a push nothing could check sends nobody round", () => {
  const q = questOf("s");
  const answered = q.ship(100, "confirmed", { rule: "no-receipt" });
  const later = [q.ship(150, "ok"), q.done(200, "shipped")];
  const found = report([q.start(), q.request(60), answered, ...later]);

  expect(secondsOf(found)).toEqual([[160, 0]]);
  expect(found.guard.rules).toEqual(new Map([["no-receipt", { refused: 0, asked: 1 }]]));
});

test("a push refused over its files costs nothing: the Conductor left them out", () => {
  const q = questOf("s");
  const refused = q.ship(100, "refused", { tree: "t1", rule: "uncommitted" });

  expect(
    secondsOf(report([q.start(), refused, q.ship(150, "ok"), q.done(200, "shipped")]))
  ).toEqual([[200, 0]]);
});

test("a check by OMH is repeated when the Conductor ran it on that tree first, in the same quest", () => {
  const [q, other] = [questOf("s"), questOf("other")];
  const agents = [q.start(), q.check(20, "agent", { counted: false }), q.check(25, "agent")];
  const first = [other.start(), other.check(60, "omh"), q.check(30, "omh", { tree: "t2" })];

  const none = report([...agents, ...first]);
  expect(none.repeated).toEqual({ count: 0, ms: 0, waitedMs: 0 });
  expect(linesOf(none, /repeated/)).toEqual([
    "| Check runs by OMH that repeated the Conductor's | 0 | 0 s waited for ✓ | 2 runs |",
  ]);
  const found = report([...agents, ...first, q.check(40, "omh"), q.check(60, "omh", { exit: 1 })]);
  expect(found.repeated).toEqual({ count: 2, ms: 20_000, waitedMs: 20_000 });
});

describe("a check by OMH that repeated the Conductor's", () => {
  /** Its run takes 20 s and ends at `end`. */
  const repeatedBeside = (end: number, ...reviews: TraceRow[]) => {
    const q = questOf("s");
    const run = [q.start(), q.check(50, "agent"), q.check(end, "omh", { took: 20 })];
    return linesOf(report([...run, ...reviews, q.done(200, "shipped")]), /repeated/);
  };
  const [own, other] = [questOf("s"), questOf("other")];

  test.each<[string, string[], string]>([
    ["inside a longer review", repeatedBeside(90, own.review(100, "ship", 40)), "0 s"],
    ["that outlasts its review by 5 s", repeatedBeside(105, own.review(100, "ship", 40)), "5 s"],
    ["with no review beside it", repeatedBeside(90, own.review(150, "ship", 40)), "20 s"],
    [
      "beside another quest's review",
      repeatedBeside(90, other.start(), other.review(100, "ship", 40)),
      "20 s",
    ],
  ])("is held against its target for what someone waited: %s", (_, lines, waited) => {
    const verdict = waited === "0 s" ? "✓" : "✗";
    expect(lines).toEqual([
      `| Check runs by OMH that repeated the Conductor's | 1, 20 s in all, ${waited} waited for | 0 s waited for ${verdict} | 1 run |`,
    ]);
  });

  test("adds its wait to that of the others", () => {
    const { repeated } = report([
      own.start(),
      own.check(50, "agent"),
      own.check(90, "omh", { took: 20 }),
      own.review(100, "fix", 40),
      own.check(130, "omh", { took: 20 }),
      other.start(),
      other.check(50, "agent"),
      other.check(90, "omh", { took: 20 }),
    ]);

    expect(repeated).toEqual({ count: 3, ms: 60_000, waitedMs: 40_000 });
  });
});

test("the rows the runner writes show one run by OMH after a line that didn't count, and none after one that did", async () => {
  const repeatedAfter = async (line: string) => {
    await using omh = await startOnFake({
      options: { check: "check" },
      modules: [receipts],
      parts: wire,
      script: { exec: () => ({ exitCode: 0, ms: 30_000 }) },
    });
    await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
    await writeFile(join(omh.repo.path, "a.ts"), "export const a = 1;\n");
    await ran(omh, shell(omh, line));
    await omh.driver.emitIdle(conductorIdle());
    return report(await omh.rows()).repeated;
  };

  expect(await repeatedAfter("check | tail -8; echo $?")).toEqual({
    count: 1,
    ms: 30_000,
    waitedMs: 30_000,
  });
  expect(await repeatedAfter("check | tail -8; git status")).toEqual({
    count: 0,
    ms: 0,
    waitedMs: 0,
  });
});

test.each([
  ["that didn't count", { counted: false }],
  ["that failed", { exit: 1 }],
])("an ok on a run %s is a commit out without a yes, and misses the target", (_, run) => {
  const q = questOf("s");
  const found = report([q.start(), q.check(10, "agent", run), q.ship(20, "ok")]);

  expect(found.commits).toEqual({ sent: 1, checked: 0, allowed: 0, unexplained: 1 });
  expect(formatReport(found)).toMatch(/no passing check .*\| 1 .*\| 0 without a yes ✗/);
  expect(formatReport(found)).toMatch(/on OMH's pass +\| 0 /);
});

test("in an older trace, a PR for a commit made on the line that got the yes asks for no pass, nor counts as one", () => {
  const q = questOf("s");
  const yes = q.ship(20, "confirmed", { tree: "t0", rule: "no-check" });

  const found = report([q.start(), yes, q.ship(30, "ok")]);

  expect(found.commits).toEqual({ sent: 2, checked: 0, allowed: 1, unexplained: 0 });
  expect(formatReport(found)).toMatch(/on OMH's pass +\| 0 /);
});

test("a commit out of a repo that the user said has no check went on their word, and no question or refusal", () => {
  const q = questOf("s");
  const found = report([q.start(), q.ship(20, "ok", { tree: "t0", rule: "no-check" })]);

  expect(found.commits).toEqual({ sent: 1, checked: 0, allowed: 1, unexplained: 0 });
  expect(found.guard).toEqual({ seen: 1, interrupted: 0, rules: new Map() });
});

test("a refused, declined or unborn commit was never sent", () => {
  const q = questOf("s");
  const refused = q.ship(10, "refused", { tree: "t1", rule: "red" });
  const declined = q.ship(20, "declined", { tree: "t1", rule: "red" });
  const found = report([q.start(), refused, declined, q.ship(30, "ok", {})]);

  expect(found.commits.sent).toBe(0);
  expect(found.guard.rules).toEqual(new Map([["red", { refused: 1, asked: 1 }]]));
});

describe("a commit that no review had read", () => {
  const q = questOf("s");
  const read = [q.start(), q.review(10, "ship", 5), q.ship(10, "ok")];

  test.each<[string, TraceRow[], Report["unread"]]>([
    [
      "one, for a later push of a quest whose first was read",
      [...read, q.ship(20, "ok", { tree: "t2" })],
      { commits: 1, after: new Map([["ship", 1]]) },
    ],
    [
      "none, when the user overruled the review",
      [q.start(), q.review(10, "fix", 5), q.ship(20, "confirmed", { tree: "t1", rule: "review" })],
      { commits: 0, after: new Map() },
    ],
    [
      "one, when the review of the fix failed, whatever the one before it found",
      [
        q.start(),
        q.review(10, "fix", 5),
        q.review(20, "error", 5, "t2"),
        q.ship(20, "ok", { tree: "t2" }),
      ],
      { commits: 1, after: new Map([["error", 1]]) },
    ],
    [
      "two, each by the review before it",
      [
        q.start(),
        q.ship(10, "ok"),
        q.review(20, "ship", 5, "t2"),
        q.ship(20, "ok", { tree: "t2" }),
        q.ship(30, "ok", { tree: "t3" }),
      ],
      { commits: 2, after: new Map([["ship", 1]]) },
    ],
    [
      "one, after no review of its own quest, when only an earlier one had a review",
      [...read, ...asSecond([q.start(), q.ship(10, "ok", { tree: "t2" })], 100)],
      { commits: 1, after: new Map() },
    ],
    [
      "one, when only a later review read it",
      [q.start(), q.ship(10, "ok"), q.review(20, "ship", 5)],
      { commits: 1, after: new Map() },
    ],
    [
      "one, when only another session's review read it",
      [...read, questOf("other").start(), questOf("other").ship(20, "ok")],
      { commits: 1, after: new Map() },
    ],
  ])("%s", (_, rows, expected) => {
    expect(report(rows).unread).toEqual(expected);
  });

  test("is told apart in words by how its quest's last review ended", () => {
    const [none, refused, failed] = [questOf("none"), questOf("refused"), questOf("failed")];
    const found = report([
      none.start(),
      none.ship(10, "ok"),
      refused.start(),
      refused.review(10, "fix", 5),
      refused.ship(20, "ok", { tree: "t2" }),
      failed.start(),
      failed.review(10, "error", 5),
      failed.ship(10, "ok"),
      ...read,
      q.ship(20, "ok", { tree: "t2" }),
      q.ship(30, "ok", { tree: "t3" }),
    ]);

    expect(linesOf(found, /no review had read/)).toMatchInlineSnapshot(`
      [
        "| Commits sent out that no review had read | 5, 1 after a review that refused, 1 after a review that failed, 2 after a review that passed | | 6 commits |",
      ]
    `);
  });
});

describe("the reviews", () => {
  const high = { model: "provider/strong#high" };
  const other = { model: "provider/quick" };
  const helped = (q: Rows, helper: string, ...seconds: number[]) =>
    seconds.map((second) => q.request(second, { helper }));

  test("get a line per model, with what sets them apart", () => {
    const [overruled, refused, late] = [questOf("overruled"), questOf("refused"), questOf("late")];
    const [passed, unread] = [questOf("passed"), questOf("unread")];
    const found = report([
      overruled.start(),
      // The host reports the last request after the review has ended.
      ...helped(overruled, "h1", 20, 30, 41),
      overruled.review(40, "fix", 30, "t1", high),
      overruled.ship(60, "confirmed", { tree: "t1", rule: "review" }),
      refused.start(),
      ...helped(refused, "h2", 20, 25, 30, 35, 40),
      // The same model, through another provider.
      refused.review(100, "fix", 90, "t1", { model: "company/strong#high" }),
      late.start(),
      ...helped(late, "h3", 20),
      late.review(130, "error", 120, "t1", high),
      passed.start(),
      ...helped(passed, "h4", 20, 30),
      passed.review(40, "ship", 30, "t1", other),
      // Git could not read the change, so there was no model to run on.
      unread.start(),
      unread.review(10, "error", 0),
    ]);

    expect(linesOf(found, /Reviews by the Critic/)).toMatchInlineSnapshot(`
      [
        "| Reviews by the Critic on strong#high, mean time | 1.3 min a review, 3 requests at the median, 2 refused the push, 1 overruled by the user, 1 never came back | | 3 reviews |",
        "| Reviews by the Critic on quick, mean time | 30 s a review, 2 requests at the median, 0 refused the push, 0 overruled by the user, 0 never came back | | 1 review |",
        "| Reviews by the Critic on a model that the trace doesn't name, mean time | 0 s a review, 0 refused the push, 0 overruled by the user, 1 never came back | | 1 review |",
      ]
    `);
  });

  test("give no number of requests where a Scout began beside the review, but do where one ran before or after", () => {
    const [apart, beside] = [questOf("apart"), questOf("beside")];
    const found = report([
      apart.start(),
      ...helped(apart, "scout", 5, 15),
      // The host's own, for the session's title.
      apart.request(12),
      ...helped(apart, "critic", 20, 30),
      apart.review(40, "ship", 30, "t1", high),
      ...helped(apart, "scout 2", 50),
      beside.start(),
      ...helped(beside, "scout", 15),
      ...helped(beside, "critic", 20, 30),
      beside.review(40, "ship", 30, "t1", other),
    ]);

    expect(linesOf(found, /Reviews by the Critic/)).toMatchInlineSnapshot(`
      [
        "| Reviews by the Critic on strong#high, mean time | 30 s a review, 2 requests at the median, 0 refused the push, 0 overruled by the user, 0 never came back | | 1 review |",
        "| Reviews by the Critic on quick, mean time | 30 s a review, 0 refused the push, 0 overruled by the user, 0 never came back | | 1 review |",
      ]
    `);
  });

  test("count a refusal as overruled once, by a later yes to its own commit", () => {
    const [q, other] = [questOf("s"), questOf("other")];
    const yes = (tree: string) => q.ship(10, "confirmed", { tree });
    const session = inTurn(
      [
        q.start(),
        q.review(20, "fix", 5, "t1", high),
        // The user let this one out over something else, such as a red check.
        q.review(30, "ship", 5, "t2", high),
        q.review(40, "fix", 5, "t3", high),
      ],
      // The first push let out failed, so the next quest is asked about the same commit again.
      [q.start(), yes("t1"), yes("t2")],
      [q.start(), yes("t1")]
    );
    const found = report([
      ...session,
      // Said yes to before any review, and in another session.
      other.start(),
      other.ship(10, "confirmed", { tree: "t1" }),
      other.review(20, "fix", 5, "t1", high),
      other.review(30, "fix", 5, "t3", high),
    ]);

    expect(found.reviews.get("strong#high")).toMatchObject({ refused: 4, overruled: 1 });
  });
});

describe("a commit that went out on the user's yes", () => {
  const q = questOf("s");
  const pass = q.check(10, "agent");
  const failed = q.check(10, "agent", { exit: 1 });
  const refused = q.review(20, "fix", 5);

  test.each<[string, TraceRow[], RowOf<"ship">["rule"], { checked: number; overruled: number }]>([
    ["over a review, and had passed", [pass, refused], "review", { checked: 1, overruled: 1 }],
    ["over a red check", [failed], "red", { checked: 0, overruled: 0 }],
    ["over a red check and a review", [failed, refused], "red", { checked: 0, overruled: 1 }],
    ["over a review, in a repo with no check", [refused], "review", { checked: 0, overruled: 1 }],
    [
      "over files that it leaves out, which the pass had read",
      [q.check(10, "agent", { tree: "work" }), q.review(20, "ship", 5)],
      "uncommitted",
      { checked: 0, overruled: 0 },
    ],
    [
      "before a review refused it",
      [failed, q.review(40, "fix", 5)],
      "red",
      { checked: 0, overruled: 0 },
    ],
  ])("%s", (_, rows, rule, { checked, overruled }) => {
    const found = report([q.start(), ...rows, q.ship(30, "confirmed", { tree: "t1", rule })]);

    expect(found.commits).toEqual({ sent: 1, checked, allowed: 1 - checked, unexplained: 0 });
    expect(found.overruled).toBe(overruled);
  });

  test("over a review counts once, also when the next quest opens its PR", () => {
    const yes = q.ship(30, "confirmed", { tree: "t1", rule: "review" });
    const next = asSecond([q.start(), q.ship(10, "ok")], 100);
    const found = report([q.start(), pass, refused, yes, ...next]);

    expect(found.commits.sent).toBe(2);
    expect(found.overruled).toBe(1);
  });

  test("over a review has a line of its own, and none among those with no passing check", () => {
    const yes = q.ship(30, "confirmed", { tree: "t1", rule: "review" });

    expect(
      linesOf(report([q.start(), pass, refused, yes]), /Commits sent out/)
    ).toMatchInlineSnapshot(`
      [
        "| Commits sent out on OMH's pass | 1 | | 1 commit |",
        "| Commits sent out with no passing check | 0 | 0 without a yes ✓ | 1 commit |",
        "| Commits sent out that no review had read | 0 | | 1 commit |",
        "| Commits sent out over a review that refused them | 1 | | 1 commit |",
      ]
    `);
  });
});

test("a push interrupted during its review is told apart from one that the review refused", async () => {
  const reading = Promise.withResolvers<void>();
  await using omh = await startOnFake({
    options: { check: "check" },
    modules: [shipGuard, receipts],
    parts: wire,
    script: {
      createHelper: () => {
        reading.resolve();
        return new Promise<never>(() => {});
      },
    },
  });
  await omh.driver.emitUserPrompt(userPrompt("Add b.ts, and push it"));
  await writeFile(join(omh.repo.path, "b.ts"), "export const b = 1;\n");
  await omh.repo.git("add", "-A");
  await omh.repo.git("commit", "-qm", "b");
  await ran(omh, shell(omh, "check"));
  const call = new AbortController();
  const push = omh.driver.emitToolBefore(shell(omh, "git push"), call.signal);
  await reading.promise;
  call.abort();
  await push;

  const interrupted = report(await omh.rows());
  expect(interrupted.guard).toEqual({ seen: 1, interrupted: 1, rules: new Map() });

  const defect = { path: "b.ts", line: 1, severity: "blocking", why: "Loses a row." };
  omh.driver.script.createHelper = () => ({ submits: [{ defects: [defect] }] });
  await ran(omh, shell(omh, "git push"));
  expect(linesOf(report(await omh.rows()), /by rule/)).toMatchInlineSnapshot(`
    [
      "| What the ship guard refused or asked, by rule | review: 1 refused, 0 asked; 1 interrupted during the review | | 2 push or PR commands |",
    ]
  `);
});

test("a quest that went on with no prompt is counted, and in no median", () => {
  const q = questOf("s");
  const lasting = (seconds: number, tree: string, of?: Pick<RowOf<"start">, "round">) => {
    const end = { ...q.done(seconds, "shipped"), first_edit_ms: seconds * 100 } as TraceRow;
    const read = q.review(5, "ship", 0, tree, { lines: 10 });
    return [q.start(of), read, q.ship(5, "ok", { tree }), end];
  };
  const found = report(
    inTurn(
      lasting(600, "t1"),
      lasting(360, "t1", { round: 1 }),
      // It only pushed what was there, so it changed nothing.
      lasting(90, "t0", { round: 2 }),
      lasting(1_200, "t1")
    )
  );

  expect(linesOf(found, /ended|went on|median|The same|Stretches/)).toMatchInlineSnapshot(`
    [
      "| How the quests ended | shipped: 4 | | 4 quests |",
      "| Quests that went on after another, with no prompt | 2, 1 in a second round or later | | 4 quests |",
      "| Wall clock of a quest that changed something, median | 15 min | ≤ 20 min ✓ | 2 quests |",
      "| The same, with at most 150 changed lines | 15 min | ≤ 10 min ✗ | 2 quests |",
      "| Its tool calls, median | 10 | ≤ 120 ✓ | 2 quests |",
      "| Time to the first edit, median | 1.5 min | ≤ 3 min ✓ | 2 quests |",
      "| Wall clock of a quest that changed nothing, median | n/a (no rows) | | 0 |",
      "| Stretches over 5 min with no row to explain them | 3, 35.8 min in all | | 4 quests |",
      "| OMH's overhead where it had work to check, median | 0% | | 2 quests |",
      "| The same, quests over a minute | 0% | ≤ 10% ✓ | 2 quests |",
    ]
  `);
});

test.each<[string, (number | undefined)[], number[]]>([
  ["several after one prompt", [undefined, 1, 2, 3], [0, 1, 2, 3]],
  ["one after each prompt", [undefined, 1, undefined, 1], [0, 1, 0, 1]],
  ["one after a prompt that came during another", [undefined, 1, 1], [0, 1, 1]],
  ["those after a quest that spent a round of its own", [undefined, 2, 3], [0, 1, 2]],
])("rounds are counted from the user's last prompt: %s", (_, spent, rounds) => {
  const q = questOf("s");
  const found = report(inTurn(...spent.map((round) => [q.start(round ? { round } : {})])));

  expect(found.quests.map((quest) => quest.round)).toEqual(rounds);
});
