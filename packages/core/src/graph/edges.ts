// Every route a quest can take. The runtime, the tests and the trace all read this table, and
// nothing else routes (invariant 3). Within one `from` and `on`, the first edge whose guard passes
// wins, so order matters.
import { green, judged, pending, progressed, shipped } from "./guards";
import type { Edge, Effect, NoticeTemplate, QuestionKind } from "./types";

const notice = (template: NoticeTemplate): Effect => ({ kind: "notice", template });
const ask = (question: QuestionKind): Effect => ({ kind: "ask", question });

export const EDGES: readonly Edge[] = [
  { from: "plan", on: "approved", to: "build", note: "you switch to the Conductor = approved" },
  // The ship guard let this work go out, on a pass or the user's yes (#19). Verifying it again would
  // cost a turn of the Conductor, for a notice about work it has already pushed. After a yes to a
  // red check, that notice would ask it to fix what the user just accepted (#58).
  {
    from: "build",
    on: "idle",
    to: "done",
    when: (s, { stop }) => shipped(s, stop.tree) && !pending(stop),
    outcome: "shipped",
    note: "stops on the tree it pushed",
  },
  // The Conductor may answer a red by telling the user why not, which stops on the same tree.
  // Verifying that again would repeat the failure, and ask while the user reads the reply.
  {
    from: "build",
    on: "idle",
    to: "build",
    when: (s, { stop }) => judged(s, stop) && !pending(stop),
    note: "stops on a tree OMH already judged",
  },
  // While the Conductor's own run of the check goes on in the background, OMH's would be a second one
  // beside it, and its failure is still to be fixed. Its end brings the next stop (#164). The edge for a
  // push doesn't wait: the next prompt has to start a quest of its own, or its push gets no review.
  {
    from: "build",
    on: "idle",
    to: "verify",
    when: (_, { stop }) => stop.changed && !pending(stop) && !stop.checking,
    effects: [notice("verifying"), { kind: "verify" }],
    note: "stops, tree changed",
  },
  {
    from: "build",
    on: "idle",
    to: "done",
    when: (_, { stop }) => !stop.changed && !pending(stop) && !stop.checking,
    outcome: "no-change",
    note: "stops, no change",
  },
  { from: "verify", on: "interrupted", to: "build", bounded: "user", note: "you interrupt" },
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
  { from: "verify", on: "joined", to: "ask", effects: [ask("escalation")], note: "still red" },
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
