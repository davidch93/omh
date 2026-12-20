// The contract between the features and the runtime: what a feature exports, the context it gets, the
// runner as it sees it, and the pieces it gives the runner. Types only.
import type { Config } from "../config";
import type { QuestState } from "../graph/quest";
import type {
  Edge,
  Effect,
  Event,
  EventName,
  EventOf,
  Join,
  NoticeTemplate,
  QuestionKind,
  StopFacts,
} from "../graph/types";
import type { ScopedHost } from "../host/scope";
import type { Idle, Notice } from "../host/types";
import type { Trace } from "../trace/file";
import type { ChoiceQuestion } from "./ask";

export type Cleanup = () => void | Promise<void>;

/** What a feature's runner pieces get: a module's context, before the runner exists. */
export interface FeatureContext {
  /**
   * Aborts when the plugin stops. Pass it to long work, such as `run`, so the work ends instead of
   * writing for a stale instance. Release resources with `defer`: an abort listener that throws
   * surfaces as uncaught.
   */
  signal: AbortSignal;
  /**
   * Releases `cleanup` when the plugin stops, after everything deferred later. Defer each resource as
   * soon as it is held, so a `register` that fails halfway still releases what it took.
   */
  defer(cleanup: Cleanup): void;
  /**
   * Defers each registration's release itself, so a reload never leaves a hook behind. An
   * `onToolBefore` handler's signal aborts with `signal` too, so it needs no second one.
   */
  host: ScopedHost;
  /** The plugin's options, with every default filled in. */
  config: Config;
  /**
   * The top level of the work tree: every tree hash, diff, check run and repo root is this path. A
   * session that moves elsewhere is not followed.
   */
  root: string;
  /** Its `append` never rejects, so no writer wraps it, and a failed write changes nothing. */
  trace: Trace;
  /** Epoch ms. Tests pass their own clock to `start`. */
  now: () => number;
}

export interface ModuleContext extends FeatureContext {
  /** The only writer of quest state (rule 4): read and update it, and raise `shipped` or `budget`. */
  runner: Runner;
}

/** What each feature exports, listed once in `plugin.ts`. */
export interface OmhModule {
  name: string;
  register(ctx: ModuleContext): void | Promise<void>;
}

/**
 * What a feature raises: a push the ship guard passed (#19), and a spent budget (#26). The runner
 * raises every other event itself, so none skips the facts, the ask registry or a dropped join.
 */
export type Raised = EventOf<"shipped"> | EventOf<"budget">;

export interface Moved {
  /** The edge `step` took, if any. */
  edge?: Edge;
  /** Settles once the long effects the dispatch started, and the dispatches they made, are done. */
  settled: Promise<void>;
}

/** The runner as a feature sees it, through `ctx.runner`. */
export interface Runner {
  /** The session's quest, `undefined` when it has none. It sees every `update` queued before it. */
  read(session: string): Promise<QuestState | undefined>;
  /**
   * Loads, applies `fn` and saves, in the session's queue: the only path to the store. Does nothing
   * when the session has no quest. A state that breaks the schema, a bug, rejects and is not saved.
   */
  update(session: string, fn: (s: QuestState) => QuestState): Promise<void>;
  /**
   * Joins the session's queue at the call, and resolves once the move is saved and the effects that
   * run in the queue have run. Code inside a dispatch never awaits the runner for its own session,
   * which would wait behind itself.
   */
  dispatch(session: string, event: Raised): Promise<Moved>;
}

export type Facts = { kind: "ok"; stop: StopFacts } | { kind: "no-tree"; reason: string };

export interface EffectContext {
  session: string;
  /** After the move. */
  state: QuestState;
  /** The event that took the edge, with what it carries. */
  event: Event;
  /** The stop's, for an effect a stop started; else the plugin's. */
  signal: AbortSignal;
}

/** A long effect runs outside the session's queue, so it may update the state while it works. */
export interface LongEffectContext extends EffectContext {
  update(fn: (s: QuestState) => QuestState): Promise<void>;
}

export type EffectOf<K extends Effect["kind"]> = Extract<Effect, { kind: K }>;

/** What features give the runner. Facts and effects that throw write a `fault` row. */
export interface RunnerParts {
  /**
   * Run in order before `step`, which sees their change in the same dispatch (#29, #30). One that
   * throws rejects the dispatch, with no `fault` row: return an expected failure in the state.
   */
  prepare: readonly ((state: QuestState, on: EventName) => Promise<QuestState>)[];
  /** A stop's facts (#21), computed only where a stop can move the quest. */
  facts(state: QuestState, idle: Idle, signal: AbortSignal): Promise<Facts>;
  effects: {
    /** The check, and the Critic when `effect.critic` (#21). The runner dispatches the join. */
    verify(effect: EffectOf<"verify">, ctx: LongEffectContext): Promise<Join>;
    /** The Critic in diagnose mode (#22). The runner dispatches the join. */
    diagnose(effect: EffectOf<"diagnose">, ctx: LongEffectContext): Promise<Join>;
    /** Runs in the queue (#30). */
    pinPlan(effect: EffectOf<"pinPlan">, ctx: EffectContext): Promise<void>;
  };
  /** One that returns `undefined` has nothing to say, and nothing is posted. */
  notices: Readonly<
    Record<NoticeTemplate, (state: QuestState, event: Event) => Notice | undefined>
  >;
  questions: Readonly<Record<QuestionKind, (state: QuestState) => ChoiceQuestion>>;
}
