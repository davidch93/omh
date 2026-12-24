// `onRunEnd` on the host's `session.execution.*` events (#163). The stream is the server's, so it also
// tells of runs in other folders.
import type { HostPort } from "@omh/core";
import { RUN_ENDS } from "../sessions/events";
import { createHandlers, type HookDeps } from "./handlers";

export function createRunEndHook({
  listen,
  log,
}: Pick<HookDeps, "listen" | "log">): Pick<HostPort, "onRunEnd"> {
  const handlers = createHandlers("onRunEnd", log, () =>
    listen(async ({ type, data: { sessionID } }) => {
      if (!RUN_ENDS.has(type)) return;
      log("run.end", { session: sessionID, type });
      await handlers.each((fn) => fn(sessionID));
    })
  );
  return { onRunEnd: handlers.add };
}
