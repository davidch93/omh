// The Conductor's shell calls that can move `HEAD` and may still run (#85). The host runs a step's
// calls side by side, so for a push sent beside a `git commit`, `HEAD` may still name the old commit.
import type { ToolCall, ToolResult } from "../host/types";

export interface HeadMoves {
  /** `call` can move `HEAD`, and may now run. */
  start(call: ToolCall): void;
  end(call: ToolCall, result: ToolResult): void;
  /** Whether one may still run while `push` does. */
  hold(push: ToolCall): boolean;
}

interface Move {
  session: string;
  /**
   * The step whose pushes it holds: its own. The next step starts once this one's calls are over, so
   * one that never ran, and so never ends, holds no later push. A call in the background outlives
   * its step, and no hook hears of its end, so it holds the pushes of one later step: `undefined`
   * until that step pushes.
   */
  step: string | undefined;
}

export function createHeadMoves(): HeadMoves {
  const moves = new Map<string, Move>();
  const keyOf = ({ session, id }: ToolCall) => JSON.stringify([session.id, id]);
  return {
    start: (call) => {
      moves.set(keyOf(call), { session: call.session.id, step: call.step });
    },
    end: (call, { exitCode, ms }) => {
      const move = moves.get(keyOf(call));
      if (move === undefined) return;
      // A call that failed, such as one the user interrupted, reports no time either.
      if (exitCode === null && ms !== null) move.step = undefined;
      else moves.delete(keyOf(call));
    },
    hold: ({ session, step }) => {
      let held = false;
      for (const [key, move] of moves) {
        if (move.session !== session.id) continue;
        move.step ??= step;
        if (move.step === step) held = true;
        else moves.delete(key);
      }
      return held;
    },
  };
}
