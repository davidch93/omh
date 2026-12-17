// The runner: the one writer of quest state (rule 4). It queues each session's reads, updates and
// dispatches, takes the edge `step` picks, saves, writes the trace and runs the edge's effects.
// Features reach it as `ctx.runner`, and hand it their pieces through `RunnerParts` in `plugin.ts`.
import type { Config } from "../config";
import { treeHash } from "../git";
import { EDGES } from "../graph/edges";
import { shipped, untouched } from "../graph/guards";
import {
  firstQuest,
  NOTHING_SPENT,
  newQuest,
  QUEST_LIMITS,
  type QuestStart,
  type QuestState,
} from "../graph/quest";
import { firstNode, freshRounds, step } from "../graph/step";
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
import { AGENT, type Idle, type Notice, PIN, type UserPrompt } from "../host/types";
import { doneRow, type Trace, type TraceEntry, totalsOf } from "../trace";
import { answeredNotice, type ChoiceQuestion, choiceOf, createAsks } from "./ask";
import { createQueues } from "./queue";
import { createStore } from "./store";

/**
 * What a feature raises: a push the ship guard passed (#19), and a spent budget (#26). The runner
 * raises every other event itself, so none skips the facts, the ask registry or a dropped join.
 */
export type Raised = EventOf<"shipped"> | EventOf<"budget">;

/** An event as the runner's own hooks and effects send it. Only its idle hook sends `idle`. */
export type Dispatched = Exclude<Event, { on: "idle" }> | { on: "idle"; idle: Idle };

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

type EffectOf<K extends Effect["kind"]> = Extract<Effect, { kind: K }>;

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

export interface RunnerOptions extends RunnerParts {
  host: ScopedHost;
  /** OMH's directory, where the store keeps `runs/`. */
  dir: string;
  /** The work tree's top level, whose tree a quest starts from. */
  root: string;
  trace: Trace;
  config: Config;
  now: () => number;
  /** The plugin's: once it aborts, the runner writes nothing more. */
  signal: AbortSignal;
}

export interface RunnerHandle extends Omit<Runner, "dispatch"> {
  /**
   * Any event. The long effects it starts take `signal`, the plugin's when left out: once it aborts,
   * their results are dropped.
   */
  dispatch(session: string, event: Dispatched, signal?: AbortSignal): Promise<Moved>;
  /** A prompt to the Conductor or the plan agent: starts, closes or moves the session's quest. */
  prompt(prompt: UserPrompt): Promise<void>;
  /** A Conductor edit: it starts the quest that a prompt held at `ready` asked for. */
  edit(session: string): Promise<void>;
  /** Settles once every queued call and running effect has. For the plugin's stop, after its abort. */
  drain(): Promise<void>;
}

interface Applied {
  /** As saved. */
  state: QuestState;
  edge?: Edge;
  settled: Promise<void>;
}

type FaultDuring = Extract<TraceEntry, { kind: "fault" }>["during"];
type Held = NonNullable<QuestState["held"]>;

/** Where a stop can move the quest, so the only nodes where its facts are worth reading. */
const MOVED_BY_STOPS = new Set(EDGES.filter((e) => e.on === "idle").map((e) => e.from));
/** Where the node's work runs inside a stop, so a restart finds it gone. */
const LEFT_ON_RESUME = new Set(EDGES.filter((e) => e.on === "interrupted").map((e) => e.from));
const DONE = Promise.resolve();

export function createRunner(options: RunnerOptions): RunnerHandle {
  const { host, root, trace, config, now, signal: stopped } = options;
  const store = createStore(options.dir);
  const queues = createQueues();
  const asks = createAsks(host);
  const running = new Set<Promise<void>>();
  const loaded = new Set<string>();
  /** Sessions whose `verify` or `diagnose` threw: no join will move their quest on. */
  const stalled = new Set<string>();

  const dropped = (signal: AbortSignal) => signal.aborted || stopped.aborted;
  /** `work` never rejects. `drain` waits for it. */
  const detach = (work: Promise<void>) => {
    running.add(work);
    void work.finally(() => running.delete(work));
    return work;
  };

  async function fault(state: QuestState, during: FaultDuring, failure: unknown): Promise<void> {
    const reason = (typeof failure === "string" ? failure : messageOf(failure)) || "no reason";
    const { session, quest, node } = state;
    await trace.append({ kind: "fault", ts: now(), session, quest, node, during, reason });
  }

  /** Runs `work`, and writes a fault row when it throws while its result still counts. */
  async function guarded(ctx: EffectContext, during: FaultDuring, work: () => Promise<void>) {
    try {
      await work();
    } catch (failure) {
      if (!dropped(ctx.signal)) await fault(ctx.state, during, failure);
    }
  }

  /** The session's state, resumed on the first load after a start. */
  async function load(session: string): Promise<QuestState | undefined> {
    const state = await store.load(session);
    if (loaded.has(session)) return state;
    loaded.add(session);
    return resume(state);
  }

  /**
   * A quest at `verify` or `diagnose` whose work is gone goes back to `build`, as an interrupt takes
   * it, so the next stop verifies the tree as it is then (#6).
   */
  async function resume(state: QuestState | undefined): Promise<QuestState | undefined> {
    if (state === undefined || !LEFT_ON_RESUME.has(state.node)) return state;
    return (await transition(state, state, { on: "interrupted" }, stopped)).state;
  }

  /** Saves `state` if it changed since `saved`, unless the work was dropped. */
  async function keep(saved: QuestState, state: QuestState, signal: AbortSignal): Promise<Applied> {
    if (state === saved || dropped(signal)) return { state: saved, settled: DONE };
    await store.save(state);
    return { state, settled: DONE };
  }

  /** Takes `event`'s edge from `state`, then saves, writes the rows and runs the effects. */
  async function transition(
    saved: QuestState,
    state: QuestState,
    event: Event,
    signal: AbortSignal
  ): Promise<Applied> {
    const { state: moved, effects, edge } = step(state, event, config);
    if (edge === undefined) return keep(saved, moved, signal);
    const next = besideStep(moved, edge, now());
    if (dropped(signal)) return { state: saved, settled: DONE };
    await store.save(next);
    await trace.append(transitionRow(next, edge, event, now()));
    if (edge.to === "done" && next.outcome) await trace.append(doneRow(next, next.outcome, now()));
    const started = await runEffects(
      { session: next.session, state: next, event, signal },
      effects
    );
    return { state: next, edge, settled: Promise.all(started).then(() => undefined) };
  }

  /** In order: one in the queue is awaited, a long one is started. */
  async function runEffects(ctx: EffectContext, effects: readonly Effect[]) {
    const started: Promise<void>[] = [];
    for (const effect of effects) {
      if (dropped(ctx.signal)) break;
      if (effect.kind === "verify" || effect.kind === "diagnose") {
        started.push(detach(join(ctx, effect)));
      } else if (effect.kind === "ask") {
        started.push(detach(ask(ctx, effect.question)));
      } else {
        await guarded(ctx, effect.kind, () => inQueue(ctx, effect));
      }
    }
    return started;
  }

  async function inQueue(ctx: EffectContext, effect: EffectOf<"notice" | "pinPlan">) {
    if (effect.kind === "pinPlan") return options.effects.pinPlan(effect, ctx);
    const notice = options.notices[effect.template](ctx.state, ctx.event);
    if (notice !== undefined) await host.postNotice({ id: ctx.session }, notice);
  }

  async function join(ctx: EffectContext, effect: EffectOf<"verify" | "diagnose">) {
    const long = { ...ctx, update: (fn: (s: QuestState) => QuestState) => update(ctx.session, fn) };
    stalled.delete(ctx.session);
    await guarded(ctx, effect.kind, async () => {
      let result: Join;
      try {
        result = await (effect.kind === "verify"
          ? options.effects.verify(effect, long)
          : options.effects.diagnose(effect, long));
      } catch (failure) {
        // The quest waits at its node, and the user's next prompt takes it back (`prompt`). Not
        // the next stop: the `verifying` notice continues the run, so a stop would loop on a bug.
        if (!dropped(ctx.signal)) stalled.add(ctx.session);
        throw failure;
      }
      if (dropped(ctx.signal)) return;
      await (await dispatch(ctx.session, { on: "joined", join: result }, ctx.signal)).settled;
    });
  }

  /** The question `step` stored. A dismissed one dispatches nothing: the next prompt answers. */
  async function ask(ctx: EffectContext, kind: QuestionKind) {
    await guarded(ctx, "ask", async () => {
      const question = options.questions[kind](ctx.state);
      const answer = await asks.ask(ctx.session, question, ctx.signal);
      const choice = answer && choiceOf(answer);
      if (answer === undefined || choice === undefined || dropped(ctx.signal)) return;
      const moved = await dispatch(ctx.session, { on: "answered", answer: choice }, ctx.signal);
      // A stop at the escalation is told too: the `verifying` notice that came before it still gives
      // the Conductor a turn. None waits at the budget's question, so there it would cost one.
      const told = choice === "continue" || kind === "escalation";
      // After the move, so the run the notice continues or starts never finds the quest at `ask`.
      if (moved.edge && told && !dropped(ctx.signal)) {
        await host.postNotice({ id: ctx.session }, answeredNotice(question, answer));
      }
      await moved.settled;
    });
  }

  async function apply(saved: QuestState, event: Dispatched, signal: AbortSignal) {
    if (event.on !== "idle") {
      return transition(saved, await prepared(saved, event.on), event, signal);
    }
    if (saved.node !== "ready" && !saved.held) return stopAt(saved, event.idle, signal);
    const left = await leaveReady(saved, event.idle, signal);
    if (left === undefined) return { state: saved, settled: DONE };
    const moved = await stopAt(left.state, event.idle, signal);
    return { ...moved, settled: Promise.all([left.settled, moved.settled]).then(() => undefined) };
  }

  async function prepared(state: QuestState, on: EventName): Promise<QuestState> {
    let next = state;
    for (const prepare of options.prepare) next = await prepare(next, on);
    return next;
  }

  /**
   * A stop at `ready` after work that changed the tree since its green leaves `ready`: into the quest
   * a prompt held there asked for, or else back to `build` on `edited`. The stop then counts as one
   * at `build`. So does a stop at `done` with a prompt still held, on a tree the push did not ship.
   */
  async function leaveReady(
    state: QuestState,
    idle: Idle,
    signal: AbortSignal
  ): Promise<Applied | undefined> {
    if (untouched(state, idle.background)) return undefined;
    const hashed = await treeHash(root, { signal });
    if (dropped(signal)) return undefined;
    if (hashed.kind === "failed") {
      await fault(state, "facts", hashed.reason);
      return undefined;
    }
    if (state.node === "done" && shipped(state, hashed.tree)) return undefined;
    if (hashed.tree === state.readyTree) return undefined;
    if (state.held) return { state: await startHeld(state, state.held), settled: DONE };
    return transition(state, state, { on: "edited" }, signal);
  }

  /** Reads the facts only where a stop can move the quest: elsewhere they would cost for nothing. */
  async function stopAt(saved: QuestState, idle: Idle, signal: AbortSignal): Promise<Applied> {
    const state = await prepared(saved, "idle");
    if (!MOVED_BY_STOPS.has(state.node)) return keep(saved, state, signal);
    const facts = await factsOf(state, idle, signal);
    if (dropped(signal)) return { state: saved, settled: DONE };
    if (facts.kind === "no-tree") {
      // The quest stays at `build`, and the next stop tries again.
      await fault(state, "facts", facts.reason);
      return keep(saved, state, signal);
    }
    return transition(saved, state, { on: "idle", stop: facts.stop }, signal);
  }

  async function factsOf(state: QuestState, idle: Idle, signal: AbortSignal): Promise<Facts> {
    try {
      return await options.facts(state, idle, signal);
    } catch (failure) {
      return { kind: "no-tree", reason: messageOf(failure) };
    }
  }

  /** The hook table's prompt rows, in order (#15). */
  async function onPrompt(prompt: UserPrompt, state: QuestState | undefined): Promise<void> {
    if (state === undefined || state.node === "done") return begin(prompt, state);
    const { session, quest, node } = state;
    await trace.append({ kind: "prompt", ts: now(), session, quest, node });
    const plan = prompt.agent === AGENT.plan;
    if (plan && node !== "plan") return begin(prompt, state);
    if (node === "ready") return hold(prompt, state);
    if (!plan && node === "plan") {
      await apply(state, { on: "approved" }, stopped);
    } else if (!plan && node === "ask") {
      // So `ask` always has an exit: after a dismissed form, an interrupt or a reload (#6).
      asks.close(session);
      await apply(state, { on: "answered", answer: "continue" }, stopped);
    } else {
      await keep(state, freshRounds(withFollowUp(state, prompt.text)), stopped);
    }
  }

  /**
   * At `ready`, a prompt may ask to ship this quest's work ("push it") or for new work, and only
   * what follows tells: a push ships this quest, and an edit starts the next one from the prompt.
   * Deciding at the prompt would split each shipped task in two, and the ship guard would judge the
   * push in a quest with no change and no review.
   */
  async function hold(prompt: UserPrompt, state: QuestState): Promise<void> {
    const start = await startOf(prompt);
    if (start === undefined) return;
    const { ask, tree, at } = start;
    await keep(state, { ...state, held: { ask, tree, at } }, stopped);
  }

  /** No tree, no quest: the prompt runs without OMH, and the next one tries again. */
  async function begin(prompt: UserPrompt, prev: QuestState | undefined): Promise<void> {
    const start = await startOf(prompt);
    if (start !== undefined) await open(prompt.session.id, prev, start);
  }

  /** The quest `prompt` would start, on the tree as it is, or none when it cannot be hashed. */
  async function startOf(prompt: UserPrompt): Promise<QuestStart | undefined> {
    const hashed = await treeHash(root, { signal: stopped });
    if (hashed.kind === "failed" || stopped.aborted) return undefined;
    const node = firstNode(prompt.agent === AGENT.plan);
    return { ask: prompt.text, tree: hashed.tree, node, at: now(), spent: prompt.spent };
  }

  /** What was spent between the held prompt and now is already booked into `state`'s quest. */
  function startHeld(state: QuestState, held: Held): Promise<QuestState> {
    const spent = state.budget.seen[state.session] ?? NOTHING_SPENT;
    return open(state.session, state, { ...held, node: "build", spent });
  }

  /** Closes `prev`'s quest, if any, starts the next from `start`, and resolves to it as saved. */
  async function open(session: string, prev: QuestState | undefined, start: QuestStart) {
    const next = prev ? newQuest(prev, start) : firstQuest(session, start);
    await store.save(next);
    // A quest at `done` wrote its row on the way in.
    if (prev && prev.node !== "done") {
      await trace.append(doneRow(prev, prev.node === "ready" ? "ready" : "replanned", now()));
    }
    const { at: ts, node, tree } = start;
    await trace.append({ kind: "start", ts, session, quest: next.quest, node, tree });
    if (prev) {
      asks.close(session);
      // Whatever the outcome, so the next quest never sees the last one's plan or card. Last, so
      // a host that fails to clear them leaves the trace whole.
      const ref = { id: session };
      await Promise.all([host.clearPinned(ref, PIN.plan), host.clearPinned(ref, PIN.card)]);
    }
    return next;
  }

  const update: Runner["update"] = (session, fn) =>
    queues.run(session, async () => {
      const state = stopped.aborted ? undefined : await load(session);
      if (state !== undefined) await keep(state, fn(state), stopped);
    });

  const dispatch: RunnerHandle["dispatch"] = (session, event, signal = stopped) =>
    queues.run(session, async () => {
      const state = dropped(signal) ? undefined : await load(session);
      if (state === undefined) return { settled: DONE };
      const { edge, settled } = await apply(state, event, signal);
      return edge ? { edge, settled } : { settled };
    });

  detach(store.prune(now()));

  return {
    read: (session) => queues.run(session, () => load(session)),
    update,
    dispatch,
    prompt: (prompt) =>
      queues.run(prompt.session.id, async () => {
        if (stopped.aborted) return;
        const state = await load(prompt.session.id);
        await onPrompt(prompt, stalled.delete(prompt.session.id) ? await resume(state) : state);
      }),
    edit: (session) =>
      queues.run(session, async () => {
        const state = stopped.aborted ? undefined : await load(session);
        if (state?.held) await startHeld(state, state.held);
      }),
    drain: async () => {
      await queues.drained();
      while (running.size > 0) {
        await Promise.all(running);
        await queues.drained();
      }
    },
  };
}

/**
 * What the runner keeps beside `step`'s move: when the quest last entered `ready`, and a prompt held
 * there while it waits, and after a push: "push it, then fix the docs" asks for new work too.
 */
function besideStep(state: QuestState, edge: Edge, at: number): QuestState {
  if (edge.to === "ready") return { ...state, stats: { ...state.stats, readyAt: at } };
  if (edge.on === "shipped") return state;
  const { held, ...rest } = state;
  return held === undefined ? state : rest;
}

function transitionRow(state: QuestState, edge: Edge, event: Event, ts: number): TraceEntry {
  const { session, quest, depth } = state;
  const { from, on, to, note } = edge;
  const row: Extract<TraceEntry, { kind: "transition" }> = {
    kind: "transition",
    ts,
    session,
    quest,
    from,
    on,
    to,
    note,
    depth,
    ...totalsOf(state),
  };
  const tree = treeOf(event);
  if (tree !== undefined) row.tree = tree;
  if (event.on === "joined" && event.join.failure) row.failure = event.join.failure;
  return row;
}

function treeOf(event: Event): string | undefined {
  if (event.on === "idle") return event.stop.tree;
  if (event.on === "joined") return event.join.tree;
  return event.on === "shipped" ? event.tree : undefined;
}

/** Keeps the latest follow-ups, each cut between characters, so the state stays within its caps. */
function withFollowUp(state: QuestState, text: string): QuestState {
  const cut = [...text].slice(0, QUEST_LIMITS.followUpChars).join("");
  return { ...state, followUps: [...state.followUps, cut].slice(-QUEST_LIMITS.followUps) };
}

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);
