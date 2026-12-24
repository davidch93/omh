// What else is at work in the folder while the check runs (#163): the calls of every session there,
// until their results, and the shells they left in the background. The host runs the calls of one step
// side by side, and a second session or a subagent beside them, so a check can pass on files that one
// of these changes after it has read them.
import type { Config } from "./config";
import {
  AGENT,
  deliveryKey,
  type Idle,
  mayStillRun,
  type ToolCall,
  type ToolKind,
  type ToolResult,
} from "./host/types";

export interface AtWork {
  /** `call` may now run. One that OMH still holds, such as a push, does nothing yet. */
  start(call: ToolCall): void;
  end(call: ToolCall, result: ToolResult): void;
  /** A stop, of any session. No hook tells of the end of a shell in the background, so this does. */
  stopped(idle: Idle): void;
  /** The end of a session's run, and so of its calls. After one that the user refused, no stop comes. */
  ended(session: string): void;
  /**
   * Watches a run of the check from now on. The result says whether anything else was at work at some
   * point since. `own` is the call that makes the run, if one does.
   */
  watch(own?: ToolCall): () => boolean;
}

/** These change no file themselves. What a script or a subagent does is calls of their own. */
const CHANGE_NOTHING: ReadonlySet<ToolKind> = new Set(["read", "question", "delegate"]);

export function createAtWork({ flags }: Pick<Config, "flags">): AtWork {
  /**
   * OMH holds these to reading, their shell included (invariant 1). With the Critic off, an agent of
   * that id is the user's own, and may edit.
   */
  const readers: ReadonlySet<string> = new Set(
    flags.critic ? [AGENT.explore, AGENT.critic] : [AGENT.explore]
  );
  const works = ({ kind, agent }: ToolCall) => !CHANGE_NOTHING.has(kind) && !readers.has(agent);
  const calls = new Map<string, { session: string; step: string }>();
  /** The sessions that left a shell running. */
  const shells = new Set<string>();
  let started = 0;
  /**
   * Ends the session's calls of the steps before `step`, or of all. A step starts once the one before
   * is over, so what is left of that never ran, such as a call that another plugin refused. A script's
   * calls are of the script's own step.
   */
  const over = (session: string, step?: string) => {
    for (const [key, call] of calls) {
      if (call.session === session && call.step !== step) calls.delete(key);
    }
  };
  return {
    start: (call) => {
      if (!works(call)) return;
      const { session, step } = call;
      over(session.id, step);
      calls.set(deliveryKey(call), { session: session.id, step });
      started += 1;
    },
    end: (call, result) => {
      calls.delete(deliveryKey(call));
      // Also of a call that OMH didn't see start, as after a reload.
      if (works(call) && mayStillRun(result)) shells.add(call.session.id);
    },
    stopped: ({ session, agent, background }) => {
      over(session.id);
      if (background.shells > 0 && !readers.has(agent)) shells.add(session.id);
      else shells.delete(session.id);
    },
    ended: (session) => over(session),
    watch: (own) => {
      const ownKey = own && deliveryKey(own);
      const already = shells.size > 0 || [...calls.keys()].some((key) => key !== ownKey);
      const before = started;
      return () => already || started > before;
    },
  };
}
