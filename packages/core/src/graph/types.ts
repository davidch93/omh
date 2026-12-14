// The graph's words: its nodes and events, the facts its edge guards read and the effects it
// declares. `step.ts` is the reducer, `edges.ts` the table.
import { z } from "zod";
import type { Config } from "../config";
import type { GuardFlag, QuestState } from "./quest";

export const NodeSchema = z.enum(["plan", "build", "verify", "diagnose", "ready", "ask", "done"]);
export type Node = z.infer<typeof NodeSchema>;

export const EventSchema = z.enum([
  "approved",
  "idle",
  "joined",
  "edited",
  "shipped",
  "answered",
  "budget",
  "interrupted",
]);
export type Event = z.infer<typeof EventSchema>;

/** A question OMH asks the user at `ask`, stored as `pending.kind` until the quest leaves. */
export const QuestionKindSchema = z.enum(["escalation", "budget"]);
export type QuestionKind = z.infer<typeof QuestionKindSchema>;

/** What the runner reads at a stop, before `step` (`verify/facts.ts`, #21). */
export interface StopFacts {
  tree: string;
  /** `tree !== state.startTree`. */
  changed: boolean;
  /** `step` stores the first `QUEST_LIMITS.guardFlags` at every stop (#18). */
  guardFlags: GuardFlag[];
  needsReview: boolean;
  /** `"ask"`: the review cap is spent, so no Critic runs and the ship guard asks the user (#17). */
  reviewCovers: boolean | "ask";
  /** A form is open outside a tool call. */
  asking: boolean;
  goalActive: boolean;
  /** As `Idle.background` reports them (#4, #6). */
  background: { reports: number; shells: number };
}

/** The result of `verify` or `diagnose`. */
export interface Join {
  tree: string;
  check: "pass" | "fail" | "unverified";
  critic: "ship" | "fix" | "skipped" | "error";
  /** The check's failure signature, or a hash of the blocking defects when only the Critic is red. */
  failure?: string;
}

/** The user's choice at `ask`: the ids of the question's options (#15). */
export type Choice = "continue" | "stop";

/**
 * What an event carries: `idle` the stop, `joined` the join, `answered` the choice. Without it, the
 * event takes no edge.
 */
export interface Facts {
  stop?: StopFacts;
  join?: Join;
  answer?: Choice;
}

export type NoticeTemplate = "verifying" | "green" | "red" | "step" | "diagnosing" | "diagnosis";

/** Run by the runner after the transition is saved (#15). The long ones dispatch an event back. */
export type Effect =
  /** The check and, when `critic`, the Critic, together. Then dispatches `joined`. */
  | { kind: "verify"; critic: boolean }
  /** The Critic in diagnose mode (#22). Then dispatches `joined`. */
  | { kind: "diagnose" }
  | { kind: "notice"; template: NoticeTemplate }
  /** Asks the user, then dispatches `answered`. */
  | { kind: "ask"; question: QuestionKind }
  /** Does nothing without a plan (#30). */
  | { kind: "pinPlan" };

/** An edge guard. It sees only its event's fact, so it can never read one the event lacks. */
export type Guard<Fact> = (s: QuestState, fact: Fact, cfg: Config) => boolean;

interface EventFacts {
  idle: StopFacts;
  joined: Join;
  answered: Choice;
}

interface EdgeOn<E extends Event> {
  from: Node;
  on: E;
  to: Node;
  when?: Guard<E extends keyof EventFacts ? EventFacts[E] : undefined>;
  /** Skipped while its flag is off. */
  flag?: keyof Config["flags"];
  /**
   * What stops a loop from a code node back to `build`: the counter it spends, or `user` on
   * `interrupted`, which takes an interrupt each time (#13).
   */
  bounded?: "fix" | "steps" | "diagnose" | "user";
  /** Run when the edge is taken, before the target node's entry effects. */
  effects?: readonly Effect[];
  /** How the quest ends, on an edge into `done`. */
  outcome?: "shipped" | "no-change" | "abandoned";
  /** The edge's label in the Mermaid export (#13). */
  note: string;
}

export type Edge = { [E in Event]: EdgeOn<E> }[Event];
