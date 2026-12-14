import { describe, expect, test } from "bun:test";
import type { Config } from "../config";
import { configOf, joinFacts, questState, stopFacts } from "../testing";
import { EDGES } from "./edges";
import type { QuestState } from "./quest";
import { step } from "./step";
import type { Edge, Event, Facts, Node } from "./types";

interface Input {
  state: QuestState;
  on: Event;
  facts?: Facts;
  cfg?: Config;
}

const at = (node: Node, overrides: Partial<QuestState> = {}) => questState({ node, ...overrides });
const label = (e: Edge) => `${e.from} ${e.on} → ${e.to}: ${e.note}`;
const taken = ({ state, on, facts = {}, cfg = configOf() }: Input) =>
  step(state, on, facts, cfg).edge;

const red = { join: joinFacts({ check: "fail", failure: "f1" }) };
const green = { join: joinFacts() };
const spent = { attempts: { fix: 3, diagnosed: false, lastFailure: "f0" } };
const plan = (done: boolean) => ({
  plan: {
    file: "/home/me/.opencode/plan/fix-login.md",
    inTree: false,
    steps: [{ text: "Fix it", done }],
    approved: true,
    stops: 0,
  },
});
const flagOff = (flag: keyof Config["flags"]) => configOf({ flags: { [flag]: false } });

/** In table order: an input that takes the edge, and one that does not. */
const CASES: { edge: string; select: Input; miss: Input }[] = [
  {
    edge: "plan approved → build: you switch to the Conductor = approved",
    select: { state: at("plan"), on: "approved" },
    miss: { state: at("build"), on: "approved" },
  },
  {
    edge: "build budget → ask: budget spent",
    select: { state: at("build"), on: "budget" },
    miss: { state: at("build"), on: "budget", cfg: flagOff("budget") },
  },
  {
    edge: "build idle → verify: stops, tree changed",
    select: { state: at("build"), on: "idle", facts: { stop: stopFacts() } },
    miss: {
      state: at("build"),
      on: "idle",
      facts: { stop: stopFacts({ background: { reports: 1, shells: 0 } }) },
    },
  },
  {
    edge: "build idle → done: stops, no change",
    select: { state: at("build"), on: "idle", facts: { stop: stopFacts({ changed: false }) } },
    miss: {
      state: at("build"),
      on: "idle",
      facts: { stop: stopFacts({ changed: false, goalActive: true }) },
    },
  },
  {
    edge: "verify budget → ask: budget spent",
    select: { state: at("verify"), on: "budget" },
    miss: { state: at("verify"), on: "budget", cfg: flagOff("budget") },
  },
  {
    edge: "verify interrupted → build: you interrupt",
    select: { state: at("verify"), on: "interrupted" },
    miss: { state: at("ready"), on: "interrupted" },
  },
  {
    edge: "verify joined → build: green, plan steps left",
    select: { state: at("verify", plan(false)), on: "joined", facts: green },
    miss: { state: at("verify", plan(true)), on: "joined", facts: green },
  },
  {
    edge: "verify joined → ready: green",
    select: { state: at("verify"), on: "joined", facts: green },
    miss: { state: at("verify"), on: "joined", facts: red },
  },
  {
    edge: "verify joined → build: red, rounds left, progress made",
    select: { state: at("verify"), on: "joined", facts: red },
    miss: { state: at("verify", spent), on: "joined", facts: red },
  },
  {
    edge: "verify joined → diagnose: rounds spent or no progress",
    select: { state: at("verify", spent), on: "joined", facts: red },
    miss: { state: at("verify", spent), on: "joined", facts: red, cfg: flagOff("escalate") },
  },
  {
    edge: "verify joined → ask: still red",
    select: {
      state: at("verify", { attempts: { ...spent.attempts, diagnosed: true } }),
      on: "joined",
      facts: red,
    },
    miss: { state: at("verify", spent), on: "joined", facts: green },
  },
  {
    edge: "diagnose budget → ask: budget spent",
    select: { state: at("diagnose"), on: "budget" },
    miss: { state: at("diagnose"), on: "budget", cfg: flagOff("budget") },
  },
  {
    edge: "diagnose interrupted → build: you interrupt",
    select: { state: at("diagnose"), on: "interrupted" },
    miss: { state: at("ask"), on: "interrupted" },
  },
  {
    edge: "diagnose joined → ask: diagnosis failed",
    select: {
      state: at("diagnose"),
      on: "joined",
      facts: { join: joinFacts({ critic: "error" }) },
    },
    miss: { state: at("diagnose"), on: "joined", facts: { join: joinFacts({ critic: "ship" }) } },
  },
  {
    edge: "diagnose joined → build: one more fix",
    select: { state: at("diagnose"), on: "joined", facts: { join: joinFacts({ critic: "ship" }) } },
    miss: { state: at("diagnose"), on: "joined", facts: { join: joinFacts({ critic: "error" }) } },
  },
  {
    edge: "ready edited → build: edited",
    select: { state: at("ready"), on: "edited" },
    miss: { state: at("build"), on: "edited" },
  },
  {
    edge: "ready shipped → done: shipped",
    select: { state: at("ready"), on: "shipped" },
    miss: { state: at("build"), on: "shipped" },
  },
  {
    edge: "ask answered → done: you stop",
    select: { state: at("ask"), on: "answered", facts: { answer: "stop" } },
    miss: { state: at("ask"), on: "answered", facts: { answer: "continue" } },
  },
  {
    edge: "ask answered → build: you continue",
    select: { state: at("ask"), on: "answered", facts: { answer: "continue" } },
    miss: { state: at("ask"), on: "answered", facts: { answer: "stop" } },
  },
];

describe("EDGES", () => {
  test("every edge has a case, in table order", () => {
    expect(CASES.map((c) => c.edge)).toEqual(EDGES.map(label));
  });

  test.each(CASES.map((c, index) => ({ ...c, index })))("$edge", ({ select, miss, index }) => {
    expect(taken(select)).toBe(index);
    expect(taken(miss)).not.toBe(index);
  });
});
