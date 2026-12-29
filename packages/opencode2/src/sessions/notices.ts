// `postNotice` on the host's `session.synthetic` (#6). Whatever is posted while a run is open continues
// that run, `resume: false` or not, so a quiet notice waits here until the run has ended (#60), and a
// second more: an ending `opencode run` waits for all the inbox holds, which `resume: false` never
// empties. One posted right then keeps it waiting: up to 2.6.6 for good (#64), from 2.6.7 for 2 s.
// One posted with a prompt has `resume: false` too: the prompt that follows it into the inbox starts the
// run, however long another plugin's hook holds that prompt (#221).
import type { HostPort, Notice, Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { METADATA } from "../metadata";
import { shared } from "../registrations";
import { type HostEvent, type Listen, RUN_ENDS } from "./events";

const QUIET_DELAY_MS = 1_000;

export type Wait = (ms: number) => Promise<void>;

export const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Notices extends Pick<HostPort, "postNotice"> {
  /** Listens for the end of each run: hold it with `onIdle`, whose handlers post the quiet ones. */
  hold(): Promise<Release>;
}

export function createNotices(
  host: Pick<Plugin.Context, "session">,
  listen: Listen,
  wait: Wait = sleep
): Notices {
  /** By session, the quiet notice not yet posted. Each post has its own entry, so a newer one shows. */
  const waiting = new Map<string, { notice: Notice }>();

  const post = async (sessionID: string, { label, text }: Notice, options = {}) => {
    const marked = { description: label, metadata: METADATA };
    await host.session.synthetic({ sessionID, text, ...marked, ...options });
  };

  const atRunEnd = async ({ type, data: { sessionID } }: HostEvent) => {
    const entry = RUN_ENDS.has(type) ? waiting.get(sessionID) : undefined;
    if (entry === undefined) return;
    await wait(QUIET_DELAY_MS);
    // Replaced, dropped by a release, or posted for another of the run's end events.
    if (waiting.get(sessionID) !== entry) return;
    waiting.delete(sessionID);
    await post(sessionID, entry.notice, { resume: false });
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
      if (notice.quiet) waiting.set(id, { notice });
      else await post(id, notice, notice.withPrompt ? { resume: false } : {});
    },
  };
}
