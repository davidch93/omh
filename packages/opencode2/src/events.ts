// The host's event stream, subscribed to only the types v0 reads, while anything listens.
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { Log } from "./debug";
import { describe, withHostSafety } from "./safety";
import { once, shared } from "./shared";

const TYPES = [
  "session.usage.updated",
  "session.execution.interrupted",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.moved",
  "form.replied",
  "form.cancelled",
] as const;

type AnyEvent =
  ReturnType<Plugin.Context["event"]["subscribe"]> extends AsyncIterable<infer E> ? E : never;
export type HostEvent = Extract<AnyEvent, { type: (typeof TYPES)[number] }>;
export type EventOf<T extends HostEvent["type"]> = Extract<HostEvent, { type: T }>;

/** Called for each event without being awaited, so a listener that waits never holds the others. */
export type Listener = (event: HostEvent) => void | Promise<void>;

/** How long to wait before subscribing again to a stream that ended or failed. */
const RESUBSCRIBE_MS = 1_000;

/**
 * The stream is the server's, so it carries every location's sessions: each listener keeps only
 * the sessions it knows, or asks which location a session belongs to.
 */
export function createEvents(
  ctx: Pick<Plugin.Context, "event">,
  log: Log
): (listener: Listener) => Promise<Release> {
  const listeners = new Set<Listener>();
  const subscribe = shared(async () => {
    const controller = new AbortController();
    const pumped = pump(ctx, listeners, log, controller.signal);
    return async () => {
      controller.abort();
      await pumped;
    };
  });
  return async (listener) => {
    listeners.add(listener);
    try {
      const release = await subscribe();
      return once(async () => {
        listeners.delete(listener);
        await release();
      });
    } catch (error) {
      listeners.delete(listener);
      throw error;
    }
  };
}

async function pump(
  ctx: Pick<Plugin.Context, "event">,
  listeners: ReadonlySet<Listener>,
  log: Log,
  signal: AbortSignal
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of ctx.event.subscribe({ types: TYPES, signal })) {
        for (const listener of [...listeners]) {
          void withHostSafety(log, event.type, undefined, () => listener(event as HostEvent));
        }
      }
    } catch (error) {
      if (!signal.aborted) log("error", { hook: "event stream", error: describe(error) });
    }
    await pause(RESUBSCRIBE_MS, signal);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
