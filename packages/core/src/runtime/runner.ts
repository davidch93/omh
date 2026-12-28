// The runner: the one writer of quest state (rule 4). It queues each session's reads, updates and
// dispatches, takes the edge `step` picks, saves, writes the trace and has the edge's effects run
// (`effects.ts`). Features reach it as `ctx.runner`, through the contract in `module.ts`.
import type { Config } from "../config";
import { messageOf } from "../errors";
import { headTree, treeHash, treeIn } from "../git";
import { EDGES } from "../graph/edges";
import { newWork } from "../graph/guards";
import { lookedAgain, unseenFrom, untouched } from "../graph/looked";
import {
  firstNode,
  firstQuest,
  goOn,
  newQuest,
  type QuestStart,
  spentSoFar,
} from "../graph/new-quest";
import type { Held, QuestState } from "../graph/quest";
import { withFollowUp, withHeldFollowUp } from "../graph/said";
import { step } from "../graph/step";
import type { Edge, Event, StopFacts } from "../graph/types";
import type { ScopedHost } from "../host/scope";
import { AGENT, type Idle, type UserPrompt } from "../host/types";
import type { Trace } from "../trace/file";
import { doneRow, transitionRow } from "../trace/rows";
import { createEffects, type FaultDuring } from "./effects";
import type { Facts, Moved, Runner, RunnerParts } from "./module";
import { createQueues } from "./queue";
import { createStore } from "./store";

/** An event as the runner's own hooks and effects send it. Only its idle hook sends `idle`. */
export type Dispatched = Exclude<Event, { on: "idle" }> | { on: "idle"; idle: Idle };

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

/** Where a stop can move the quest, so the only nodes where its facts are worth reading. */
const MOVED_BY_STOPS = new Set(EDGES.filter((e) => e.on === "idle").map((e) => e.from));
/** Where the node's work runs inside a stop, so a restart finds it gone. */
const LEFT_ON_RESUME = new Set(EDGES.filter((e) => e.on === "interrupted").map((e) => e.from));
const DONE = Promise.resolve();

export function createRunner(options: RunnerOptions): RunnerHandle {
  const { root, trace, config, now, signal: stopped } = options;
  const store = createStore(options.dir);
  const queues = createQueues();
  const running = new Set<Promise<void>>();
  const loaded = new Set<string>();

  const dropped = (signal: AbortSignal) => signal.aborted || stopped.aborted;
  /** `work` never rejects. `drain` waits for it. */
  const detach = (work: Promise<void>) => {
    running.add(work);
    void work.finally(() => running.delete(work));
    return work;
  };
  const effects = createEffects({ ...options, dropped, detach, fault, update, dispatch });

  async function fault(state: QuestState, during: FaultDuring, failure: unknown): Promise<void> {
    const reason = (typeof failure === "string" ? failure : messageOf(failure)) || "no reason";
    const { session, quest, node } = state;
    await trace.append({ kind: "fault", ts: now(), session, quest, node, during, reason });
  }

  /** The session's state, resumed on the first load after a start. */
  async function load(session: string): Promise<QuestState | undefined> {
    const state = await store.load(session);
    if (loaded.has(session)) return state;
    loaded.add(session);
    return resume(state);
  }

  /**
   * A quest at `verify` whose work is gone goes back to `build`, as an interrupt takes it, so the
   * next stop verifies the tree as it is then (#6).
   */
  async function resume(state: QuestState | undefined): Promise<QuestState | undefined> {
    if (state === undefined || !LEFT_ON_RESUME.has(state.node)) return state;
    return (await transition(state, { on: "interrupted" }, stopped)).state;
  }

  /** Saves `state` if it changed since `saved`, unless the work was dropped. */
  async function keep(saved: QuestState, state: QuestState, signal: AbortSignal): Promise<Applied> {
    if (state === saved || dropped(signal)) return { state: saved, settled: DONE };
    await store.save(state);
    return { state, settled: DONE };
  }

  /** Takes `event`'s edge from `saved`, then saves, writes the rows and runs the effects. */
  async function transition(
    saved: QuestState,
    event: Event,
    signal: AbortSignal
  ): Promise<Applied> {
    const { state: moved, effects: declared, edge } = step(saved, event, config);
    if (edge === undefined) return keep(saved, moved, signal);
    const next = besideStep(moved, edge, now());
    if (dropped(signal)) return { state: saved, settled: DONE };
    await store.save(next);
    await trace.append(transitionRow(next, edge, event, now()));
    if (edge.to === "done" && next.outcome) await trace.append(doneRow(next, next.outcome, now()));
    const ctx = { session: next.session, state: next, event, signal };
    const started = await effects.run(ctx, declared);
    return { state: next, edge, settled: Promise.all(started).then(() => undefined) };
  }

  async function apply(saved: QuestState, event: Dispatched, signal: AbortSignal) {
    if (event.on !== "idle") return transition(saved, event, signal);
    if (saved.node === "done" && !saved.held) return stopAtDone(saved, event.idle, signal);
    if (saved.node !== "ready" && !saved.held) return stopAt(saved, event.idle, signal);
    const left = await leaveReady(saved, event.idle, signal);
    if (left === undefined) return { state: saved, settled: DONE };
    const moved = await stopAt(left.state, event.idle, signal);
    return { ...moved, settled: Promise.all([left.settled, moved.settled]).then(() => undefined) };
  }

  /**
   * A stop at `ready` after work that changed the tree since its green leaves `ready`: into the quest
   * a prompt held there asked for, or else back to `build` on `edited`. The stop then counts as one
   * at `build`. So does a stop at `done` with a prompt still held, on a tree the push did not ship.
   * One that finds no such work leaves the quest where it is, and OMH has looked again.
   */
  async function leaveReady(
    state: QuestState,
    idle: Idle,
    signal: AbortSignal
  ): Promise<Applied | undefined> {
    const { reports, shells } = idle.background;
    const background = { reports, shells: shells.length };
    if (untouched(state, background.shells)) return undefined;
    const hashed = await treeHash(root, { signal });
    if (dropped(signal)) return undefined;
    if (hashed.kind === "failed") {
      await fault(state, "facts", hashed.reason);
      return undefined;
    }
    const { tree } = hashed;
    if (!newWork(state, tree)) return keep(state, lookedAgain(state, { tree, background }), signal);
    if (state.held) return { state: await startHeld(state, state.held), settled: DONE };
    return transition(state, { on: "edited" }, signal);
  }

  /**
   * A stop at `done` after more work of the Conductor's, such as once a shell's end woke it. That work
   * goes on in a next quest, which this stop then moves. A read, or a pull of what others merged,
   * starts none.
   */
  async function stopAtDone(saved: QuestState, idle: Idle, signal: AbortSignal): Promise<Applied> {
    const stays = { state: saved, settled: DONE };
    const next = goOn(saved, config.fix.maxRounds, now());
    if (next === undefined || untouched(saved, idle.background.shells.length)) return stays;
    const stop = await stopOf(saved, await factsOf(next, idle, signal), signal);
    if (stop === undefined) return stays;
    if (!stop.changed || !newWork(saved, stop.tree)) {
      return keep(saved, lookedAgain(saved, stop), signal);
    }
    return transition(await open(next, saved), { on: "idle", stop }, signal);
  }

  /** Reads the facts only where a stop can move the quest: elsewhere they would cost for nothing. */
  async function stopAt(saved: QuestState, idle: Idle, signal: AbortSignal): Promise<Applied> {
    const stays = { state: saved, settled: DONE };
    if (!MOVED_BY_STOPS.has(saved.node)) return stays;
    const stop = await stopOf(saved, await factsOf(saved, idle, signal), signal);
    // With none, the quest stays at `build`, and the next stop tries again.
    return stop === undefined ? stays : transition(saved, { on: "idle", stop }, signal);
  }

  /** `undefined` when the stop was dropped, or has no tree, which writes a fault row for `state`. */
  async function stopOf(
    state: QuestState,
    facts: Facts,
    signal: AbortSignal
  ): Promise<StopFacts | undefined> {
    if (dropped(signal)) return undefined;
    if (facts.kind === "ok") return facts.stop;
    await fault(state, "facts", facts.reason);
    return undefined;
  }

  async function factsOf(state: QuestState, idle: Idle, signal: AbortSignal): Promise<Facts> {
    try {
      return await options.facts(state, idle, signal);
    } catch (failure) {
      return { kind: "no-tree", reason: messageOf(failure) };
    }
  }

  /** What a prompt does to the quest: the first case that fits (#15). */
  async function onPrompt(prompt: UserPrompt, found: QuestState | undefined): Promise<void> {
    if (found === undefined || found.node === "done") return begin(prompt, found);
    const { session, quest } = found;
    await trace.append({ kind: "prompt", ts: now(), session, quest, node: found.node });
    const state = await leaveVerify(found);
    const { node } = state;
    const plan = prompt.agent === AGENT.plan;
    if (plan && node !== "plan") return begin(prompt, state);
    if (node === "ready") return hold(prompt, state);
    // Also where it moves the quest: "go ahead, but leave CSV out" changes the plan it approves (#181).
    const said = withFollowUp(state, prompt.text);
    if (!plan && node === "plan") {
      await apply(said, { on: "approved" }, stopped);
    } else if (!plan && node === "ask") {
      // So `ask` always has an exit: after a dismissed form, an interrupt or a reload (#6).
      effects.closeQuestion(session);
      await apply(said, { on: "answered", answer: "continue" }, stopped);
    } else {
      await keep(state, said, stopped);
    }
  }

  /**
   * Any prompt at `verify` goes on as one at `build`: the plan agent's too, and one after a verify
   * that threw. The run ends before the move, so that a join queued behind this prompt is dropped.
   */
  async function leaveVerify(state: QuestState): Promise<QuestState> {
    if (state.node !== "verify") return state;
    effects.stopVerify(state.session);
    return (await transition(state, { on: "prompted" }, stopped)).state;
  }

  /**
   * At `ready`, a prompt may ask to ship this quest's work ("push it") or for new work, and only
   * what follows tells: a push ships this quest, and an edit starts the next one from the prompt.
   * Deciding at the prompt would split each shipped task in two, and the Critic would read the work
   * with "push it" for its ask.
   */
  async function hold(prompt: UserPrompt, state: QuestState): Promise<void> {
    if (state.held) {
      await keep(state, withHeldFollowUp(state, state.held, prompt.text, now()), stopped);
      return;
    }
    const start = await startOf(prompt, state);
    if (start === undefined) return;
    const { ask, tree, at } = start;
    await keep(state, { ...state, held: { ask, followUps: [], tree, at } }, stopped);
  }

  /** No tree, no quest: the prompt runs without OMH, and the next one tries again. */
  async function begin(prompt: UserPrompt, prev: QuestState | undefined): Promise<void> {
    const start = await startOf(prompt, prev);
    if (start === undefined) return;
    await open(prev ? newQuest(prev, start) : firstQuest(prompt.session.id, start), prev);
  }

  /**
   * The quest `prompt` would start, or none when the tree cannot be hashed. It takes in what the
   * Conductor did since OMH last looked at `prev`, or no stop would judge that.
   */
  async function startOf(
    prompt: UserPrompt,
    prev: QuestState | undefined
  ): Promise<QuestStart | undefined> {
    const hashed = await treeHash(root, { signal: stopped });
    if (hashed.kind === "failed" || stopped.aborted) return undefined;
    const tree = (prev && unseenFrom(prev)) ?? hashed.tree;
    const node = firstNode(prompt.agent === AGENT.plan);
    return { ask: prompt.text, tree, node, at: now(), spent: prompt.spent };
  }

  /**
   * What was spent between the held prompt and now is already booked into `state`'s quest. The prompt
   * leaves that quest, or it would count among what the user said before it too (`newQuest`).
   */
  function startHeld(state: QuestState, held: Held): Promise<QuestState> {
    const prev = { ...state, held: undefined };
    return open(newQuest(prev, { ...held, node: "build", spent: spentSoFar(state) }), prev);
  }

  /** For a push after `state`'s end: the quest that a held prompt asked for, or else one that goes on. */
  async function startAfter(state: QuestState): Promise<void> {
    if (state.held) {
      await startHeld(state, state.held);
      return;
    }
    const next = goOn(state, config.fix.maxRounds, now());
    if (next !== undefined) await open(next, state);
  }

  /** Closes `prev`, if any, starts `next`, and resolves to it as saved. */
  async function open(next: QuestState, prev: QuestState | undefined): Promise<QuestState> {
    await store.save(next);
    // A quest at `done` wrote its row on the way in.
    if (prev && prev.node !== "done") {
      await trace.append(doneRow(prev, prev.node === "ready" ? "ready" : "replanned", now()));
    }
    const { session, quest, startTree: tree } = next;
    const node = next.node === "plan" ? "plan" : "build";
    const ts = next.stats.startedAt;
    await trace.append({ kind: "start", ts, session, quest, node, tree });
    if (prev) effects.closeQuestion(session);
    return next;
  }

  function update(session: string, fn: (s: QuestState) => QuestState): Promise<void> {
    return queues.run(session, async () => {
      const state = stopped.aborted ? undefined : await load(session);
      if (state !== undefined) await keep(state, fn(state), stopped);
    });
  }

  function dispatch(session: string, event: Dispatched, signal = stopped): Promise<Moved> {
    return queues.run(session, async () => {
      const state = dropped(signal) ? undefined : await load(session);
      if (state === undefined) return { settled: DONE };
      const { edge, settled } = await apply(state, event, signal);
      return edge ? { edge, settled } : { settled };
    });
  }

  detach(store.prune(now()));

  return {
    read: (session) => queues.run(session, () => load(session)),
    update,
    dispatch,
    prompt: (prompt) =>
      queues.run(prompt.session.id, async () => {
        if (stopped.aborted) return;
        await onPrompt(prompt, await load(prompt.session.id));
      }),
    edit: (session) =>
      queues.run(session, async () => {
        const state = stopped.aborted ? undefined : await load(session);
        if (state?.held) await startHeld(state, state.held);
      }),
    // Not at `ready`: a rebase before the quest's first push changes the tree too, and the Critic has to
    // get the ask that the work came from.
    startNext: (session) =>
      queues.run(session, async () => {
        const state = stopped.aborted ? undefined : await load(session);
        if (state?.node !== "done") return;
        const head = treeIn(await headTree(root, { signal: stopped }));
        if (head !== undefined && newWork(state, head)) await startAfter(state);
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
