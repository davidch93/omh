// One inbound hook's handlers. Each host hook is registered once, while any handler needs it, and
// fans out to the handlers in registration order, as the fake host does.
import type { HostPort, Release } from "@omh/core";
import type { Log } from "../debug";
import { type FanOut, fanOut } from "../registrations";
import { type Validate, withHostSafety } from "../safety";
import type { Listen } from "../sessions/events";
import type { Sessions } from "../sessions/sessions";

type Hook = { [K in keyof HostPort]: K extends `on${string}` ? K : never }[keyof HostPort];

/** What `HostPort[K]` registers, such as an `onIdle` handler. */
export type Handler<K extends Hook> = Parameters<HostPort[K]>[0];

/** What every hook reads its payloads with. */
export interface HookDeps {
  sessions: Sessions;
  listen: Listen;
  validate: Validate;
  log: Log;
}

export interface Handlers<K extends Hook> extends FanOut<Handler<K>> {
  /** Calls each handler in turn: one that throws is logged, and the next still runs. */
  each(call: (fn: Handler<K>) => unknown): Promise<void>;
}

/** `open` registers the host hook; it runs at the first hold, and its release at the last. */
export function createHandlers<K extends Hook>(
  hook: K,
  log: Log,
  open: () => Promise<Release>
): Handlers<K> {
  const handlers = fanOut<Handler<K>>(open);
  return Object.assign(handlers, {
    each: async (call: (fn: Handler<K>) => unknown) => {
      for (const fn of handlers.list()) await withHostSafety(log, hook, undefined, () => call(fn));
    },
  });
}
