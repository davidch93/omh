import { expect, test } from "bun:test";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { QuestState } from "../graph/quest";
import { openBits, questState, tempDir } from "../testing";
import { createStore, RUN_RETENTION_MS } from "./store";

const runsOf = (dir: string) => join(dir, "runs");
const listRuns = async (dir: string) => (await readdir(runsOf(dir))).sort();

/** A state that uses every kind of field, so a round trip that drops one fails. */
const STATE = questState({
  node: "ready",
  readyTree: "t1",
  followUps: ['Keep "quotes", `ticks` and\nnewlines', { question: "Rename it?", answer: "No" }],
  held: { ask: "Push it", followUps: ["To main"], tree: "t1", at: 9 },
  receipts: [
    { command: "bun run check", exit: 0, tree: "t1", tail: "ok\n", ms: 1.5, at: 9, by: "agent" },
  ],
  budget: {
    tokens: 10,
    usd: 0.01,
    seen: { s1: { input: 8, cacheRead: 100, output: 2, usd: 0.01 } },
  },
});

const without = (value: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

async function writeRun(dir: string, name: string, text: string): Promise<void> {
  await mkdir(runsOf(dir), { recursive: true });
  await writeFile(join(runsOf(dir), name), text);
}

test("a session with no file loads as nothing", async () => {
  await using dir = await tempDir();

  expect(await createStore(dir.path).load("s1")).toBeUndefined();
});

test("save then load gives an equal state, from a fresh store too", async () => {
  await using dir = await tempDir();
  await createStore(dir.path).save(STATE);

  expect(await createStore(dir.path).load("s1")).toEqual(STATE);
});

test("a save replaces the session's file and leaves no temp file behind", async () => {
  await using dir = await tempDir();
  const store = createStore(dir.path);

  await store.save(STATE);
  await store.save({ ...STATE, node: "done", outcome: "shipped" });

  expect(await store.load("s1")).toMatchObject({ node: "done", outcome: "shipped" });
  expect(await listRuns(dir.path)).toEqual(["s1.json"]);
});

test("only the user can read what a save writes", async () => {
  await using dir = await tempDir();
  const omh = join(dir.path, "omh");

  await createStore(omh).save(STATE);

  const made = [omh, runsOf(omh), join(runsOf(omh), "s1.json")];
  expect(await Promise.all(made.map(openBits))).toEqual([0, 0, 0]);
});

test("each session has its own file", async () => {
  await using dir = await tempDir();
  const store = createStore(dir.path);

  await store.save(STATE);
  await store.save({ ...STATE, session: "s2", ask: "Another task" });

  expect(await store.load("s1")).toEqual(STATE);
  expect(await store.load("s2")).toMatchObject({ session: "s2", ask: "Another task" });
});

test("a crash between the write and the rename leaves the previous file intact", async () => {
  await using dir = await tempDir();
  await createStore(dir.path).save(STATE);
  const crashing = createStore(dir.path, {
    rename: async () => {
      throw new Error("crashed before the rename");
    },
  });

  await expect(crashing.save({ ...STATE, node: "done" })).rejects.toThrow("crashed");

  expect(await createStore(dir.path).load("s1")).toEqual(STATE);
  expect(await listRuns(dir.path)).toEqual(["s1.json"]);
});

test("a file from another version is set aside as .v<N>.bak, and the session starts afresh", async () => {
  await using dir = await tempDir();
  const store = createStore(dir.path);
  const future = JSON.stringify({ ...STATE, v: 2, renamed: true });
  await writeRun(dir.path, "s1.json", future);

  expect(await store.load("s1")).toBeUndefined();
  expect(await listRuns(dir.path)).toEqual(["s1.v2.bak"]);
  expect(await readFile(join(runsOf(dir.path), "s1.v2.bak"), "utf8")).toBe(future);

  await store.save(STATE);
  expect(await store.load("s1")).toEqual(STATE);
});

test.each([
  ["JSON cut short", '{"v":1,"session":"s1","que'],
  ["a state that breaks the schema", JSON.stringify({ ...STATE, node: "review" })],
  ["no version", JSON.stringify({ session: "s1" })],
])("%s is set aside as .invalid.bak, and load does not throw", async (_, text) => {
  await using dir = await tempDir();
  await writeRun(dir.path, "s1.json", text);

  expect(await createStore(dir.path).load("s1")).toBeUndefined();
  expect(await listRuns(dir.path)).toEqual(["s1.invalid.bak"]);
});

test("a file that cannot be read is set aside too, so no save overwrites it", async () => {
  await using dir = await tempDir();
  await mkdir(join(runsOf(dir.path), "s1.json"), { recursive: true });
  const store = createStore(dir.path);

  expect(await store.load("s1")).toBeUndefined();
  expect(await listRuns(dir.path)).toEqual(["s1.invalid.bak"]);

  await store.save(STATE);
  expect(await store.load("s1")).toEqual(STATE);
});

test("save refuses a state that breaks the schema, and keeps the previous file", async () => {
  await using dir = await tempDir();
  const store = createStore(dir.path);
  await store.save(STATE);
  const broken = { ...STATE, attempts: { fix: -1 } } satisfies QuestState;

  await expect(store.save(broken)).rejects.toThrow();

  expect(await store.load("s1")).toEqual(STATE);
});

test("a state that v0.1.7 saved loads, without the fields that went since", async () => {
  await using dir = await tempDir();
  const lastJoin = { tree: "t1", check: "fail", toolCalls: 4 } as const;
  const state = { ...STATE, lastJoin, attempts: { fix: 1, lastFailure: "f1" } };
  const saved = {
    ...state,
    lastJoin: { ...lastJoin, critic: "skipped" },
    attempts: { ...state.attempts, diagnosed: false },
    guardFlags: [],
    forceReview: false,
    nudged: false,
  };
  await writeRun(dir.path, "s1.json", JSON.stringify(saved));

  expect(await createStore(dir.path).load("s1")).toEqual(state);
});

test("a state that v0.3.0 saved with a prompt held loads, with nothing after that prompt", async () => {
  await using dir = await tempDir();
  const state = { ...STATE, followUps: ["Use tabs"] };
  const held = { ask: "Push it", tree: "t1", at: 9 };
  await writeRun(dir.path, "s1.json", JSON.stringify({ ...state, held }));

  const loaded = await createStore(dir.path).load("s1");

  expect(loaded).toEqual({ ...state, held: { ...held, followUps: [] } });
});

test.each(["build", "ready"])(
  "a run file that v0.2.0 wrote for a quest at %s loads, without the fields that went since",
  async (node) => {
    await using dir = await tempDir();
    const text = await readFile(join(import.meta.dir, "fixture", `v0.2.0-${node}.json`), "utf8");
    await writeRun(dir.path, "s1.json", text);
    const saved = JSON.parse(text);
    const went = { depth: "direct", found: [], budget: { ms: 0, warned: false, extended: 0 } };
    expect(saved).toMatchObject({ node, ...went });

    const state = await createStore(dir.path).load("s1");

    expect<unknown>(state).toEqual({
      ...without(saved, "depth", "found"),
      budget: without(saved.budget, "ms", "warned", "extended"),
      earlierAsks: [],
      earlierReviews: [],
    });
    expect(await listRuns(dir.path)).toEqual(["s1.json"]);
  }
);

test("a session id cannot name a path outside runs/", async () => {
  await using dir = await tempDir();
  const store = createStore(dir.path);
  const state = { ...STATE, session: "../../escaped" };

  await store.save(state);

  expect(await store.load("../../escaped")).toEqual(state);
  expect(await readdir(dir.path)).toEqual(["runs"]);
  expect(await listRuns(dir.path)).toEqual(["..%2F..%2Fescaped.json"]);
});

test("prune removes what nothing wrote for 30 days, and keeps the rest", async () => {
  await using dir = await tempDir();
  const now = Date.parse("2026-12-14T00:00:00Z");
  const DAY = 24 * 60 * 60 * 1_000;
  const files = {
    "old.json": now - 31 * DAY,
    "old.v2.bak": now - 31 * DAY,
    "old.invalid.bak": now - RUN_RETENTION_MS,
    "old.json.1f2e.tmp": now - 31 * DAY,
    "recent.json": now - 29 * DAY,
    "notes.txt": now - 31 * DAY,
  };
  for (const [name, mtime] of Object.entries(files)) {
    await writeRun(dir.path, name, "{}");
    await utimes(join(runsOf(dir.path), name), mtime / 1_000, mtime / 1_000);
  }

  await createStore(dir.path).prune(now);

  expect(await listRuns(dir.path)).toEqual(["notes.txt", "recent.json"]);
});

test("prune with no runs/ yet does nothing, and creates nothing", async () => {
  await using dir = await tempDir();

  await createStore(dir.path).prune(Date.now());

  expect(await readdir(dir.path)).toEqual([]);
});
