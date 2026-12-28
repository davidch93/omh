// `onUserPrompt` on the host's `prompt` hook, with the session's agent (#6) and totals (#59) read at
// that moment. The prompt is on its way to its session until the host has put it in the inbox.
import { type HostPort, UserPromptSchema } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { SessionPrompt } from "@opencode/plugin/promise/session";
import { released } from "../registrations";
import { withHostSafety } from "../safety";
import type { Arrivals } from "../sessions/arrivals";
import { createHandlers, type HookDeps } from "./handlers";

export function createPromptHook(
  host: Pick<Plugin.Context, "session">,
  { sessions, validate, log, arrivals }: HookDeps & { arrivals: Arrivals }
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
    released(
      host.session.hook("prompt", (p) =>
        arrivals.expect(p.sessionID, p.messageID, () => onPrompt(p))
      )
    )
  );
  return { onUserPrompt: handlers.add };
}
