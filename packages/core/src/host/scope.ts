import type { HostPort } from "./port";
import { deliveryKey, type Release, type SessionRef } from "./types";

/** How many deliveries each registration remembers, to drop a repeat of one of them. */
export const REPEATS_KEPT = 256;

/** The port methods that hold something in the host until their `Release` runs. */
export type Registration = {
  [K in keyof HostPort]: HostPort[K] extends (...args: never[]) => Promise<Release> ? K : never;
}[keyof HostPort];

/**
 * The port as a module sees it. Each registration resolves once the host holds it, and its release
 * is deferred to the plugin's stop, so a module never holds a `Release` it could run early or twice.
 * An `onToolBefore` or `onIdle` handler's signal also aborts at the stop, so a pending `ask` closes
 * on a reload. A prompt or tool result the host delivers again, with the same session and `id`,
 * reaches each handler once. A tool call before it runs is not deduplicated, so a refusal holds on
 * every delivery.
 */
export type ScopedHost = Omit<HostPort, Registration> & {
  [K in Registration]: (...args: Parameters<HostPort[K]>) => Promise<void>;
};

/** `defer` throws once the plugin has stopped, as `ModuleContext.defer` does; `stopped` aborts then. */
export function scopeHost(
  host: HostPort,
  defer: (release: Release) => void,
  stopped: AbortSignal
): ScopedHost {
  const hold = async (registration: Promise<Release>): Promise<void> => {
    const release = await registration;
    try {
      defer(release);
    } catch (error) {
      // The plugin stopped while the host was registering, so nothing would release this later.
      await release();
      throw error;
    }
  };
  return {
    onUserPrompt: (fn) => {
      const first = firstDelivery();
      return hold(
        host.onUserPrompt(async (prompt) => {
          if (first(prompt)) await fn(prompt);
        })
      );
    },
    onToolBefore: (fn) =>
      hold(host.onToolBefore((call, dropped) => fn(call, AbortSignal.any([dropped, stopped])))),
    onToolAfter: (fn) => {
      const first = firstDelivery();
      return hold(
        host.onToolAfter(async (call, result) => {
          if (first(call)) await fn(call, result);
        })
      );
    },
    onIdle: (fn) =>
      hold(host.onIdle((idle, interrupted) => fn(idle, AbortSignal.any([interrupted, stopped])))),
    onContext: (fn) => hold(host.onContext(fn)),
    onCompaction: (fn) => hold(host.onCompaction(fn)),
    onUsage: (fn) => hold(host.onUsage(fn)),
    registerCommand: (command, fn) => hold(host.registerCommand(command, fn)),
    registerAgent: (agent) => hold(host.registerAgent(agent)),
    transformAgent: (id, fn) => hold(host.transformAgent(id, fn)),
    postNotice: (session, notice) => host.postNotice(session, notice),
    setPinned: (session, key, text) => host.setPinned(session, key, text),
    clearPinned: (session, key) => host.clearPinned(session, key),
    ask: (session, question, options) => host.ask(session, question, options),
    interrupt: (session) => host.interrupt(session),
    createHelper: (options) => host.createHelper(options),
    exec: (command, options) => host.exec(command, options),
    hasOpenQuestion: (session) => host.hasOpenQuestion(session),
    activeGoal: (session) => host.activeGoal(session),
    lastReply: (session) => host.lastReply(session),
  };
}

/** True the first time a session's `id` arrives, among the latest `REPEATS_KEPT` deliveries. */
function firstDelivery(): (delivery: { session: SessionRef; id: string }) => boolean {
  const seen = new Set<string>();
  return (delivery) => {
    const key = deliveryKey(delivery);
    if (seen.has(key)) return false;
    seen.add(key);
    // A set iterates in insertion order, so the first key is the oldest.
    for (const oldest of seen) {
      if (seen.size <= REPEATS_KEPT) break;
      seen.delete(oldest);
    }
    return true;
  };
}
