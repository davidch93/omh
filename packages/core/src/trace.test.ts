import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "./proc";
import { questState, tempDir } from "./testing";
import {
  createTrace,
  doneRow,
  TRACE_LIMITS,
  type TraceEntry,
  type TraceRow,
  TraceRowSchema,
} from "./trace";

const at = { ts: 1_000, session: "s1", quest: 1 } as const;

/** One entry of each kind and variant, so a round trip that drops a field fails. */
const ENTRIES: TraceEntry[] = [
  { kind: "start", ...at, ts: 500, node: "build", tree: "t0" },
  { kind: "prompt", ...at, node: "ready" },
  { kind: "request", ...at, input: 1_200, cache_read: 30_000, output: 450, usd: 0.02 },
  { kind: "request", ...at, helper: "h1", input: 900, cache_read: 0, output: 80, usd: 0 },
  {
    kind: "transition",
    ...at,
    from: "build",
    on: "idle",
    to: "verify",
    note: "stops, tree changed",
    depth: "standard",
    tree: "t1",
    tokens: 12_000,
    usd: 0.02,
    tool_calls: 9,
    edit_calls: 2,
    tool_ms: 4_200,
    steps: 6,
  },
  {
    kind: "transition",
    ...at,
    ts: 2_000,
    from: "verify",
    on: "joined",
    to: "build",
    note: "red, rounds left, progress made",
    depth: "standard",
    tree: "t1",
    failure: "9f2c",
    tokens: 15_000,
    usd: 0.03,
    tool_calls: 9,
    edit_calls: 2,
    tool_ms: 4_200,
    steps: 6,
  },
  {
    kind: "receipt",
    ...at,
    command: "bun run check",
    exit: 0,
    tree: "t1",
    by: "agent",
    ms: 812.5,
    counted: true,
  },
  {
    kind: "receipt",
    ...at,
    command: "bun run check | tail -40",
    exit: 0,
    tree: "t1",
    by: "agent",
    ms: 790,
    counted: false,
    reason: "form",
  },
  {
    kind: "receipt",
    ...at,
    command: "bun run check",
    exit: null,
    tree: "t1",
    by: "agent",
    ms: 120_000,
    counted: false,
    reason: "no-exit",
  },
  {
    kind: "ship",
    ...at,
    command: "git push",
    tree: "t2",
    verdict: "refused",
    rule: "no-receipt",
    reason: "no passing check on t2",
  },
  { kind: "ship", ...at, command: "git push", verdict: "refused", reason: "git failed" },
  {
    kind: "review",
    ...at,
    mode: "review",
    verdict: "fix",
    blocking: 1,
    minor: 2,
    ms: 45_000,
    tree: "t1",
    from: "t0",
    model: "critic-model",
  },
  {
    kind: "review",
    ...at,
    mode: "diagnose",
    verdict: "error",
    blocking: 0,
    minor: 0,
    ms: 9,
    tree: "t1",
  },
  { kind: "budget", ...at, level: "warn", tokens: 1_600_000, usd: 16 },
  { kind: "fault", ...at, node: "build", during: "facts", reason: "git write-tree: timed out" },
  { kind: "fault", ...at, node: "verify", during: "verify", reason: "check runner threw" },
  {
    kind: "done",
    ...at,
    outcome: "shipped",
    depth: "standard",
    wall_ms: 300_000,
    tokens: 90_000,
    usd: 0.4,
    tool_calls: 55,
    edit_calls: 4,
    tool_ms: 42_000,
    steps: 30,
    first_edit_ms: 60_000,
    detail: "closed by a stop on the tree it pushed",
  },
  {
    kind: "done",
    ...at,
    outcome: "no-change",
    depth: "direct",
    wall_ms: 5_000,
    tokens: 800,
    usd: 0,
    tool_calls: 0,
    edit_calls: 0,
    tool_ms: 0,
    steps: 1,
  },
];

const versioned = (entry: TraceEntry) => ({ v: 1, ...entry }) as TraceRow;
/** The first entry of `kind`, so a fixture added above it changes nothing here. */
const first = <K extends TraceEntry["kind"]>(kind: K) =>
  ENTRIES.find((e) => e.kind === kind) as Extract<TraceEntry, { kind: K }>;
/** A receipt that counted, as a row. */
const RECEIPT = versioned(first("receipt"));
const fileOf = (dir: string) => join(dir, "events.jsonl");
const linesOf = async (dir: string) => (await readFile(fileOf(dir), "utf8")).split("\n");
const bytesOf = (text: string) => Buffer.byteLength(text);
const omit = <T extends object>(value: T, key: keyof T) =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
/** The bytes `text` takes in a JSON line, quotes left out. */
const jsonBytes = (text: string) => bytesOf(JSON.stringify(text)) - 2;

async function rowsOf(dir: string): Promise<TraceRow[]> {
  const read = await createTrace(dir).read();
  if (read.kind !== "ok") throw new Error(read.reason);
  expect(read.skipped).toBe(0);
  return read.rows;
}

test("every row kind reads back as written, with the version added", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);

  for (const entry of ENTRIES) expect(await trace.append(entry)).toEqual({ kind: "ok" });

  expect(await trace.read()).toEqual({ kind: "ok", rows: ENTRIES.map(versioned), skipped: 0 });
});

test("a line is one JSON object, with the shared fields first and detail last", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  for (const entry of ENTRIES) await trace.append(entry);

  expect(await readFile(fileOf(dir.path), "utf8")).toMatchInlineSnapshot(`
    "{"v":1,"kind":"start","ts":500,"session":"s1","quest":1,"node":"build","tree":"t0"}
    {"v":1,"kind":"prompt","ts":1000,"session":"s1","quest":1,"node":"ready"}
    {"v":1,"kind":"request","ts":1000,"session":"s1","quest":1,"input":1200,"cache_read":30000,"output":450,"usd":0.02}
    {"v":1,"kind":"request","ts":1000,"session":"s1","quest":1,"helper":"h1","input":900,"cache_read":0,"output":80,"usd":0}
    {"v":1,"kind":"transition","ts":1000,"session":"s1","quest":1,"from":"build","on":"idle","to":"verify","note":"stops, tree changed","depth":"standard","tree":"t1","tokens":12000,"usd":0.02,"tool_calls":9,"edit_calls":2,"tool_ms":4200,"steps":6}
    {"v":1,"kind":"transition","ts":2000,"session":"s1","quest":1,"from":"verify","on":"joined","to":"build","note":"red, rounds left, progress made","depth":"standard","tree":"t1","failure":"9f2c","tokens":15000,"usd":0.03,"tool_calls":9,"edit_calls":2,"tool_ms":4200,"steps":6}
    {"v":1,"kind":"receipt","ts":1000,"session":"s1","quest":1,"command":"bun run check","exit":0,"tree":"t1","by":"agent","ms":812.5,"counted":true}
    {"v":1,"kind":"receipt","ts":1000,"session":"s1","quest":1,"command":"bun run check | tail -40","exit":0,"tree":"t1","by":"agent","ms":790,"counted":false,"reason":"form"}
    {"v":1,"kind":"receipt","ts":1000,"session":"s1","quest":1,"command":"bun run check","exit":null,"tree":"t1","by":"agent","ms":120000,"counted":false,"reason":"no-exit"}
    {"v":1,"kind":"ship","ts":1000,"session":"s1","quest":1,"command":"git push","tree":"t2","verdict":"refused","rule":"no-receipt","reason":"no passing check on t2"}
    {"v":1,"kind":"ship","ts":1000,"session":"s1","quest":1,"command":"git push","verdict":"refused","reason":"git failed"}
    {"v":1,"kind":"review","ts":1000,"session":"s1","quest":1,"mode":"review","verdict":"fix","blocking":1,"minor":2,"ms":45000,"tree":"t1","from":"t0","model":"critic-model"}
    {"v":1,"kind":"review","ts":1000,"session":"s1","quest":1,"mode":"diagnose","verdict":"error","blocking":0,"minor":0,"ms":9,"tree":"t1"}
    {"v":1,"kind":"budget","ts":1000,"session":"s1","quest":1,"level":"warn","tokens":1600000,"usd":16}
    {"v":1,"kind":"fault","ts":1000,"session":"s1","quest":1,"node":"build","during":"facts","reason":"git write-tree: timed out"}
    {"v":1,"kind":"fault","ts":1000,"session":"s1","quest":1,"node":"verify","during":"verify","reason":"check runner threw"}
    {"v":1,"kind":"done","ts":1000,"session":"s1","quest":1,"outcome":"shipped","depth":"standard","wall_ms":300000,"tokens":90000,"usd":0.4,"tool_calls":55,"edit_calls":4,"tool_ms":42000,"steps":30,"first_edit_ms":60000,"detail":"closed by a stop on the tree it pushed"}
    {"v":1,"kind":"done","ts":1000,"session":"s1","quest":1,"outcome":"no-change","depth":"direct","wall_ms":5000,"tokens":800,"usd":0,"tool_calls":0,"edit_calls":0,"tool_ms":0,"steps":1}
    "
  `);
});

test.each([
  ["a receipt that gave none, with no reason", { ...RECEIPT, counted: false }],
  ["a receipt reason that is not one of the two", { ...RECEIPT, counted: false, reason: "piped" }],
  ["a ship verdict that is not one of the four", { ...first("ship"), v: 1, verdict: "blocked" }],
  ["a node the graph does not have", { ...first("transition"), v: 1, to: "review" }],
  ["a kind the trace does not have", { ...RECEIPT, kind: "note" }],
  ["another version", { ...RECEIPT, v: 2 }],
  ["a negative duration", { ...RECEIPT, ms: -1 }],
  ["a quest that is not a whole number", { ...RECEIPT, quest: 1.5 }],
  ["no session", { ...RECEIPT, session: "" }],
  ["a start at a node no quest starts at", { ...first("start"), v: 1, node: "verify" }],
  ["a fault during something that is no effect", { ...first("fault"), v: 1, during: "edit" }],
  ["a fault with no reason", { ...first("fault"), v: 1, reason: "" }],
  ["a transition without the quest's totals", omit({ ...first("transition"), v: 1 }, "tool_ms")],
])("the schema refuses %s", (_, row) => {
  expect(TraceRowSchema.safeParse(row).success).toBe(false);
});

test("an entry that breaks the schema is a failure that names the field, and writes nothing", async () => {
  await using dir = await tempDir();
  const broken = { ...first("budget"), usd: Number.NaN };

  // A rejection here would let a push past the ship guard, which writes before it refuses.
  expect(await createTrace(dir.path).append(broken)).toEqual({
    kind: "failed",
    reason: expect.stringMatching(/^a budget row breaks the schema: usd: /),
  });

  expect(await rowsOf(dir.path)).toEqual([]);
});

test("a detail past 1 KB is cut between code points, and marked", async () => {
  await using dir = await tempDir();
  const detail = "🦉".repeat(1_000);

  await createTrace(dir.path).append({ ...RECEIPT, detail });

  const [row] = await rowsOf(dir.path);
  const kept = row?.detail ?? "";
  expect(kept.endsWith("…")).toBe(true);
  expect(kept.isWellFormed()).toBe(true);
  expect(detail.startsWith(kept.slice(0, -1))).toBe(true);
  expect(jsonBytes(kept)).toBeLessThanOrEqual(TRACE_LIMITS.detailBytes);
  expect(jsonBytes(kept)).toBeGreaterThan(TRACE_LIMITS.detailBytes - jsonBytes("🦉"));
});

test("a cut counts the bytes JSON writes, escapes included", async () => {
  await using dir = await tempDir();

  await createTrace(dir.path).append({ ...RECEIPT, detail: "\n".repeat(1_000) });

  // Each newline takes 2 bytes as `\n`, and the mark 3: 510 × 2 + 3 = 1,023.
  expect((await rowsOf(dir.path))[0]?.detail).toBe(`${"\n".repeat(510)}…`);
});

test("a line of exactly 4 KB is kept whole, and one byte more is cut", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  const ship = { kind: "ship", ...at, verdict: "refused" } as const;
  const room =
    TRACE_LIMITS.rowBytes - bytesOf(`${JSON.stringify({ v: 1, ...ship, command: "" })}\n`);
  const command = "x".repeat(room);

  await trace.append({ ...ship, command });
  await trace.append({ ...ship, command: `${command}y` });

  const [whole, cutShort] = await linesOf(dir.path);
  expect(bytesOf(`${whole}\n`)).toBe(TRACE_LIMITS.rowBytes);
  expect(bytesOf(`${cutShort}\n`)).toBeLessThanOrEqual(TRACE_LIMITS.rowBytes);
  const [first, second] = await rowsOf(dir.path);
  expect(first).toMatchObject({ command });
  expect(second).toMatchObject({ command: `${"x".repeat(room - 3)}…` });
});

test("past 4 KB, the detail is cut first, then a ship's reason, then its command", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  const command = `gh pr create --body "${"c".repeat(3_000)}"`;
  const ship = { kind: "ship", ...at, verdict: "refused", command } as const;

  await trace.append({ ...ship, reason: "r".repeat(2_000), detail: "d".repeat(1_000) });
  await trace.append({ ...ship, reason: "r".repeat(5_000) });
  await trace.append({ ...ship, command: command.repeat(2) });

  for (const line of (await linesOf(dir.path)).slice(0, -1)) {
    expect(bytesOf(`${line}\n`)).toBeLessThanOrEqual(TRACE_LIMITS.rowBytes);
  }
  const [detailGone, reasonCut, commandCut] = await rowsOf(dir.path);
  expect(detailGone).toMatchObject({ detail: "…", command });
  expect(detailGone).toMatchObject({ reason: expect.stringMatching(/^r{900,1100}…$/) });
  expect(reasonCut).toMatchObject({ command, reason: expect.stringMatching(/^r+…$/) });
  expect(commandCut).toMatchObject({ command: expect.stringMatching(/^gh pr create .+…$/) });
});

test("past 4 KB, a fault's reason is cut after its detail", async () => {
  await using dir = await tempDir();
  const fault = { ...first("fault"), reason: "r".repeat(5_000), detail: "d".repeat(1_000) };

  await createTrace(dir.path).append(fault);

  const [line] = await linesOf(dir.path);
  expect(bytesOf(`${line}\n`)).toBeLessThanOrEqual(TRACE_LIMITS.rowBytes);
  expect((await rowsOf(dir.path))[0]).toMatchObject({
    detail: "…",
    reason: expect.stringMatching(/^r+…$/),
  });
});

test("a row that passes 4 KB with its text cut is a failure, and nothing is written", async () => {
  await using dir = await tempDir();

  const written = await createTrace(dir.path).append({ ...RECEIPT, session: "s".repeat(5_000) });

  expect(written).toMatchObject({ kind: "failed", reason: expect.stringContaining("4096") });
  expect(await rowsOf(dir.path)).toEqual([]);
});

test("two processes appending 1,000 rows each at once give 2,000 whole lines", async () => {
  await using dir = await tempDir();
  const writer = (session: string) => `
    const { createTrace } = await import(${JSON.stringify(join(import.meta.dir, "trace.ts"))});
    const trace = createTrace(${JSON.stringify(dir.path)});
    for (let quest = 1; quest <= 1000; quest++) {
      const written = await trace.append({
        kind: "ship", ts: quest, session: "${session}", quest, verdict: "refused",
        command: "git push", reason: "${session}".repeat(5000),
      });
      if (written.kind !== "ok") throw new Error(written.reason);
    }
  `;
  const spawn = (session: string) =>
    run([process.execPath, "-e", writer(session)], { cwd: dir.path, timeoutMs: 60_000 });

  const children = await Promise.all([spawn("a"), spawn("b")]);

  for (const child of children) expect(child).toMatchObject({ exitCode: 0, stderr: "" });
  const lines = (await linesOf(dir.path)).slice(0, -1);
  expect(lines).toHaveLength(2_000);
  for (const line of lines) expect(bytesOf(`${line}\n`)).toBeLessThanOrEqual(TRACE_LIMITS.rowBytes);
  const rows = await rowsOf(dir.path);
  const quests = (session: string) => rows.filter((r) => r.session === session).map((r) => r.quest);
  const all = Array.from({ length: 1_000 }, (_, i) => i + 1);
  expect(quests("a")).toEqual(all);
  expect(quests("b")).toEqual(all);
});

test("read keeps the rows of a session, a quest or a time, in file order", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  const budget = (session: string, quest: number, ts: number): TraceEntry => ({
    kind: "budget",
    ts,
    session,
    quest,
    level: "warn",
    tokens: ts,
    usd: 1,
  });
  const entries = [
    budget("s1", 1, 10),
    budget("s2", 1, 20),
    budget("s1", 2, 30),
    budget("s1", 1, 40),
  ];
  for (const entry of entries) await trace.append(entry);
  const tokens = async (filter: Parameters<typeof trace.read>[0]) => {
    const read = await trace.read(filter);
    return read.kind === "ok" ? read.rows.map((r) => (r.kind === "budget" ? r.tokens : 0)) : [];
  };

  expect(await tokens({})).toEqual([10, 20, 30, 40]);
  expect(await tokens({ session: "s1" })).toEqual([10, 30, 40]);
  expect(await tokens({ session: "s1", quest: 1 })).toEqual([10, 40]);
  expect(await tokens({ since: 30 })).toEqual([30, 40]);
  expect(await tokens({ session: "s1", quest: 1, since: 11 })).toEqual([40]);
});

test("read skips each line that is no row and counts it, whatever the filter", async () => {
  await using dir = await tempDir();
  const row = (session: string) => JSON.stringify({ ...RECEIPT, session });
  const lines = [
    row("s1"),
    "not json",
    row("s1").slice(0, 40),
    JSON.stringify({ ...RECEIPT, v: 2 }),
    JSON.stringify({ ...RECEIPT, kind: "note" }),
    "",
    row("s2"),
  ];
  await writeFile(fileOf(dir.path), `${lines.join("\n")}\n`);

  const read = await createTrace(dir.path).read({ session: "s1" });

  expect(read).toEqual({ kind: "ok", rows: [RECEIPT], skipped: 5 });
});

test("a last line with no newline is still being written: neither a row nor skipped", async () => {
  await using dir = await tempDir();
  const line = JSON.stringify(RECEIPT);
  await writeFile(fileOf(dir.path), `${line}\n${line}`);

  expect(await createTrace(dir.path).read()).toEqual({ kind: "ok", rows: [RECEIPT], skipped: 0 });
});

test("a row appended after a write a crash cut short still reads back, and the cut one is skipped", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  const line = JSON.stringify(RECEIPT);
  const ship = versioned(first("ship"));
  await writeFile(fileOf(dir.path), `${line}\n${line.slice(0, 60)}`);

  await trace.append(ship);

  expect(await trace.read()).toEqual({ kind: "ok", rows: [RECEIPT, ship], skipped: 1 });
  expect(await trace.read({ session: "s2" })).toEqual({ kind: "ok", rows: [], skipped: 1 });
});

test("rows read back whole across chunks, a character split between two included", async () => {
  await using dir = await tempDir();
  const trace = createTrace(dir.path);
  // 300 rows of about 900 bytes pass several 64 KB chunks at odd offsets inside an owl.
  const entries = Array.from({ length: 300 }, (_, i) => ({
    ...RECEIPT,
    quest: i + 1,
    detail: `${"x".repeat(i % 7)}${"🦉".repeat(220)}`,
  }));
  for (const entry of entries) await trace.append(entry);

  expect(await rowsOf(dir.path)).toEqual(entries);
});

test("with no file yet, read gives no rows and the first append creates the directory", async () => {
  await using dir = await tempDir();
  const trace = createTrace(join(dir.path, "omh", "nested"));

  expect(await trace.read()).toEqual({ kind: "ok", rows: [], skipped: 0 });
  expect(await trace.append(RECEIPT)).toEqual({ kind: "ok" });
  expect(await trace.read()).toEqual({ kind: "ok", rows: [RECEIPT], skipped: 0 });
});

test("a write or a read that fails is a value, not a throw", async () => {
  await using dir = await tempDir();
  const notADir = join(dir.path, "file");
  await writeFile(notADir, "");
  const trace = createTrace(notADir);

  expect(await trace.append(RECEIPT)).toMatchObject({ kind: "failed", reason: expect.any(String) });
  expect(await trace.read()).toMatchObject({ kind: "failed", reason: expect.any(String) });

  await mkdir(fileOf(dir.path));
  expect(await createTrace(dir.path).read()).toMatchObject({ kind: "failed" });
});

/** Started at 1 s, with a first edit and two runs' tool time. */
const WORKED = questState({
  depth: "standard",
  budget: { ...questState().budget, tokens: 52_000, usd: 0.4 },
  stats: {
    startedAt: 1_000,
    toolCalls: 12,
    editCalls: 3,
    firstEditAt: 4_000,
    toolMs: 9_500,
    steps: 10,
    readyAt: 61_000,
  },
});

test("a done row carries the totals and the first edit", () => {
  expect(doneRow(WORKED, "shipped", 90_000)).toEqual({
    kind: "done",
    ts: 90_000,
    session: "s1",
    quest: 1,
    outcome: "shipped",
    depth: "standard",
    wall_ms: 89_000,
    tokens: 52_000,
    usd: 0.4,
    tool_calls: 12,
    edit_calls: 3,
    tool_ms: 9_500,
    steps: 10,
    first_edit_ms: 3_000,
  });
});

test("a quest closed at ready ends its wall time at its move into ready", () => {
  expect(doneRow(WORKED, "ready", 7_200_000)).toMatchObject({ ts: 7_200_000, wall_ms: 60_000 });
  expect(doneRow(WORKED, "replanned", 7_200_000)).toMatchObject({ wall_ms: 7_199_000 });
});

test("a done row leaves out what the quest never had, instead of a 0", () => {
  const row = doneRow(questState(), "no-change", 5);

  expect(row).not.toContainKey("first_edit_ms");
  expect(TraceRowSchema.safeParse({ ...row, v: 1 }).success).toBe(true);
});
