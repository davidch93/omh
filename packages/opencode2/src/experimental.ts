// Every experimental OpenCode 2.5.1 call OMH makes, each behind one function, so a change in the
// host touches only this file.
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionIdle } from "@opencode/plugin/promise/session";
import { released } from "./shared";

type Session = Plugin.Context["session"];

export type { SessionIdle };

/** Each stop of a session, before its run completes (#6). */
export function hookIdle(
  session: Pick<Session, "hook">,
  callback: (idle: SessionIdle) => Promise<void>
): Promise<Release> {
  return released(session.hook("experimental.idle", callback));
}

/** Writes or replaces the session's instruction entry under `key` (#7). */
export function putEntry(
  session: Pick<Session, "instructions">,
  sessionID: string,
  key: string,
  text: string
): Promise<void> {
  return session.instructions.entry.put({ sessionID, key, value: text });
}

/** Removing an absent key does nothing (#7). */
export function removeEntry(
  session: Pick<Session, "instructions">,
  sessionID: string,
  key: string
): Promise<void> {
  return session.instructions.entry.remove({ sessionID, key });
}
