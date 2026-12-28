// Runs the effects of an edge the runner took (#15). A notice runs in the session's queue, so the
// dispatch waits for it. The check and a question take long, so they run beside it, and each sends
// its result back as an event.
import type { QuestState } from "../graph/quest";
import type { Effect, EffectOf, EventOf, QuestionKind } from "../graph/types";
import type { ScopedHost } from "../host/scope";
import type { EntryOf } from "../trace/rows";
import { answeredNotice, choiceOf, createAsks } from "./ask";
import type { EffectContext, Moved, Runner, RunnerParts } from "./module";

export type FaultDuring = EntryOf<"fault">["during"];

/** The features' pieces, and what the runner lends the effects. */
export interface EffectsOptions extends Pick<RunnerParts, "effects" | "notices" | "questions"> {
  host: ScopedHost;
  /** The user ended the work under `signal`, or the plugin stopped: its result is dropped. */
  dropped(signal: AbortSignal): boolean;
  /** Has the plugin's stop wait for `work`, which never rejects. */
  detach(work: Promise<void>): Promise<void>;
  fault(state: QuestState, during: FaultDuring, failure: unknown): Promise<void>;
  update: Runner["update"];
  dispatch(
    session: string,
    event: EventOf<"joined"> | EventOf<"answered">,
    signal: AbortSignal
  ): Promise<Moved>;
}

export interface Effects {
  /** In order: one in the queue is awaited, a long one is started. Resolves to the long ones. */
  run(ctx: EffectContext, effects: readonly Effect[]): Promise<Promise<void>[]>;
  /** Ends the session's `verify`, if one runs, and drops its result. */
  stopVerify(session: string): void;
  /** Closes the session's open question, if OMH asked one. */
  closeQuestion(session: string): void;
}

export function createEffects(options: EffectsOptions): Effects {
  const { host, dropped, detach, fault, update, dispatch } = options;
  const asks = createAsks(host);
  /** What ends each session's latest `verify`. */
  const verifying = new Map<string, AbortController>();

  /** Runs `work`, and writes a fault row when it throws while its result still counts. */
  async function guarded(ctx: EffectContext, during: FaultDuring, work: () => Promise<void>) {
    try {
      await work();
    } catch (failure) {
      if (!dropped(ctx.signal)) await fault(ctx.state, during, failure);
    }
  }

  async function post(ctx: EffectContext, { template }: EffectOf<"notice">) {
    const notice = options.notices[template](ctx.state, ctx.event);
    if (notice !== undefined) await host.postNotice({ id: ctx.session }, notice);
  }

  /**
   * Under a signal of its own beside the stop's, whose abort reads as the user's interrupt. When it
   * throws, the quest waits at `verify` for the user's next prompt. Not for the next stop: the
   * `verifying` notice continues the run, so it would loop on a bug.
   */
  async function verify(stop: EffectContext) {
    const { session } = stop;
    const own = new AbortController();
    const ctx = { ...stop, signal: AbortSignal.any([stop.signal, own.signal]) };
    verifying.set(session, own);
    await guarded(ctx, "verify", async () => {
      const join = await options.effects.verify({ ...ctx, update: (fn) => update(session, fn) });
      if (dropped(ctx.signal)) return;
      await (await dispatch(session, { on: "joined", join }, ctx.signal)).settled;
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
      // A stop is told too: the `verifying` notice that came before the question still gives the
      // Conductor a turn. After the move, so the run the notice continues or starts never finds the
      // quest at `ask`.
      if (moved.edge && !dropped(ctx.signal)) {
        await host.postNotice({ id: ctx.session }, answeredNotice(question, answer));
      }
      await moved.settled;
    });
  }

  return {
    run: async (ctx, effects) => {
      const started: Promise<void>[] = [];
      for (const effect of effects) {
        if (dropped(ctx.signal)) break;
        if (effect.kind === "verify") {
          started.push(detach(verify(ctx)));
        } else if (effect.kind === "ask") {
          started.push(detach(ask(ctx, effect.question)));
        } else {
          await guarded(ctx, effect.kind, () => post(ctx, effect));
        }
      }
      return started;
    },
    stopVerify: (session) => verifying.get(session)?.abort(),
    closeQuestion: asks.close,
  };
}
