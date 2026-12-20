import { expect, test } from "bun:test";
import { EDGES } from "../graph/edges";
import type { Edge, Event } from "../graph/types";
import { joinFacts, questState, stopFacts } from "../testing";
import { doneRow, TraceRowSchema, totalsOf, transitionRow } from "./rows";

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

test.each<[string, Event, { tree?: string; failure?: string }]>([
  ["a stop's tree", { on: "idle", stop: stopFacts({ tree: "t1" }) }, { tree: "t1" }],
  ["a green join's tree", { on: "joined", join: joinFacts({ tree: "t2" }) }, { tree: "t2" }],
  [
    "a red join's tree and failure",
    { on: "joined", join: joinFacts({ tree: "t3", check: "fail", failure: "9f2c" }) },
    { tree: "t3", failure: "9f2c" },
  ],
  ["the tree pushed", { on: "shipped", tree: "t4", work: "t5" }, { tree: "t4" }],
  ["nothing more for an interrupt", { on: "interrupted" }, {}],
])("a transition row names its edge, has the totals and carries %s", (_, event, carried) => {
  const edge = EDGES.find(({ on }) => on === event.on) as Edge;
  const { from, on, to, note } = edge;

  expect(transitionRow(WORKED, edge, event, 90_000)).toStrictEqual({
    kind: "transition",
    ts: 90_000,
    session: "s1",
    quest: 1,
    from,
    on,
    to,
    note,
    depth: "standard",
    ...totalsOf(WORKED),
    ...carried,
  });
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
