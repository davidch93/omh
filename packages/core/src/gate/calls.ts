// What a gate read before a tool call ran, kept until the call's result: the tree a check run
// started on (#16), and the tree a push was judged on (#19).
import type { ToolCall } from "../host/types";

/** The most calls kept waiting for their result: a call the host drops never delivers one. */
const KEPT = 32;

export interface Calls<T> {
  set(call: ToolCall, value: T): void;
  /** The call's value, which it then forgets. */
  take(call: ToolCall): T | undefined;
}

export function createCalls<T>(): Calls<T> {
  const kept = new Map<string, T>();
  const key = (call: ToolCall) => JSON.stringify([call.session.id, call.id]);
  return {
    set: (call, value) => {
      kept.set(key(call), value);
      for (const oldest of kept.keys()) {
        if (kept.size <= KEPT) break;
        kept.delete(oldest);
      }
    },
    take: (call) => {
      const value = kept.get(key(call));
      kept.delete(key(call));
      return value;
    },
  };
}
