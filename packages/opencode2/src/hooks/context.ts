// The host's `context` hook, which carries one job: a live helper's session, and no other, is
// offered the `submit` tool it answers through (#8).
import type { Release } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionHooks } from "@opencode/plugin/promise/session";
import type { Log } from "../debug";
import { released, shared } from "../registrations";
import { withHostSafety } from "../safety";
import type { SubmitTool } from "../sessions/helpers";
import { SUBMIT_TOOL } from "../vocabulary";

/** One model request, as the host hands it over before it sends it. */
type Request = SessionHooks["context"];

export interface ContextHookDeps {
  log: Log;
  /** The `submit` tool a live helper's session sees; no other session sees one. */
  submitFor(session: string): SubmitTool | undefined;
}

/** Holds the hook, for as long as a helper lives: the host calls it on every model request. */
export function createContextHook(
  host: Pick<Plugin.Context, "session">,
  { log, submitFor }: ContextHookDeps
): () => Promise<Release> {
  const offerSubmit = (p: Request) =>
    withHostSafety(log, "context", undefined, () => {
      log("context", { session: p.sessionID, messages: p.messages.length });
      // A project's rules may allow `submit` everywhere, so the request decides where it exists.
      const submit = submitFor(p.sessionID);
      if (submit) p.tools[SUBMIT_TOOL] = submit as Request["tools"][string];
      else delete p.tools[SUBMIT_TOOL];
    });
  return shared(() => released(host.session.hook("context", offerSubmit)));
}
