// `postNotice` on the host's `session.synthetic` (#6). Whatever is posted while a run is open continues
// that run, `resume: false` or not, so a quiet notice waits here until the run has ended (#60).
import type { HostPort, Notice, Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { HostEvent, Listen } from "./events";
import { shared } from "./shared";

const RUN_ENDS: ReadonlySet<HostEvent["type"]> = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
]);

export interface Notices extends Pick<HostPort, "postNotice"> {
  /** Listens for the end of each run: hold it with `onIdle`, whose handlers post the quiet ones. */
  hold(): Promise<Release>;
}

export function createNotices(host: Pick<Plugin.Context, "session">, listen: Listen): Notices {
  /** By session, the quiet notice that waits for the run to end. */
  const waiting = new Map<string, Notice>();

  const post = async (sessionID: string, { label, text }: Notice, options = {}) => {
    const metadata = { source: "omh" };
    await host.session.synthetic({ sessionID, text, description: label, metadata, ...options });
  };

  const atRunEnd = async ({ type, data: { sessionID } }: HostEvent) => {
    const notice = RUN_ENDS.has(type) ? waiting.get(sessionID) : undefined;
    if (notice === undefined) return;
    waiting.delete(sessionID);
    await post(sessionID, notice, { resume: false });
  };

  return {
    hold: shared(async () => {
      const release = await listen(atRunEnd);
      return async () => {
        await release();
        waiting.clear();
      };
    }),
    postNotice: async ({ id }, notice) => {
      waiting.delete(id);
      if (notice.quiet) waiting.set(id, notice);
      else await post(id, notice);
    },
  };
}
