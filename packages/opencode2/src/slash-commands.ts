// `registerCommand` on the host's `command.transform`. The host lists a command once the transform is
// held, and drops it at the release, with no `reload` as its agents need (#170).
import type { CommandDef, HostPort } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import type { CommandInvocation } from "@opencode/plugin/promise/command";
import type { Log } from "./debug";
import { released } from "./registrations";
import { describe } from "./safety";

/** The host's types of one prompt, sent and received, differ in how they leave a key out. */
type PromptInput = Parameters<Plugin.Context["session"]["prompt"]>[0];

export function createCommands(
  host: Pick<Plugin.Context, "command" | "session">,
  log: Log
): Pick<HostPort, "registerCommand"> {
  /**
   * As the host runs a command file with an `agent`. The user's attachments go along as they are: each
   * says where it stood in what they typed, and the host finds it again by its text.
   */
  const send = async (command: CommandDef, { sessionID, prompt, delivery }: CommandInvocation) => {
    // Before the switch, so a text that fails leaves the session as it was.
    const text = command.text(prompt.text);
    await host.session.switchAgent({ sessionID, agent: command.agent });
    await host.session.prompt({ ...prompt, sessionID, text, delivery } as PromptInput);
  };

  return {
    registerCommand: (command) => {
      const { name, description } = command;
      const execute = async (sent: CommandInvocation) => {
        log("command", { session: sent.sessionID, name });
        try {
          await send(command, sent);
        } catch (error) {
          log("error", { hook: `command ${name}`, error: describe(error) });
          // Swallowed, it would read as done to the host, and what the user typed would be gone (rule 7).
          throw error;
        }
      };
      return released(
        host.command.transform((editor) => editor.add({ name, description, execute }))
      );
    },
  };
}
