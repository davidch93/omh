// Every route a quest can take. The runtime, the tests and the trace all read this table, and
// nothing else routes (invariant 3). Within one `from` and `on`, the first edge whose guard passes
// wins, so order matters.
import { awaitsRun, green, judged, pending, progressed, refused, shipped } from "./guards";
import type { Edge, Effect, NoticeTemplate, QuestionKind } from "./types";

const notice = (template: NoticeTemplate): Effect => ({ kind: "notice", template });
const ask = (question: QuestionKind): Effect => ({ kind: "ask", question });

export const EDGES: readonly Edge[] = [
  { from: "plan", on: "approved", to: "build", note: "you switch to the Conductor = approved" },
  // The Conductor tells the user what the Critic found in work from before the quest, and what they
  // answer is about that push. First, since a quest that pushed another branch before it would end too.
  {
    from: "build",
    on: "idle",
    to: "build",
    when: (s, { stop }, cfg) => !stop.changed && refused(s, cfg) && !pending(stop),
    note: "stops with no change after a refused push",
  },
  // The ship guard let this work go out, on a pass or the user's yes (#19). Verifying it again would
  // cost a turn of the Conductor, for a notice about work it has already pushed. After a yes to a
  // red check, that notice would ask it to fix what the user just accepted (#58). A quest that pushed and
  // then stops with no change, such as back on the main branch, has shipped too (#165).
  {
    from: "build",
    on: "idle",
    to: "done",
    when: (s, { stop }, cfg) =>
      !pending(stop) &&
      (shipped(s, stop.tree) ||
        (s.shippedTree !== undefined && !stop.changed && !awaitsRun(s, stop, cfg))),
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
  {
    from: "build",
    on: "idle",
    to: "verify",
    when: (s, { stop }, cfg) => stop.changed && !pending(stop) && !awaitsRun(s, stop, cfg),
    effects: [notice("verifying"), { kind: "verify" }],
    note: "stops, tree changed",
  },
  {
    from: "build",
    on: "idle",
    to: "done",
    // A fix of what the Conductor's own run finds would be in no quest after `done`, so this waits too.
    when: (s, { stop }, cfg) => !stop.changed && !pending(stop) && !awaitsRun(s, stop, cfg),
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
