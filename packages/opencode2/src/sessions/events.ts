// The host's event stream, subscribed to only the types v0 reads, while anything listens.
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { Log } from "../debug";
import { type FanOut, fanOut } from "../registrations";
import { describe, withHostSafety } from "../safety";

const TYPES = [
  "session.usage.updated",
  "session.execution.interrupted",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.moved",
  "session.inbox.enqueued",
  "form.replied",
  "form.cancelled",
] as const;

/** One of these ends each run of a session. */
export const RUN_ENDS: ReadonlySet<(typeof TYPES)[number]> = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

type AnyEvent =
  ReturnType<Plugin.Context["event"]["subscribe"]> extends AsyncIterable<infer E> ? E : never;
export type HostEvent = Extract<AnyEvent, { type: (typeof TYPES)[number] }>;
export type EventOf<T extends HostEvent["type"]> = Extract<HostEvent, { type: T }>;

/** Called for each event without being awaited, so a listener that waits never holds the others. */
export type Listener = (event: HostEvent) => void | Promise<void>;

/** Adds a listener, and subscribes while any is added. */
export type Listen = (listener: Listener) => Promise<Release>;

/** How long to wait before subscribing again to a stream that ended or failed. */
const RESUBSCRIBE_MS = 1_000;

/**
 * The stream is the server's, so it carries every location's sessions: each listener keeps only
 * the sessions it knows, or asks which location a session belongs to.
 */
export function createEvents(
  ctx: Pick<Plugin.Context, "event">,
  log: Log,
  /** Waits before the next subscription: a timer that `signal` cuts short, unless a test says otherwise. */
  wait: typeof pause = pause
): Listen {
  const listeners: FanOut<Listener> = fanOut(async () => {
    const controller = new AbortController();
    const pumped = pump(ctx, listeners, log, wait, controller.signal);
    return async () => {
      controller.abort();
      await pumped;
    };
  });
  return listeners.add;
}

async function pump(
  ctx: Pick<Plugin.Context, "event">,
  listeners: FanOut<Listener>,
  log: Log,
  wait: typeof pause,
  signal: AbortSignal
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of ctx.event.subscribe({ types: TYPES, signal })) {
        for (const listener of listeners.list()) {
          void withHostSafety(log, event.type, undefined, () => listener(event as HostEvent));
        }
      }
    } catch (error) {
      if (!signal.aborted) log("error", { hook: "event stream", error: describe(error) });
    }
    await wait(RESUBSCRIBE_MS, signal);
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
