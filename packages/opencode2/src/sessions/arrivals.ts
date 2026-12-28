// Prompts on their way: the host's `prompt` hook has seen them, and their session's inbox has not. A
// stop whose hook returned in between would leave one behind: the run would go on without it, on a
// notice of OMH's, and the check at the next stop would hold it up after all (#200).
import type { Release } from "@omh/core";
import { shared } from "../registrations";
import type { Listen } from "./events";
import { sleep, type Wait } from "./notices";

/** How long a prompt may take from its hook to the inbox. One that another plugin refuses never comes. */
const ARRIVAL_MS = 2_000;

export interface Arrivals {
  /** Listens for what reaches an inbox: hold it with the hook that waits for it. */
  hold(): Promise<Release>;
  /** Runs `hook`, the `prompt` hook's work for `message`, which is on its way from here on. */
  expect(session: string, message: string, hook: () => Promise<void>): Promise<void>;
  /** Resolves once no prompt is on its way to the session, or `signal` aborts. */
  settled(session: string, signal: AbortSignal): Promise<void>;
}

export function createArrivals(listen: Listen, wait: Wait = sleep): Arrivals {
  /** By message id. */
  const coming = new Map<string, { session: string; here: PromiseWithResolvers<void> }>();
  const arrive = (message: string) => {
    coming.get(message)?.here.resolve();
    coming.delete(message);
  };
  return {
    hold: shared(() =>
      listen((event) => {
        if (event.type === "session.inbox.enqueued") arrive(event.data.inboxID);
      })
    ),
    expect: async (session, message, hook) => {
      // A client can send a prompt again under its id, and a stop may already wait for the first.
      if (!coming.has(message)) coming.set(message, { session, here: Promise.withResolvers() });
      try {
        await hook();
      } finally {
        void wait(ARRIVAL_MS).then(() => arrive(message));
      }
    },
    settled: async (session, signal) => {
      const aborted = Promise.withResolvers<void>();
      const abort = () => aborted.resolve();
      signal.addEventListener("abort", abort, { once: true });
      const next = () => [...coming.values()].find((one) => one.session === session)?.here.promise;
      for (let one = next(); one && !signal.aborted; one = next()) {
        await Promise.race([one, aborted.promise]);
      }
      signal.removeEventListener("abort", abort);
    },
  };
}
