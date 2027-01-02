// `onUsage` on the host's `session.usage.updated` event (#7). The stream is the server's, so only the
// sessions of this location are handed on.
import { type HostPort, UsageUpdateSchema } from "@omh/core";
import { withHostSafety } from "../safety";
import type { CriticSpending } from "../sessions/critic-spent";
import type { EventOf } from "../sessions/events";
import { spentOf } from "../vocabulary";
import { createHandlers, type HookDeps } from "./handlers";

export function createUsageHook({
  sessions,
  listen,
  validate,
  log,
  spending,
}: HookDeps & { spending: Pick<CriticSpending, "report"> }): Pick<HostPort, "onUsage"> {
  const onUsage = async (event: EventOf<"session.usage.updated">) => {
    const { sessionID, tokens, cost } = event.data;
    if (!(await sessions.owns(sessionID))) return;
    log("usage", { session: sessionID, tokens, cost });
    const usage = validate("usage", UsageUpdateSchema, {
      session: await sessions.ref(sessionID),
      ...spentOf({ tokens, cost }),
    });
    if (!usage) return;
    await handlers.each((fn) => fn(usage));
    // Last, so a host that fails to keep the amount costs the handlers nothing.
    await spending.report(sessionID, usage.usd);
  };
  // Reports are running totals, so they are handed on in the order the stream gave them.
  let reported = Promise.resolve();
  const handlers = createHandlers("onUsage", log, () =>
    listen((event) => {
      if (event.type === "session.moved") sessions.moved(event.data.sessionID);
      if (event.type !== "session.usage.updated") return;
      reported = reported.then(() => withHostSafety(log, "usage", () => onUsage(event)));
    })
  );
  return { onUsage: handlers.add };
}
