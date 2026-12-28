import { describe, expect, test } from "bun:test";
import type { Config } from "../config";
import { configOf, frozen, joinFacts, questState, stopFacts } from "../testing";
import type { QuestState } from "./quest";
import { step } from "./step";
import type { Effect, Event, Join, Node, NoticeTemplate, StopFacts } from "./types";

type Subset<T> = T extends object ? { [K in keyof T]?: Subset<T[K]> } : T;

interface Move {
  event: Event;
  /** Runs before `step`, as a feature's `update` does (#15). */
  prepare?: (s: QuestState) => QuestState;
  to: Node;
  state?: Subset<QuestState>;
  effects?: Effect[];
}

interface Scenario {
  name: string;
  start?: QuestState;
  cfg?: Config;
  moves: Move[];
}

/** Plays `moves` from `start`, every input frozen, and checks the node after each. */
function play({ start = questState(), cfg = configOf(), moves }: Scenario): QuestState {
  let s = start;
  for (const [index, move] of moves.entries()) {
    const before = frozen(move.prepare ? move.prepare(s) : s);
    const result = step(before, frozen(move.event), frozen(cfg));
    expect({ index, node: result.state.node }).toEqual({ index, node: move.to });
    if (move.state) expect(result.state).toMatchObject(move.state);
    if (move.effects) expect(result.effects).toEqual(move.effects);
    s = result.state;
  }
  return s;
}

const stopTo = (to: Node, stop: Partial<StopFacts> = {}): Move => ({
  event: { on: "idle", stop: stopFacts(stop) },
  to,
});
const joinTo = (to: Node, join: Partial<Join> = {}): Move => ({
  event: { on: "joined", join: joinFacts(join) },
  to,
});
const red = (to: Node, failure: string, tree = "t1") =>
  joinTo(to, { check: "fail", failure, tree });
/** One more tool call by the Conductor, as `runtime/hooks.ts` counts it. */
const worked = (s: QuestState): QuestState => ({
  ...s,
  stats: { ...s.stats, toolCalls: s.stats.toolCalls + 1 },
});
/** A fix, then the stop that verifies it: a stop with nothing new would verify nothing. */
const fixed = (tree: string): Move => ({ ...stopTo("verify", { tree }), prepare: worked });

const notice = (template: NoticeTemplate): Effect => ({ kind: "notice", template });
/** The ladder once it has asked the user. */
const SPENT = { fix: 3, lastFailure: "f5" };
const keepFixing: Move = { event: { on: "answered", answer: "continue" }, to: "build" };

const SCENARIOS: Scenario[] = [
  {
    name: "Green: build → verify → ready → done",
    moves: [
      { ...stopTo("verify"), effects: [notice("verifying"), { kind: "verify" }] },
      { ...joinTo("ready"), state: { readyTree: "t1" }, effects: [notice("green")] },
      { event: { on: "shipped", tree: "t1" }, to: "done", state: { outcome: "shipped" } },
    ],
  },
  {
    name: "At rest OMH keeps where it looked: a push from there moves the tree and not the count, and more work ends it",
    moves: [
      stopTo("verify", { background: { reports: 0, shells: 2 } }),
      { ...joinTo("ready"), state: { shells: 2, looked: { tree: "t1", toolCalls: 0 } } },
      { event: { on: "edited" }, to: "build", state: { looked: undefined } },
      fixed("t2"),
      { ...joinTo("ready", { tree: "t2" }), state: { looked: { tree: "t2", toolCalls: 1 } } },
      {
        event: { on: "shipped", tree: "c2", work: "w2" },
        prepare: worked,
        to: "done",
        state: { looked: { tree: "w2", toolCalls: 1 } },
      },
      {
        event: { on: "shipped", tree: "c3" },
        prepare: worked,
        to: "done",
        state: { looked: { tree: "c3", toolCalls: 1 } },
      },
      {
        event: { on: "shipped", tree: "c4", elsewhere: true },
        to: "done",
        state: { shippedTree: "c4", looked: { tree: "c3", toolCalls: 1 } },
      },
    ],
  },
  {
    name: "A stop with no change is a look too, beside the shells it left running",
    moves: [
      {
        ...stopTo("done", { changed: false, background: { reports: 0, shells: 1 } }),
        prepare: worked,
        state: { shells: 1, looked: { tree: "t1", toolCalls: 1 } },
      },
    ],
  },
  {
    name: "Red, then green",
    moves: [
      stopTo("verify"),
      { ...red("build", "f1"), state: { attempts: { fix: 1, lastFailure: "f1" } } },
      fixed("t2"),
      {
        ...joinTo("ready", { tree: "t2" }),
        state: {
          readyTree: "t2",
          lastJoin: { tree: "t2", check: "pass" },
          looked: { tree: "t2", toolCalls: 1 },
          attempts: { fix: 0 },
        },
      },
    ],
  },
  {
    name: "Files changed beside OMH's runs: the last join keeps that until the next",
    moves: [
      stopTo("verify"),
      {
        ...joinTo("ready", {
          check: "unverified",
          unsettled: { kind: "moved", check: "make", tree: "t1", files: ["dev.log"] },
        }),
        state: { lastJoin: { tree: "t1", check: "unverified", moved: true } },
      },
      { event: { on: "edited" }, to: "build" },
      stopTo("verify", { tree: "t2" }),
      {
        ...joinTo("ready", { tree: "t2" }),
        state: { lastJoin: { tree: "t2", check: "pass" } },
      },
    ],
  },
  {
    name: "Pushed before the stop: once nothing is pending, a stop on that tree ends the quest",
    moves: [
      { event: { on: "shipped", tree: "t1" }, to: "build", state: { shippedTree: "t1" } },
      stopTo("build", { background: { reports: 1, shells: 0 } }),
      { ...stopTo("done"), state: { outcome: "shipped" }, effects: [] },
    ],
  },
  {
    name: "Pushed beside the user's own files: a stop on that work tree ends the quest too",
    moves: [
      { event: { on: "shipped", tree: "t1", work: "w1" }, to: "build" },
      { ...stopTo("done", { tree: "w1" }), state: { outcome: "shipped" }, effects: [] },
    ],
  },
  {
    name: "Pushed, then a stop with no change on another tree: that ends the quest as shipped too",
    moves: [
      { event: { on: "shipped", tree: "t1" }, to: "build" },
      stopTo("build", { tree: "t2", changed: false, goalActive: true }),
      {
        ...stopTo("done", { tree: "t2", changed: false }),
        state: { outcome: "shipped" },
        effects: [],
      },
    ],
  },
  {
    name: "Pushed twice: only the latest push's work tree counts",
    moves: [
      { event: { on: "shipped", tree: "t1", work: "w1" }, to: "build" },
      { event: { on: "shipped", tree: "t2" }, to: "build", state: { shippedWork: undefined } },
      stopTo("verify", { tree: "w1" }),
    ],
  },
  {
    name: "Pushed, then edited: the stop verifies the new tree as usual",
    moves: [
      { event: { on: "shipped", tree: "t1" }, to: "build" },
      stopTo("verify", { tree: "t2" }),
      { ...joinTo("ready", { tree: "t2" }), state: { readyTree: "t2", shippedTree: "t1" } },
    ],
  },
  {
    name: "Spent cap: 4 reds → ask → stop → done",
    moves: [
      stopTo("verify"),
      red("build", "f1"),
      fixed("t2"),
      red("build", "f2", "t2"),
      fixed("t3"),
      { ...red("build", "f3", "t3"), state: { attempts: { fix: 3 } } },
      fixed("t4"),
      {
        ...red("ask", "f4", "t4"),
        state: { question: "escalation" },
        effects: [{ kind: "ask", question: "escalation" }],
      },
      { event: { on: "answered", answer: "stop" }, to: "done", state: { outcome: "abandoned" } },
    ],
  },
  {
    name: "Keep fixing buys a round even on the failure the user saw, and a repeat cuts the rest short",
    start: questState({ node: "ask", question: "escalation", attempts: SPENT, reopened: 3 }),
    moves: [
      { ...keepFixing, state: { attempts: { fix: 0 }, reopened: 0 } },
      stopTo("verify"),
      { ...red("build", "f5"), state: { attempts: { fix: 1, lastFailure: "f5" } } },
      fixed("t2"),
      { ...red("ask", "f5", "t2"), state: { question: "escalation" } },
    ],
  },
  {
    name: "Keep fixing: once the fresh rounds are spent, the next red asks again",
    start: questState({ node: "ask", question: "escalation", attempts: SPENT }),
    cfg: configOf({ fix: { maxRounds: 2 } }),
    moves: [
      keepFixing,
      stopTo("verify"),
      red("build", "f6"),
      fixed("t2"),
      red("build", "f7", "t2"),
      fixed("t3"),
      { ...red("ask", "f8", "t3"), effects: [{ kind: "ask", question: "escalation" }] },
    ],
  },
  {
    name: "No progress: the same failure twice asks, with rounds left",
    moves: [
      stopTo("verify"),
      red("build", "f1"),
      fixed("t2"),
      { ...red("ask", "f1", "t2"), state: { attempts: { fix: 1 }, question: "escalation" } },
    ],
  },
  {
    name: "Red, and the Conductor stops on that tree: it stays at build, spends no round, and the fix verifies",
    moves: [
      stopTo("verify"),
      { ...red("build", "f1"), state: { lastJoin: { tree: "t1" }, attempts: { fix: 1 } } },
      { ...stopTo("build"), state: { attempts: { fix: 1, lastFailure: "f1" } }, effects: [] },
      { ...stopTo("build"), effects: [] },
      fixed("t2"),
      joinTo("ready", { tree: "t2" }),
    ],
  },
  {
    name: "Keep fixing, then a stop with no change: nothing is asked or verified",
    start: questState({
      node: "ask",
      question: "escalation",
      attempts: SPENT,
      lastJoin: { tree: "t1", check: "fail" },
    }),
    moves: [keepFixing, { ...stopTo("build"), effects: [] }],
  },
  {
    name: "Pushed a tree that was judged red, on the user's yes: the stop ends the quest",
    moves: [
      stopTo("verify"),
      red("build", "f1"),
      { event: { on: "shipped", tree: "t1" }, to: "build" },
      { ...stopTo("done"), state: { outcome: "shipped" } },
    ],
  },
  {
    name: "Planned: the switch to the Conductor starts the build, and its stop verifies as any other",
    start: questState({ node: "plan" }),
    moves: [
      { ...stopTo("plan"), effects: [] },
      { event: { on: "approved" }, to: "build", effects: [] },
      stopTo("verify"),
      joinTo("ready"),
    ],
  },
  {
    name: "Edited at ready, and the edit undone: the stop on the green tree verifies it again",
    start: questState({
      node: "ready",
      readyTree: "t1",
      lastJoin: { tree: "t1", check: "pass" },
    }),
    moves: [
      { event: { on: "edited" }, to: "build" },
      { ...stopTo("verify"), prepare: worked },
      joinTo("ready"),
    ],
  },
  {
    name: "Edited at ready: back to build, and the next stop verifies the new tree",
    start: questState({ node: "ready", readyTree: "t1" }),
    moves: [
      { event: { on: "edited" }, to: "build", effects: [] },
      stopTo("verify", { tree: "t2" }),
      { ...joinTo("ready", { tree: "t2" }), state: { readyTree: "t2" } },
    ],
  },
  {
    name: "Edited after each green with no word from the user: ready holds once the rounds are spent",
    cfg: configOf({ fix: { maxRounds: 2 } }),
    moves: [
      stopTo("verify"),
      joinTo("ready"),
      { event: { on: "edited" }, to: "build", state: { reopened: 1 } },
      fixed("t2"),
      joinTo("ready", { tree: "t2" }),
      { event: { on: "edited" }, to: "build", state: { reopened: 2 } },
      fixed("t3"),
      joinTo("ready", { tree: "t3" }),
      { event: { on: "edited" }, to: "ready", effects: [] },
      { event: { on: "shipped", tree: "t3" }, to: "done", state: { outcome: "shipped" } },
    ],
  },
  {
    name: "Scouts running hold build, changed tree or not, and a shell left running does not",
    moves: [
      { ...stopTo("build", { background: { reports: 1, shells: 0 } }), effects: [] },
      stopTo("build", { changed: false, background: { reports: 2, shells: 0 } }),
      stopTo("verify", { background: { reports: 0, shells: 1 } }),
    ],
  },
  {
    name: "Scouts done and nothing changed: done",
    moves: [
      stopTo("build", { changed: false, background: { reports: 1, shells: 0 } }),
      stopTo("done", { changed: false, background: { reports: 0, shells: 1 } }),
    ],
  },
  {
    name: "A /goal running holds build, changed tree or not",
    moves: [
      stopTo("build", { changed: false, goalActive: true }),
      stopTo("build", { goalActive: true }),
      stopTo("verify"),
    ],
  },
  {
    name: "Interrupted at verify: back to build with no round spent, then verify again",
    start: questState({ attempts: { fix: 1, lastFailure: "f1" } }),
    moves: [
      stopTo("verify"),
      {
        event: { on: "interrupted" },
        to: "build",
        state: { attempts: { fix: 1, lastFailure: "f1" } },
      },
      stopTo("verify"),
    ],
  },
];

describe("step scenarios", () => {
  test.each(SCENARIOS)("$name", (scenario) => {
    play(scenario);
  });
});

describe("step", () => {
  const cfg = configOf();
  const at = (node: Node, overrides: Partial<QuestState> = {}) =>
    frozen(questState({ node, ...overrides }));
  const idle = (stop: Partial<StopFacts> = {}): Event =>
    frozen({ on: "idle", stop: stopFacts(stop) });

  test("an event cannot arrive without what its edges read", () => {
    // @ts-expect-error: an answer carries the user's choice
    const answer: Event = { on: "answered" };
    // @ts-expect-error: a push carries the tree it pushed
    const push: Event = { on: "shipped" };
    expect([answer, push].map((event) => event.on)).toEqual(["answered", "shipped"]);
  });

  // The second is a stop while the check of the last one still runs.
  test.each([{ on: "edited" } as const, idle()])(
    "$on at verify leaves the state as it was",
    (event) => {
      const s = at("verify");
      const result = step(s, event, cfg);
      expect(result).toEqual({ state: s, effects: [] });
      expect(result.state).toBe(s);
    }
  );

  test.each(["interrupted", "prompted"] as const)("%s changes nothing but the node", (on) => {
    const s = at("verify", { attempts: SPENT, reopened: 2 });
    const result = step(s, { on }, cfg);
    expect(result.state).toEqual({ ...s, node: "build" });
    expect(result.effects).toEqual([]);
  });

  test.each([
    { answer: "continue", attempts: { fix: 0 } },
    { answer: "stop", attempts: SPENT },
  ] as const)("leaving ask clears its question ($answer)", ({ answer, attempts }) => {
    const s = at("ask", { question: "escalation", attempts: SPENT });
    const { state } = step(s, { on: "answered", answer }, cfg);
    expect("question" in state).toBe(false);
    expect(state.attempts).toEqual(attempts);
  });

  test("an answer with no question stored still leaves ask, with the rounds as they were", () => {
    const s = at("ask", { attempts: SPENT });
    const { state } = step(s, { on: "answered", answer: "continue" }, cfg);
    expect(state).toMatchObject({ node: "build", attempts: SPENT });
  });

  test("a stop at build with nothing changed ends the quest as no change", () => {
    const { state } = step(at("build"), idle({ changed: false }), cfg);
    expect(state).toMatchObject({ node: "done", outcome: "no-change" });
  });
});
