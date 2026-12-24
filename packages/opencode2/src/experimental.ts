// Every experimental OpenCode call OMH makes, each behind one function, so a change in the
// host touches only this file.
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionIdle } from "@opencode/plugin/promise/session";
import { released } from "./registrations";

type Session = Plugin.Context["session"];

export type { SessionIdle };

/** Each stop of a session, before its run completes (#6). */
export function hookIdle(
  session: Pick<Session, "hook">,
  callback: (idle: SessionIdle) => Promise<void>
): Promise<Release> {
  return released(session.hook("experimental.idle", callback));
}
