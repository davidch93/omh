import { describe, expect, test } from "bun:test";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { EDGES } from "./edges";
import type { QuestState, Review } from "./quest";
import { step } from "./step";
import {
  type Edge,
  type Event,
  type Guard,
  type Join,
  type Node,
  NodeSchema,
  type StopFacts,
} from "./types";

interface Input {
  state: QuestState;
  event: Event;
}

const at = (node: Node, overrides: Partial<QuestState> = {}) => questState({ node, ...overrides });
const label = (e: Edge) => `${e.from} ${e.on} → ${e.to}: ${e.note}`;
const taken = ({ state, event }: Input) => step(state, event, configOf()).edge;

const idle = (stop: Partial<StopFacts> = {}): Event => ({ on: "idle", stop: stopFacts(stop) });
const joined = (join: Partial<Join> = {}): Event => ({ on: "joined", join: joinFacts(join) });
const shipped: Event = { on: "shipped", tree: "t1" };
const red = joined({ check: "fail", failure: "f1" });
const green = joined();
const spent = { attempts: { fix: 3, lastFailure: "f0" } };
const refusal: Review = { tree: "t1", verdict: "fix", defects: [] };
const judged = { lastJoin: { tree: "t1", check: "fail", toolCalls: 0 } } as const;

/** In table order: an input that takes the edge, and one that does not. */
const CASES: { edge: string; select: Input; miss: Input }[] = [
  {
    edge: "plan approved → build: you switch to the Conductor = approved",
    select: { state: at("plan"), event: { on: "approved" } },
    miss: { state: at("build"), event: { on: "approved" } },
  },
  {
    edge: "build idle → build: stops with no change after a refused push",
    select: { state: at("build", { reviews: [refusal] }), event: idle({ changed: false }) },
    miss: { state: at("build", { reviews: [refusal] }), event: idle() },
  },
  {
    edge: "build idle → done: stops on the tree it pushed",
    select: { state: at("build", { shippedTree: "t1" }), event: idle() },
    miss: {
      state: at("build", { shippedTree: "t1" }),
      event: idle({ background: { reports: 1, shells: 0 } }),
    },
  },
  {
    edge: "build idle → build: stops on a tree OMH already judged",
    select: { state: at("build", judged), event: idle() },
    miss: {
      state: at("build", judged),
      event: idle({ background: { reports: 1, shells: 0 } }),
    },
  },
  {
    edge: "build idle → verify: stops, tree changed",
    select: { state: at("build"), event: idle() },
    miss: {
      state: at("build"),
      event: idle({ background: { reports: 1, shells: 0 } }),
    },
  },
  {
    edge: "build idle → done: stops, no change",
    select: { state: at("build"), event: idle({ changed: false }) },
    miss: {
      state: at("build"),
      event: idle({ changed: false, goalActive: true }),
    },
  },
  {
    edge: "verify interrupted → build: you interrupt",
    select: { state: at("verify"), event: { on: "interrupted" } },
    miss: { state: at("ready"), event: { on: "interrupted" } },
  },
  {
    edge: "verify joined → ready: green",
    select: { state: at("verify"), event: green },
    miss: { state: at("verify"), event: red },
  },
  {
    edge: "verify joined → build: red, rounds left, progress made",
    select: { state: at("verify"), event: red },
    miss: { state: at("verify", spent), event: red },
  },
  {
    edge: "verify joined → ask: still red",
    select: { state: at("verify", spent), event: red },
    miss: { state: at("verify"), event: red },
  },
  {
    edge: "ready edited → build: edited",
    select: { state: at("ready", { reopened: 2 }), event: { on: "edited" } },
    miss: { state: at("ready", { reopened: 3 }), event: { on: "edited" } },
  },
  {
    edge: "ready shipped → done: shipped",
    select: { state: at("ready"), event: shipped },
    miss: { state: at("build"), event: shipped },
  },
  {
    edge: "ask answered → done: you stop",
    select: { state: at("ask"), event: { on: "answered", answer: "stop" } },
    miss: { state: at("ask"), event: { on: "answered", answer: "continue" } },
  },
  {
    edge: "ask answered → build: you continue",
    select: { state: at("ask"), event: { on: "answered", answer: "continue" } },
    miss: { state: at("ask"), event: { on: "answered", answer: "stop" } },
  },
];

describe("EDGES", () => {
  test("every edge has a case, in table order", () => {
    expect(CASES.map((c) => c.edge)).toEqual(EDGES.map(label));
  });

  // `step` records the question an edge into `ask` asks, so the answer can tell which it was.
  test("every edge into ask asks one question", () => {
    const into = EDGES.filter((e) => e.to === "ask");
    const asks = into.map((e) => (e.effects ?? []).filter((x) => x.kind === "ask").length);
    expect(asks).toEqual(into.map(() => 1));
  });

  // A quest leaves `verify` only on the result of a run, so an edge into it without one would strand
  // the quest there, and a run started anywhere else would end with nothing to move.
  test("the edges into verify, and no others, run the check", () => {
    const runs = EDGES.filter((e) => e.effects?.some((effect) => effect.kind === "verify"));
    expect(runs.map(label)).toEqual(EDGES.filter((e) => e.to === "verify").map(label));
    expect(runs).not.toBeEmpty();
  });

  test.each(CASES.map((c, index) => ({ ...c, index })))("$edge", ({ select, miss, index }) => {
    expect(taken(select)).toBe(EDGES[index]);
    expect(taken(miss)).not.toBe(EDGES[index]);
  });
});

/** `from`, and every node the edges lead on to from it. */
function reached(edges: readonly Edge[], from: Node): Set<Node> {
  const seen = new Set([from]);
  // A set also visits what is added to it meanwhile.
  for (const node of seen) {
    for (const edge of edges) if (edge.from === node) seen.add(edge.to);
  }
  return seen;
}

test("while the Conductor's own run of the check goes on, only a stop on the tree it pushed moves the quest", () => {
  const stops = (state: Partial<QuestState>, stop: Partial<StopFacts> = {}) =>
    taken({ state: at("build", state), event: idle({ checking: true, ...stop }) })?.to;

  expect(stops({})).toBeUndefined();
  expect(stops({}, { changed: false })).toBeUndefined();
  expect(stops({ shippedTree: "t1" })).toBe("done");
  expect(stops({ shippedTree: "t2" }, { changed: false })).toBeUndefined();
});

test("after a refused push, a stop with no change ends no quest that has a review left", () => {
  const stops = (review: Partial<Review>, state: Partial<QuestState> = {}, options = {}) =>
    step(
      at("build", { reviews: [{ ...refusal, ...review }], ...state }),
      idle({ changed: false }),
      configOf(options)
    ).edge?.to;
  // A stop that waits for a Scout is no wait on the user, which is what the report reads in the edge.
  const waiting = idle({ changed: false, background: { reports: 1, shells: 0 } });
  expect(taken({ state: at("build", { reviews: [refusal] }), event: waiting })).toBeUndefined();

  expect(stops({})).toBe("build");
  // Another branch went out first, and the stop is back on it.
  expect(stops({}, { shippedTree: "t1" })).toBe("build");
  expect(stops({ overruled: true })).toBe("done");
  expect(stops({ verdict: "ship" })).toBe("done");
  expect(stops({}, {}, { review: { maxPerQuest: 1 } })).toBe("done");
});

/** The nodes that a quest could never end from. */
const trapped = (edges: readonly Edge[]) =>
  NodeSchema.options.filter((node) => !reached(edges, node).has("done"));

/**
 * The edges that a quest takes with no cap and no user: none declares `bounded`, and none is on an
 * event that only the user raises. An edge from a node to itself counts only with an effect: without
 * one nothing is posted, so the run ends there.
 */
const unattended = (edges: readonly Edge[]) =>
  edges
    .filter((e) => e.bounded === undefined && e.on !== "approved" && e.on !== "answered")
    .filter((e) => e.from !== e.to || (e.effects?.length ?? 0) > 0);

/** The nodes that the edges lead back to. */
const looping = (edges: readonly Edge[]) =>
  NodeSchema.options.filter((node) =>
    edges.some((e) => e.from === node && reached(edges, e.to).has(node))
  );

type Counter = Exclude<NonNullable<Edge["bounded"]>, "user">;

/** Each counter that an edge can name as its bound, with all of it spent. */
const SPENT: Record<Counter, Partial<QuestState>> = {
  fix: { attempts: { fix: Number.MAX_SAFE_INTEGER } },
  reopened: { reopened: Number.MAX_SAFE_INTEGER },
};

/**
 * The edges whose bound holds in name only. `user` is for the one event that takes the user each
 * time, their interrupt. A counter must stop its edge: with all of it spent, the edge's guard
 * refuses the input that takes the edge in its own case. `edges` is in table order, as `CASES` is.
 */
const unbound = (edges: readonly Edge[]) =>
  edges.filter((edge, index) => {
    if (edge.bounded === undefined) return false;
    if (edge.bounded === "user") return edge.on !== "interrupted";
    const input = CASES[index]?.select;
    if (input === undefined) return true;
    const when = edge.when as Guard<Event> | undefined;
    return when?.({ ...input.state, ...SPENT[edge.bounded] }, input.event, configOf()) ?? true;
  });

/**
 * The table with no guard on `ready → build`, under the bound given, if any. With none it is the
 * loop that a real model went round 19 times in 6 minutes, before the edge had its cap (#56).
 */
const reopening = (bounded?: "reopened" | "user") =>
  EDGES.map((e): Edge => {
    if (e.bounded !== "reopened") return e;
    const unguarded = { from: e.from, on: "edited", to: e.to, note: e.note } as const;
    return bounded ? { ...unguarded, bounded } : unguarded;
  });

// Each rule is also run on a table broken on purpose, so that it can't pass by finding nothing.
describe("invariant 5: every loop has a cap and an exit", () => {
  test("no trap: a quest can end from every node", () => {
    const noWayOutOfAsk = EDGES.filter((e) => e.from !== "ask");

    expect(trapped(EDGES)).toEqual([]);
    expect(trapped(noWayOutOfAsk)).toEqual(["ask"]);
  });

  test("no unbounded loop: without the capped edges and the user's, no edge leads back", () => {
    expect(looping(unattended(EDGES))).toEqual([]);
    expect(looping(unattended(reopening()))).toEqual(["build", "verify", "ready"]);
  });

  // The rule above takes each `bounded` at its word, so a bound must be more than a word.
  test("no bound in name only: a counter stops its edge, and only an interrupt names the user", () => {
    const reopen = ["ready edited → build: edited"];

    expect(unbound(EDGES).map(label)).toEqual([]);
    // The counter still counts, and nothing reads it.
    expect(unbound(reopening("reopened")).map(label)).toEqual(reopen);
    // `edited` is no interrupt: OMH raises it at a stop, with no user there.
    expect(unbound(reopening("user")).map(label)).toEqual(reopen);
  });
});
