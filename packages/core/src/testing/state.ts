// The values a test starts from: a quest's state, the config, and the facts of a stop and a join.
import { type Config, parseConfig } from "../config";
import { firstQuest } from "../graph/new-quest";
import { NOTHING_SPENT, QUEST_VERSION, type QuestState } from "../graph/quest";
import type { Join, StopFacts } from "../graph/types";

/** Session `s1`'s first quest, started at `build` on tree `t0`, with `overrides` on top. */
export function questState(overrides: Partial<QuestState> = {}): QuestState {
  const ask = "Fix the failing test";
  const start = { ask, tree: "t0", node: "build", at: 0, spent: NOTHING_SPENT } as const;
  return { ...firstQuest("s1", start), ...overrides };
}

/**
 * A state with every field set, so a test sees what is kept of each. `tsc` fails when a field of the
 * state itself is left out, not one inside it, such as a receipt's.
 */
export function fullState(): Required<QuestState> {
  const command = "bun run check";
  const check = { command, source: "option" } as const;
  const receipt = { command, exit: 0, tree: "t1", tail: "12 pass\n0 fail\n", check };
  const spent = { input: 90_000, cacheRead: 400_000, output: 30_000, usd: 1.25 };
  return {
    v: QUEST_VERSION,
    session: "s1",
    quest: 3,
    ask: "Fix the failing test",
    followUps: ["Also keep the old flag working", { question: "Rename the flag?", answer: "No" }],
    earlierAsks: ["Add the flag"],
    node: "verify",
    startTree: "t0",
    readyTree: "t2",
    shippedTree: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    shippedWork: "t3",
    elsewhereRefused: true,
    lastJoin: { tree: "t2", check: "pass", moved: true },
    looked: { tree: "t2", toolCalls: 38 },
    root: "/repo",
    shells: 1,
    reopened: 2,
    outcome: "ready",
    receipts: [
      { ...receipt, ms: 4_210.5, at: 1_000, by: "agent", callId: "m1/c1" },
      { ...receipt, exit: null, tree: "t2", tail: "", ms: 4_210, at: 1_000, by: "omh" },
    ],
    reviews: [
      {
        tree: "t1",
        verdict: "fix",
        defects: [{ path: "src/login.ts", line: 12, severity: "blocking", why: "Drops the flag" }],
        overruled: true,
      },
    ],
    earlierReviews: [
      {
        tree: "t0",
        verdict: "ship",
        defects: [{ path: "README.md", line: 3, severity: "minor", why: "Names the old flag" }],
        fixMinors: true,
      },
    ],
    settled: [{ path: "src/login.ts", line: 12, severity: "blocking", why: "Drops the flag" }],
    attempts: { fix: 2, lastFailure: "9f1c" },
    budget: {
      tokens: 120_000,
      usd: 1.25,
      seen: {
        s1: spent,
        "critic-1": { input: 20_000, cacheRead: 0, output: 1_500, usd: 0.1 },
      },
    },
    stats: {
      startedAt: 1,
      toolCalls: 40,
      editCalls: 6,
      firstEditAt: 2,
      toolMs: 95_000,
      steps: 31,
      readyAt: 900_000,
    },
    question: "escalation",
    held: {
      ask: "Push it",
      followUps: [{ question: "To main?", answer: "Yes" }],
      tree: "t2",
      at: 901_000,
    },
  };
}

/** The config `options` parse to. Throws if they are invalid. */
export function configOf(options: unknown = {}): Config {
  const result = parseConfig(options);
  if (result.kind !== "ok") throw new Error(result.error);
  return result.config;
}

/** A stop on tree `t1`, changed since `t0`, with nothing pending. */
export function stopFacts(overrides: Partial<StopFacts> = {}): StopFacts {
  return {
    tree: "t1",
    changed: true,
    needsCheck: true,
    asking: false,
    goalActive: false,
    background: { reports: 0, shells: 0 },
    checking: false,
    ...overrides,
  };
}

/** A green join on tree `t1`: the check had passed before the stop. */
export function joinFacts(overrides: Partial<Join> = {}): Join {
  return { tree: "t1", check: "pass", ranCheck: false, ...overrides };
}

/** Freezes `value` and everything it holds, so a mutation throws. */
export function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}
