import { describe, expect, test } from "bun:test";
import type { Config } from "../config";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { EDGES } from "./edges";
import type { QuestState } from "./quest";
import { step } from "./step";
import type { Edge, Event, Join, Node, StopFacts } from "./types";

interface Input {
  state: QuestState;
  event: Event;
  cfg?: Config;
}

const at = (node: Node, overrides: Partial<QuestState> = {}) => questState({ node, ...overrides });
const label = (e: Edge) => `${e.from} ${e.on} → ${e.to}: ${e.note}`;
const taken = ({ state, event, cfg = configOf() }: Input) => step(state, event, cfg).edge;

const idle = (stop: Partial<StopFacts> = {}): Event => ({ on: "idle", stop: stopFacts(stop) });
const joined = (join: Partial<Join> = {}): Event => ({ on: "joined", join: joinFacts(join) });
const shipped: Event = { on: "shipped", tree: "t1" };
const red = joined({ check: "fail", failure: "f1" });
const green = joined();
const spent = { attempts: { fix: 3, diagnosed: false, lastFailure: "f0" } };
const judged = {
  lastJoin: { tree: "t1", check: "fail", critic: "skipped", toolCalls: 0 },
} as const;
const plan = (done: boolean) => ({
  plan: {
    file: "/home/me/.opencode/plan/fix-login.md",
    inTree: false,
    steps: [{ text: "Fix it", done }],
    approved: true,
    stops: 0,
  },
});
const escalate = configOf({ flags: { escalate: true } });
const budgetOff = configOf({ flags: { budget: false } });

/** In table order: an input that takes the edge, and one that does not. */
const CASES: { edge: string; select: Input; miss: Input }[] = [
  {
    edge: "plan approved → build: you switch to the Conductor = approved",
    select: { state: at("plan"), event: { on: "approved" } },
    miss: { state: at("build"), event: { on: "approved" } },
  },
  {
    edge: "build budget → ask: budget spent",
    select: { state: at("build"), event: { on: "budget" } },
    miss: { state: at("build"), event: { on: "budget" }, cfg: budgetOff },
  },
  {
    edge: "build idle → done: stops on the tree it pushed",
    select: { state: at("build", { shippedTree: "t1" }), event: idle() },
    miss: { state: at("build", { shippedTree: "t1", ...plan(false) }), event: idle() },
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
    edge: "verify budget → ask: budget spent",
    select: { state: at("verify"), event: { on: "budget" } },
    miss: { state: at("verify"), event: { on: "budget" }, cfg: budgetOff },
  },
  {
    edge: "verify interrupted → build: you interrupt",
    select: { state: at("verify"), event: { on: "interrupted" } },
    miss: { state: at("ready"), event: { on: "interrupted" } },
  },
  {
    edge: "verify joined → build: green, plan steps left",
    select: { state: at("verify", plan(false)), event: green },
    miss: { state: at("verify", plan(true)), event: green },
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
    edge: "verify joined → diagnose: rounds spent or no progress",
    select: { state: at("verify", spent), event: red, cfg: escalate },
    miss: { state: at("verify", spent), event: red },
  },
  {
    edge: "verify joined → ask: still red",
    select: {
      state: at("verify", { attempts: { ...spent.attempts, diagnosed: true } }),
      event: red,
      cfg: escalate,
    },
    miss: { state: at("verify", spent), event: green },
  },
  {
    edge: "diagnose budget → ask: budget spent",
    select: { state: at("diagnose"), event: { on: "budget" } },
    miss: { state: at("diagnose"), event: { on: "budget" }, cfg: budgetOff },
  },
  {
    edge: "diagnose interrupted → build: you interrupt",
    select: { state: at("diagnose"), event: { on: "interrupted" } },
    miss: { state: at("ask"), event: { on: "interrupted" } },
  },
  {
    edge: "diagnose joined → ask: diagnosis failed",
    select: {
      state: at("diagnose"),
      event: joined({ critic: "error" }),
    },
    miss: { state: at("diagnose"), event: joined({ critic: "ship" }) },
  },
  {
    edge: "diagnose joined → build: one more fix",
    select: { state: at("diagnose"), event: joined({ critic: "ship" }) },
    miss: { state: at("diagnose"), event: joined({ critic: "error" }) },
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

  test.each(CASES.map((c, index) => ({ ...c, index })))("$edge", ({ select, miss, index }) => {
    expect(taken(select)).toBe(EDGES[index]);
    expect(taken(miss)).not.toBe(EDGES[index]);
  });
});
