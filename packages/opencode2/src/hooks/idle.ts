// `onIdle` on the host's `experimental.idle` (#6): each stop of a session's run, with its agent and
// the jobs still running, under a signal the user's interrupt aborts.
import { type HostPort, IdleSchema } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { hookIdle, type SessionIdle } from "../experimental";
import { both } from "../registrations";
import { withHostSafety } from "../safety";
import type { Arrivals } from "../sessions/arrivals";
import { backgroundOf } from "../vocabulary";
import { createHandlers, type HookDeps } from "./handlers";
import { createInFlight } from "./inflight";

export function createIdleHook(
  host: Pick<Plugin.Context, "session" | "app">,
  { sessions, listen, validate, log, arrivals }: HookDeps & { arrivals: Arrivals }
): Pick<HostPort, "onIdle"> {
  const stops = createInFlight(listen);
  const onIdle = (p: SessionIdle) =>
    withHostSafety(log, "idle", async () => {
      // Within a run, one session's stops come one at a time, so a stop that finds an older hook
      // still running proves the user interrupted that run, even before the event says so (#6).
      stops.abort(p.sessionID);
      const { signal, end } = stops.start(p.sessionID);
      try {
        log("idle", { session: p.sessionID, jobs: p.background.length });
        if (handlers.size === 0) return;
        const facts = await sessions.facts(p.sessionID);
        const agent = await sessions.agentOf(facts);
        const background = backgroundOf(p.sessionID, p.background, host.app.version);
        const stop = { session: facts.ref, agent, cwd: facts.directory, background };
        const idle = validate("idle", IdleSchema, stop);
        if (idle) await handlers.each((fn) => fn(idle, signal));
        // One of them may have ended its work for a prompt that the host is still taking in.
        await arrivals.settled(p.sessionID, signal);
      } finally {
        end();
      }
    });
  const handlers = createHandlers("onIdle", log, () =>
    both(stops.hold, () => both(arrivals.hold, () => hookIdle(host.session, onIdle)))
  );
  return { onIdle: handlers.add };
}
