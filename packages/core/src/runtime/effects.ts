// Runs the effects of an edge the runner took (#15). A notice and a pinned plan run in the session's
// queue, so the dispatch waits for them. The check, the Critic and a question take long, so they run
// beside it, and each sends its result back as an event.
import type { QuestState } from "../graph/quest";
import type { Effect, EventOf, Join, QuestionKind } from "../graph/types";
import type { ScopedHost } from "../host/scope";
import type { TraceEntry } from "../trace/rows";
import { answeredNotice, choiceOf, createAsks } from "./ask";
import type { EffectContext, EffectOf, Moved, Runner, RunnerParts } from "./module";

export type FaultDuring = Extract<TraceEntry, { kind: "fault" }>["during"];

/** The features' pieces, and what the runner lends the effects. */
export interface EffectsOptions extends Pick<RunnerParts, "effects" | "notices" | "questions"> {
  host: ScopedHost;
  /** The user interrupted the work under `signal`, or the plugin stopped: its result is dropped. */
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
  /** Whether the session's `verify` or `diagnose` threw, so no join will move its quest. Once. */
  takeStalled(session: string): boolean;
  /** Closes the session's open question, if OMH asked one. */
  closeQuestion(session: string): void;
}

export function createEffects(options: EffectsOptions): Effects {
  const { host, dropped, detach, fault, update, dispatch } = options;
  const asks = createAsks(host);
  const stalled = new Set<string>();

  /** Runs `work`, and writes a fault row when it throws while its result still counts. */
  async function guarded(ctx: EffectContext, during: FaultDuring, work: () => Promise<void>) {
    try {
      await work();
    } catch (failure) {
      if (!dropped(ctx.signal)) await fault(ctx.state, during, failure);
    }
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

  return {
    run: async (ctx, effects) => {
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
    },
    takeStalled: (session) => stalled.delete(session),
    closeQuestion: asks.close,
  };
}
