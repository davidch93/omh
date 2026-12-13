// `registerCommand` on `command.transform`. A command's reply is its error, as the host's own `/goal`
// shows its status (#9): the TUI shows it to the user, and neither a turn nor an agent sees it.
import type { HostPort } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { Log } from "./debug";
import { withHostSafety } from "./safety";
import type { Sessions } from "./sessions";
import { released } from "./shared";

/** What the user sees when a command's handler throws, rather than nothing at all. */
export function commandFailure(name: string): string {
  return `OMH: /${name} failed. With OMH_DEBUG=1, the debug log says why.`;
}

export function createCommands(
  host: Pick<Plugin.Context, "command">,
  sessions: Pick<Sessions, "ref">,
  log: Log
): HostPort["registerCommand"] {
  return (command, fn) =>
    released(
      host.command.transform((editor) =>
        editor.add({
          name: command.name,
          description: command.description,
          execute: async (invocation) => {
            log("command", { session: invocation.sessionID, name: command.name });
            const failure = commandFailure(command.name);
            const reply = await withHostSafety(log, `/${command.name}`, failure, async () =>
              fn(await sessions.ref(invocation.sessionID), invocation.prompt.text.trim())
            );
            if (reply) throw new Error(reply);
          },
        })
      )
    );
}
