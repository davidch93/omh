import type { HostPort } from "./port";
import type { Release } from "./types";

/** The port methods that hold something in the host until their `Release` runs. */
export type Registration = {
  [K in keyof HostPort]: HostPort[K] extends (...args: never[]) => Promise<Release> ? K : never;
}[keyof HostPort];

/**
 * The port as a module sees it. Each registration resolves once the host holds it, and its release
 * is deferred to the plugin's stop, so a module never holds a `Release` it could run early or twice.
 * An `onToolBefore` or `onIdle` handler's signal also aborts at the stop, so a pending `ask` closes
 * on a reload.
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
    onUserPrompt: (fn) => hold(host.onUserPrompt(fn)),
    onToolBefore: (fn) =>
      hold(host.onToolBefore((call, dropped) => fn(call, AbortSignal.any([dropped, stopped])))),
    onToolAfter: (fn) => hold(host.onToolAfter(fn)),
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
    interrupt: (session, reason) => host.interrupt(session, reason),
    createHelper: (options) => host.createHelper(options),
    exec: (command, options) => host.exec(command, options),
    hasOpenQuestion: (session) => host.hasOpenQuestion(session),
    activeGoal: (session) => host.activeGoal(session),
    lastReply: (session) => host.lastReply(session),
  };
}
