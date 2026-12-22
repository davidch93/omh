// The graph's words: its nodes and events, the facts its edge guards read and the effects it
// declares. `step.ts` is the reducer, `edges.ts` the table.
import { z } from "zod";
import type { Config } from "../config";
import type { QuestState } from "./quest";

export const NodeSchema = z.enum(["plan", "build", "verify", "ready", "ask", "done"]);
export type Node = z.infer<typeof NodeSchema>;

export const EventNameSchema = z.enum([
  "approved",
  "idle",
  "joined",
  "edited",
  "shipped",
  "answered",
  "budget",
  "interrupted",
]);
export type EventName = z.infer<typeof EventNameSchema>;

/** A question OMH asks the user at `ask`. The edge into `ask` stores it until the quest leaves. */
export const QuestionKindSchema = z.enum(["escalation", "budget"]);
export type QuestionKind = z.infer<typeof QuestionKindSchema>;

/** `unverified` when the project has no check that OMH can run. */
export const CheckResultSchema = z.enum(["pass", "fail", "unverified"]);

/** What the runner reads at a stop, before `step` (`verify/facts.ts`, #21). */
export interface StopFacts {
  tree: string;
  /** `tree !== state.startTree`. */
  changed: boolean;
  /** A form is open outside a tool call. */
  asking: boolean;
  goalActive: boolean;
  /** As `Idle.background` reports them (#4, #6). */
  background: { reports: number; shells: number };
}

/** The result of `verify`. */
export interface Join {
  tree: string;
  check: z.infer<typeof CheckResultSchema>;
  /** OMH ran the check for this join. Else it found a receipt, or there is no check. */
  ranCheck: boolean;
  /** On `fail`, the check's failure signature. */
  failure?: string;
}

/** The user's choice at `ask`: the ids of the question's options (#15). */
export type Choice = "continue" | "stop";

/** What an event carries for its edges to read. The other events carry nothing. */
interface Carries {
  idle: { stop: StopFacts };
  joined: { join: Join };
  answered: { answer: Choice };
  /**
   * The tree of the commit pushed, as the ship guard checked it (#19). `work` is the work tree at
   * the push, when all it holds beyond that commit was there before the quest (#58).
   */
  shipped: { tree: string; work?: string | undefined };
}

type EventMap = {
  [E in EventName]: E extends keyof Carries ? { on: E } & Carries[E] : { on: E };
};
/** An event with what its edges read, so none can arrive without it. */
export type Event = EventMap[EventName];
export type EventOf<E extends EventName> = EventMap[E];

export type NoticeTemplate = "verifying" | "green" | "red" | "step";

/** Run by the runner after the transition is saved (#15). The long ones dispatch an event back. */
export type Effect =
  /** Runs the check, unless it has its result. Then dispatches `joined`. */
  | { kind: "verify" }
  | { kind: "notice"; template: NoticeTemplate }
  /** Asks the user, then dispatches `answered`. */
  | { kind: "ask"; question: QuestionKind }
  /** Does nothing without a plan (#30). */
  | { kind: "pinPlan" };
export type EffectOf<K extends Effect["kind"]> = Extract<Effect, { kind: K }>;

/** An edge guard. It gets the event its edge is on, so it reads only what that event carries. */
export type Guard<E extends Event> = (s: QuestState, event: E, cfg: Config) => boolean;

interface EdgeOn<E extends EventName> {
  from: Node;
  on: E;
  to: Node;
  when?: Guard<EventOf<E>>;
  /** Skipped while its flag is off. */
  flag?: keyof Config["flags"];
  /**
   * What stops a loop through `verify` back to `build`: the counter it spends, or `user` on
   * `interrupted`, which takes an interrupt each time (#13).
   */
  bounded?: "fix" | "steps" | "reopened" | "user";
  /** Run when the edge is taken, before the target node's entry effects. */
  effects?: readonly Effect[];
  /** How the quest ends, on an edge into `done`. */
  outcome?: "shipped" | "no-change" | "abandoned";
  /** The edge's label in the Mermaid export (#13). */
  note: string;
}

export type Edge = { [E in EventName]: EdgeOn<E> }[EventName];
