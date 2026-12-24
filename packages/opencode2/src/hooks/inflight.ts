// The signals of hooks still running, by session. The host never tells a hook it awaits that the
// user interrupted the run (#5, #6), so the interrupt event aborts them instead.
import type { Release } from "@omh/core";
import { shared } from "../registrations";
import type { Listen } from "../sessions/events";

export interface InFlight {
  /** Listens for interrupts: hold it with the hook whose runs it tracks. */
  hold(): Promise<Release>;
  start(session: string): { signal: AbortSignal; end(): void };
  abort(session: string): void;
}

export function createInFlight(listen: Listen): InFlight {
  const running = new Map<string, Set<AbortController>>();
  const abort = (session: string) => {
    const held = running.get(session);
    running.delete(session);
    for (const controller of held ?? []) controller.abort();
  };
  return {
    hold: shared(() =>
      listen((event) => {
        if (event.type === "session.execution.interrupted") abort(event.data.sessionID);
      })
    ),
    start: (session) => {
      const controller = new AbortController();
      const held = running.get(session) ?? new Set();
      running.set(session, held.add(controller));
      const end = () => {
        held.delete(controller);
        if (held.size === 0 && running.get(session) === held) running.delete(session);
      };
      return { signal: controller.signal, end };
    },
    abort,
  };
}
