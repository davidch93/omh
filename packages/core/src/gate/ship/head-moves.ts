// The Conductor's shell calls that can move `HEAD` and may still run (#85). The host runs a step's
// calls side by side, so for a push sent beside a `git commit`, `HEAD` may still name the old commit.
import type { ToolCall, ToolResult } from "../../host/types";

export interface HeadMoves {
  /** `call` can move `HEAD`, and may now run. */
  start(call: ToolCall): void;
  /** With no `result`, `call` was refused and never ran. */
  end(call: ToolCall, result?: ToolResult): void;
  /** Whether another call may still move `HEAD` while `push` runs. */
  hold(push: ToolCall): boolean;
}

interface Move {
  session: string;
  /**
   * The step whose pushes it holds: its own. The next step starts once this one's calls are over, so
   * one that never ran, and so never ends, holds no later push.
   */
  step: string;
  /**
   * It outlives its step, and no hook hears of its end. So it also holds the pushes of one later
   * step, the next that pushes.
   */
  background: boolean;
}

export function createHeadMoves(): HeadMoves {
  const moves = new Map<string, Move>();
  const keyOf = ({ session, id }: ToolCall) => JSON.stringify([session.id, id]);
  return {
    start: (call) => {
      moves.set(keyOf(call), { session: call.session.id, step: call.step, background: false });
    },
    end: (call, result) => {
      const move = moves.get(keyOf(call));
      if (move === undefined) return;
      // A call that failed, such as one the user interrupted, reports no time either.
      if (result?.exitCode === null && result.ms !== null) move.background = true;
      else moves.delete(keyOf(call));
    },
    hold: (push) => {
      const { session, step } = push;
      const own = keyOf(push);
      let held = false;
      for (const [key, move] of moves) {
        if (move.session !== session.id || key === own) continue;
        if (move.background && move.step !== step) {
          move.step = step;
          move.background = false;
        }
        if (move.step === step) held = true;
        else moves.delete(key);
      }
      return held;
    },
  };
}
