// `onUsage` on the host's `session.usage.updated` event (#7). The stream is the server's, so only the
// sessions of this location are handed on.
import { type HostPort, UsageUpdateSchema } from "@omh/core";
import type { EventOf } from "../events";
import { withHostSafety } from "../safety";
import { createHandlers, type HookDeps } from "./handlers";

export function createUsageHook({
  sessions,
  listen,
  validate,
  log,
}: HookDeps): Pick<HostPort, "onUsage"> {
  const onUsage = async (event: EventOf<"session.usage.updated">) => {
    const { sessionID, tokens, cost } = event.data;
    if (!(await sessions.owns(sessionID))) return;
    log("usage", { session: sessionID, tokens, cost });
    const usage = validate("usage", UsageUpdateSchema, {
      session: await sessions.ref(sessionID),
      input: tokens.input + tokens.cache.write,
      cacheRead: tokens.cache.read,
      output: tokens.output + tokens.reasoning,
      usd: cost,
    });
    if (usage) await handlers.each((fn) => fn(usage));
  };
  // Reports are running totals, so they are handed on in the order the stream gave them.
  let reported = Promise.resolve();
  const handlers = createHandlers("onUsage", log, () =>
    listen((event) => {
      if (event.type === "session.moved") sessions.moved(event.data.sessionID);
      if (event.type !== "session.usage.updated") return;
      reported = reported.then(() => withHostSafety(log, "usage", undefined, () => onUsage(event)));
    })
  );
  return { onUsage: handlers.add };
}
