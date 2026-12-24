// `onUserPrompt` on the host's `prompt` hook, with the session's agent (#6) and totals (#59) read at
// that moment.
import { type HostPort, UserPromptSchema } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionPrompt } from "@opencode/plugin/promise/session";
import { released } from "../registrations";
import { withHostSafety } from "../safety";
import { createHandlers, type HookDeps } from "./handlers";

export function createPromptHook(
  host: Pick<Plugin.Context, "session">,
  { sessions, validate, log }: HookDeps
): Pick<HostPort, "onUserPrompt"> {
  const onPrompt = (p: SessionPrompt) =>
    withHostSafety(log, "prompt", undefined, async () => {
      log("prompt", { session: p.sessionID, message: p.messageID });
      if (handlers.size === 0) return;
      const facts = await sessions.facts(p.sessionID);
      const agent = await sessions.agentOf(facts);
      const { ref: session, spent } = facts;
      const input = { id: p.messageID, session, text: p.prompt.text, agent, spent };
      const prompt = validate("prompt", UserPromptSchema, input);
      if (prompt) await handlers.each((fn) => fn(prompt));
    });
  const handlers = createHandlers("onUserPrompt", log, () =>
    released(host.session.hook("prompt", onPrompt))
  );
  return { onUserPrompt: handlers.add };
}
