// Every route a quest can take. The runtime, the tests, the trace and the Mermaid export all read
// this table, and nothing else routes (invariant 3). Within one `from` and `on`, the first edge
// whose flag is on and whose guard passes wins, so order matters.
import { green, judged, pending, planDone, progressed, shipped } from "./guards";
import type { Edge, Effect, Node, NoticeTemplate, QuestionKind } from "./types";

const notice = (template: NoticeTemplate): Effect => ({ kind: "notice", template });
const ask = (question: QuestionKind): Effect => ({ kind: "ask", question });
/** At 100% of a budget (#26), wherever the Conductor or OMH is at work. */
const budgetSpent = (from: Node): Edge => ({
  from,
  on: "budget",
  to: "ask",
  flag: "budget",
  effects: [ask("budget")],
  note: "budget spent",
});

export const EDGES: readonly Edge[] = [
  {
    from: "plan",
    on: "approved",
    to: "build",
    effects: [{ kind: "pinPlan" }],
    note: "you switch to the Conductor = approved",
  },
  budgetSpent("build"),
  // The ship guard let this work go out, on a pass or the user's yes (#19). Verifying it again would
  // cost a turn of the Conductor, for a notice about work it has already pushed. After a yes to a
  // red check, that notice would ask it to fix what the user just accepted (#58).
  {
    from: "build",
    on: "idle",
    to: "done",
    when: (s, { stop }, cfg) => shipped(s, stop.tree) && !pending(stop) && planDone(s, cfg),
    outcome: "shipped",
    note: "stops on the tree it pushed",
  },
  // The Conductor may answer a red by telling the user why not, which stops on the same tree.
  // Verifying that again would repeat the failure, and escalate while the user reads the reply.
  {
    from: "build",
    on: "idle",
    to: "build",
    when: (s, { stop }, cfg) => judged(s, stop, cfg) && !pending(stop),
    note: "stops on a tree OMH already judged",
  },
  {
    from: "build",
    on: "idle",
    to: "verify",
    when: (_, { stop }) => stop.changed && !pending(stop),
    effects: [notice("verifying")],
    note: "stops, tree changed",
  },
  {
    from: "build",
    on: "idle",
    to: "done",
    when: (_, { stop }) => !stop.changed && !pending(stop),
    outcome: "no-change",
    note: "stops, no change",
  },
  budgetSpent("verify"),
  { from: "verify", on: "interrupted", to: "build", bounded: "user", note: "you interrupt" },
  {
    from: "verify",
    on: "joined",
    to: "build",
    when: (s, { join }, cfg) => green(join) && !planDone(s, cfg),
    bounded: "steps",
    effects: [notice("step")],
    note: "green, plan steps left",
  },
  {
    from: "verify",
    on: "joined",
    to: "ready",
    when: (_, { join }) => green(join),
    effects: [notice("green")],
    note: "green",
  },
  {
    from: "verify",
    on: "joined",
    to: "build",
    when: (s, { join }, cfg) => s.attempts.fix < cfg.fix.maxRounds && progressed(s, join),
    bounded: "fix",
    effects: [notice("red")],
    note: "red, rounds left, progress made",
  },
  {
    from: "verify",
    on: "joined",
    to: "diagnose",
    when: (s) => !s.attempts.diagnosed,
    flag: "escalate",
    effects: [notice("diagnosing")],
    note: "rounds spent or no progress",
  },
  { from: "verify", on: "joined", to: "ask", effects: [ask("escalation")], note: "still red" },
  budgetSpent("diagnose"),
  { from: "diagnose", on: "interrupted", to: "build", bounded: "user", note: "you interrupt" },
  {
    from: "diagnose",
    on: "joined",
    to: "ask",
    when: (_, { join }) => join.critic === "error",
    effects: [ask("escalation")],
    note: "diagnosis failed",
  },
  {
    from: "diagnose",
    on: "joined",
    to: "build",
    bounded: "diagnose",
    effects: [notice("diagnosis")],
    note: "one more fix",
  },
  // The `green` notice continues the run, so with no cap a Conductor that works on after each one
  // would loop without the user. Past it, the quest waits at `ready` for their next prompt.
  {
    from: "ready",
    on: "edited",
    to: "build",
    when: (s, _, cfg) => s.reopened < cfg.fix.maxRounds,
    bounded: "reopened",
    note: "edited",
  },
  { from: "ready", on: "shipped", to: "done", outcome: "shipped", note: "shipped" },
  {
    from: "ask",
    on: "answered",
    to: "done",
    when: (_, { answer }) => answer === "stop",
    outcome: "abandoned",
    note: "you stop",
  },
  { from: "ask", on: "answered", to: "build", note: "you continue" },
];
